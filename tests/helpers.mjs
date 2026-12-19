import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { apply } from '../src/index.mjs'

export const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

export function validReview(overrides = {}) {
  return {
    verdict: 'needs_revision',
    summary: '首屏入口有结果预览，但缺少明确的导入动作。',
    blocking: [
      {
        severity: 'P1',
        screen: 'ingest',
        area: 'primary action',
        evidence: '页面显示了会话 ID，却没有文件选择或开始分析按钮。',
        fix: '替换为文件选择、格式摘要和开始分析按钮。',
        acceptance: '用户不填内部 ID 即可完成导入。',
      },
    ],
    visual_issues: [],
    content_gaps: [],
    product_suggestions: [],
    next_checks: ['验证空态和错误态'],
    privacy_flags: [],
    ...overrides,
  }
}

export function textStream(text, finish = 'stop') {
  return (async function* stream() {
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'usage', usage: { inputTokens: 100, outputTokens: 50 } }
    yield { type: 'finish', reason: { kind: finish } }
  })()
}

export function deferredStream(firstChunk = '') {
  const gate = Promise.withResolvers()
  const stream = (async function* waiting() {
    if (firstChunk) yield { type: 'text-delta', index: 0, text: firstChunk }
    await gate.promise
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
  return { stream, release: () => gate.resolve(), reject: error => gate.reject(error) }
}

export async function makeFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-visual-review-'))
  const shots = path.join(root, 'shots')
  const outputDir = path.join(root, 'out')
  await fs.mkdir(shots, { recursive: true })
  const imagePath = path.join(shots, 'page.png')
  await fs.writeFile(imagePath, VALID_PNG)
  return { root, shots, outputDir, imagePath, cleanup: () => fs.rm(root, { recursive: true, force: true }) }
}

export function createHarness(rawConfig, handlers = {}) {
  const tools = new Map()
  const jobs = new Map()
  const disposers = []
  const warnings = []
  const calls = { llm: [], saveImage: [], resolveModel: [] }
  let jobSeq = 0

  const jobService = {
    start(spec) {
      const id = `visual-review-test-${++jobSeq}`
      const record = { id, spec, progress: null, chunks: [], outcome: null, settled: false }
      const handle = {
        id,
        append(text, options) {
          record.chunks.push({ text, channel: options?.channel })
        },
        updateProgress(line) {
          record.progress = line
        },
      }
      const hooks = spec.run(handle)
      record.cancel = reason => hooks.cancel(reason)
      record.settledPromise = Promise.resolve(hooks.done).then(
        outcome => {
          record.settled = true
          record.outcome = outcome
          return outcome
        },
        error => {
          record.settled = true
          record.error = error
          return { status: 'failed', detail: error.message }
        },
      )
      jobs.set(id, record)
      return id
    },
  }

  const llm = {
    async resolveModelInfo(provider, model, signal) {
      calls.resolveModel.push({ provider, model, signal })
      if (handlers.resolveModelInfo) return handlers.resolveModelInfo(provider, model, signal)
      return { provider, id: model, name: model, inputModalities: ['text', 'image'] }
    },
    stream(options) {
      calls.llm.push(options)
      if (handlers.stream) return handlers.stream(options)
      return textStream(JSON.stringify(validReview()))
    },
  }

  const attachments = {
    async saveImage(input) {
      calls.saveImage.push(input)
      return {
        attachmentId: `sha256:${calls.saveImage.length}`,
        mediaType: input.mediaType,
        bytes: input.data.length,
        width: 1,
        height: 1,
        ...(input.name ? { name: input.name } : {}),
      }
    },
  }

  const ctx = {
    logger: {
      warn: message => warnings.push(message),
      info: message => warnings.push(message),
    },
    effect(factory) {
      const dispose = factory()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
    get(name) {
      if (name === 'jobs') return jobService
      return undefined
    },
    tools: {
      register(tool) {
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      },
    },
    llm,
    attachments,
    jobs: jobService,
  }
  apply(ctx, rawConfig)
  return {
    tools,
    jobs,
    warnings,
    calls,
    dispose() {
      for (const dispose of disposers.reverse()) dispose()
    },
  }
}
