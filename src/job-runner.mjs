import { callerDescriptor, queryHistory } from './audit.mjs'
import { finalizeJobResult } from './finalize.mjs'
import { buildReviewInput } from './input.mjs'
import { loadImages } from './media.mjs'
import { skip } from './outcomes.mjs'
import { buildReviewSystemPrompt } from './prompt.mjs'
import { createResultLookup } from './result-lookup.mjs'
import { redactError, runReview } from './review.mjs'

export function createReviewRuntime({ ctx, config }) {
  const active = new Map()
  const results = new Map()
  let pendingStarts = 0
  let consecutiveFailures = 0
  let circuitOpenUntil = 0
  let preflightFailures = 0
  let preflightOpenUntil = 0

  const warn = (text, error) => {
    ctx.logger?.warn?.(`visual-review: ${text}: ${redactError(error instanceof Error ? error.message : error)}`)
  }
  const systemPrompt = buildReviewSystemPrompt({
    maxInputChars: config.maxInputChars,
    maxOutputChars: config.maxOutputChars,
    maxTokens: config.maxTokens,
  })

  function circuitBlocked(now = Date.now()) {
    if (circuitOpenUntil === 0) return null
    if (circuitOpenUntil > now) {
      return skip('circuit_open', '评审器连续失败处于冷却期，本地应继续执行', {
        retry_after_ms: circuitOpenUntil - now,
      })
    }
    circuitOpenUntil = 0
    consecutiveFailures = 0
    return null
  }

  function recordOutcome(result) {
    if (result.status === 'ok') {
      consecutiveFailures = 0
      circuitOpenUntil = 0
      return
    }
    if (result.reason === 'aborted' || result.reason === 'killed') return
    consecutiveFailures += 1
    if (consecutiveFailures >= config.circuitBreakerThreshold) {
      circuitOpenUntil = Date.now() + config.circuitCooldownMs
      consecutiveFailures = 0
    }
  }

  function preflightBlocked(now = Date.now()) {
    if (preflightOpenUntil === 0) return null
    if (preflightOpenUntil > now) {
      return skip('loop_guard', '连续无效/空评审提交过多，已暂时暂停提交；不要循环重试，先补齐截图与上下文并继续本地工作', {
        loop_guard: true,
        retry_after_ms: preflightOpenUntil - now,
      })
    }
    preflightOpenUntil = 0
    preflightFailures = 0
    return null
  }

  function preflightFailure(reason, message) {
    preflightFailures += 1
    let loopGuard = false
    if (preflightFailures >= config.circuitBreakerThreshold) {
      preflightOpenUntil = Date.now() + Math.min(config.circuitCooldownMs, 30000)
      preflightFailures = 0
      loopGuard = true
    }
    const suffix = loopGuard
      ? '连续无效提交过多，已短暂暂停评审；先补齐数据/配置并继续本地，不要循环重试'
      : '本次未调用云端；不要立即重试，补齐数据/配置后继续本地'
    return skip(reason, `${message}。${suffix}`, { loop_guard: loopGuard })
  }

  async function submit(rawArgs, exec) {
    if (!config.enabled) return skip('disabled', 'visual-review 未启用')
    const blocked = circuitBlocked()
    if (blocked) return blocked
    const loopBlocked = preflightBlocked()
    if (loopBlocked) return loopBlocked
    if (!config.provider || !config.model) {
      return skip('not_configured', '尚未配置 provider/model')
    }
    if (active.size + pendingStarts >= config.maxConcurrentJobs) {
      return {
        status: 'busy',
        reason: 'busy',
        active_job_id: active.keys().next().value,
        message: '已有评审任务在运行；本地继续工作，稍后再试或读取现有任务',
      }
    }
    if (rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
      return preflightFailure('invalid_input', '参数必须是对象')
    }
    const jobs = ctx.get?.('jobs') ?? ctx.jobs
    if (!jobs || typeof jobs.start !== 'function') {
      return skip('jobs_unavailable', 'DSH background jobs 服务不可用，需在 preset 中加载 tool-jobs')
    }
    pendingStarts += 1
    try {
      const cwd = exec?.agent?.session?.header?.cwd || process.cwd()
      const loaded = await loadImages(rawArgs.images, config, cwd)
      if (!loaded.ok) return preflightFailure(loaded.reason, loaded.message)
      const input = buildReviewInput(rawArgs, loaded.images, config)
      if (!input.ok) return preflightFailure(input.reason, input.message)
      preflightFailures = 0
      preflightOpenUntil = 0
      const jobId = jobs.start({
        kind: 'visual-review',
        label:
          `visual review [${config.provider}/${config.model}]: ${input.page} `
          + `(${loaded.images.length} image${loaded.images.length > 1 ? 's' : ''})`,
        owner: exec?.agent?.id,
        toolCall: exec?.callId ? { callId: exec.callId, rootCallId: exec.rootCallId ?? exec.callId } : undefined,
        outputLimitBytes: 65536,
        run(job) {
          const controller = new AbortController()
          const startedAt = new Date().toISOString()
          const startedMs = Date.now()
          const caller = callerDescriptor(exec)
          let killed = false
          let killReason = ''
          let timedOut = false
          const cancel = reason => {
            if (killed) return
            killed = true
            killReason = reason || 'killed'
            controller.abort(new Error(killReason))
          }
          active.set(job.id, { cancel, page: input.page })
          const timer = setTimeout(() => {
            timedOut = true
            controller.abort(new Error('review_timeout'))
          }, config.timeoutMs)
          const done = (async () => {
            let result
            try {
              job.updateProgress(`reviewing with ${config.provider}/${config.model}`)
              result = await runReview({
                llm: ctx.llm,
                attachments: ctx.attachments,
                provider: config.provider,
                model: config.model,
                reasoningEffort: config.reasoningEffort,
                images: loaded.images,
                userText: input.text,
                maxInputChars: config.maxInputChars,
                maxOutputChars: config.maxOutputChars,
                maxTokens: config.maxTokens,
                signal: controller.signal,
                sessionId: exec?.agent?.session?.id,
              })
              if (timedOut && result.status !== 'ok') result = skip('timeout', '评审超时，本地继续执行')
            } catch (error) {
              result = skip(
                timedOut ? 'timeout' : 'internal_error',
                redactError(error instanceof Error ? error.message : String(error)),
              )
            } finally {
              clearTimeout(timer)
              active.delete(job.id)
            }
            if (killed) return { status: 'killed', detail: killReason }
            try {
              recordOutcome(result)
              const { record, serialized } = await finalizeJobResult({
                jobId: job.id,
                startedAt,
                startedMs,
                caller,
                config,
                systemPrompt,
                input,
                images: loaded.images,
                result,
                warn,
              })
              results.set(job.id, record)
              while (results.size > 20) results.delete(results.keys().next().value)
              job.append(serialized, { channel: 'stdout' })
              return {
                status: 'completed',
                detail: result.status === 'ok' ? 'review ok' : `skipped: ${result.reason}`,
                result: serialized,
              }
            } catch (error) {
              warn('could not finalize result', error)
              return { status: 'completed', detail: 'skipped: internal_error' }
            }
          })()
          return { cancel, done }
        },
      })
      return {
        status: 'running',
        job_id: jobId,
        page: input.page,
        images: loaded.images.length,
        reviewer_provider: config.provider,
        reviewer_model: config.model,
        message:
          `云端评审模型 ${config.provider}/${config.model} 已在后台启动（不是主工作模型）；`
          + '继续本地工作，完成后用 visual_review_result(job_id) 或 job_output 读取 JSON 结果',
      }
    } catch (error) {
      const text = redactError(error instanceof Error ? error.message : String(error))
      warn('could not start background job', error)
      return skip('jobs_unavailable', `无法启动后台评审任务：${text}`)
    } finally {
      pendingStarts -= 1
    }
  }

  async function history(args) {
    return queryHistory(config, args)
  }

  function dispose() {
    for (const job of active.values()) job.cancel('plugin_unloaded')
  }

  function stats() {
    return {
      activeJobs: active.size,
      consecutiveFailures,
      circuitOpenUntil,
      preflightFailures,
      preflightOpenUntil,
    }
  }

  return {
    submit,
    result: createResultLookup({ ctx, config, active, results, warn }),
    history,
    dispose,
    stats,
  }
}
