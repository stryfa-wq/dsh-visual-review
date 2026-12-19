import { buildReviewSystemPrompt } from './prompt.mjs'
import { parseReviewText } from './review-schema.mjs'

function skipped(reason, message, extra = {}) {
  return { status: 'skipped', reason, message, retryable: false, ...extra }
}

export function redactError(message) {
  return String(message ?? '')
    .replace(/Bearer\s+[^\s]+/gi, 'Bearer [REDACTED]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/\b(?:api[_-]?key|token|secret)\s*[:=]\s*[^\s,;]+/gi, '[REDACTED]')
    .slice(0, 400)
}

async function collectText(stream, maxOutputChars, maxTokens) {
  let text = ''
  let finish = null
  let usage = null
  for await (const chunk of stream) {
    if (!chunk || typeof chunk !== 'object') continue
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
      text += chunk.text
      if (text.length > maxOutputChars) {
        return skipped('output_too_long', `评审输出超过 ${maxOutputChars} 字符上限`, {
          raw_text: text.slice(0, maxOutputChars),
        })
      }
    } else if (chunk.type === 'usage') {
      usage = chunk.usage ?? null
    } else if (chunk.type === 'finish') {
      finish = chunk.reason ?? null
      break
    }
  }
  if (finish === null) return skipped('provider_error', '评审模型流没有终止状态', { raw_text: text })
  if (finish.kind === 'max-tokens') {
    const message = text.trim() === ''
      ? `评审模型在生成可见 JSON 前耗尽 max_tokens（${maxTokens}，含推理 token）`
      : `评审模型输出达到 max_tokens（${maxTokens}，含推理 token）被截断`
    return skipped('truncated', message, { raw_text: text, usage })
  }
  if (finish.kind === 'error' || finish.kind === 'aborted') {
    const failure = finish.failure ?? {}
    return skipped(
      finish.kind === 'aborted' ? 'aborted' : 'provider_error',
      redactError(`${failure.code ?? 'LLM_ERROR'}: ${failure.message ?? finish.kind}`),
      { raw_text: text },
    )
  }
  if (finish.kind !== 'stop') {
    return skipped('invalid_output', `不支持的终止原因：${finish.kind}`, { raw_text: text })
  }
  return { status: 'text', text, usage }
}

export async function runReview({
  llm,
  attachments,
  provider,
  model,
  reasoningEffort,
  images,
  userText,
  maxInputChars,
  maxOutputChars,
  maxTokens,
  signal,
  sessionId,
}) {
  if (!llm || typeof llm.stream !== 'function') {
    return skipped('service_unavailable', 'DSH LLM 服务不可用')
  }
  if (!attachments || typeof attachments.saveImage !== 'function') {
    return skipped('service_unavailable', 'DSH attachment 服务不可用')
  }
  if (!provider || !model) {
    return skipped('not_configured', '未配置 provider/model')
  }
  try {
    if (typeof llm.resolveModelInfo === 'function') {
      const info = await llm.resolveModelInfo(provider, model, signal)
      if (Array.isArray(info?.inputModalities) && !info.inputModalities.includes('image')) {
        return skipped('model_not_vision', `${provider}/${model} 未声明支持 image 输入`)
      }
    }
    const imageBlocks = []
    for (const image of images) {
      const ref = await attachments.saveImage({
        data: new Uint8Array(image.bytes),
        mediaType: image.mediaType,
        name: image.name,
      })
      imageBlocks.push({ type: 'image', attachment: ref })
    }
    const content = [{ type: 'text', text: userText }, ...imageBlocks]
    const systemPrompt = buildReviewSystemPrompt({ maxInputChars, maxOutputChars, maxTokens })
    const options = {
      provider,
      model,
      system: systemPrompt,
      messages: [{ role: 'user', content }],
      temperature: 0,
      maxTokens,
      signal,
      purpose: 'visual-review',
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(sessionId ? { sessionId } : {}),
    }
    const collected = await collectText(llm.stream(options), maxOutputChars, maxTokens)
    if (collected.status !== 'text') return collected
    const parsed = parseReviewText(collected.text, maxOutputChars)
    if (!parsed.ok) {
      return skipped(parsed.reason, parsed.message, { raw_text: collected.text })
    }
    return {
      status: 'ok',
      review: parsed.value,
      usage: collected.usage,
      provider,
      model,
      raw_text: collected.text,
    }
  } catch (error) {
    if (signal?.aborted) {
      const reason = signal.reason instanceof Error ? signal.reason.message : String(signal.reason ?? '')
      return skipped(reason === 'review_timeout' ? 'timeout' : 'aborted', reason || '评审已取消')
    }
    return skipped('provider_error', redactError(error instanceof Error ? error.message : String(error)))
  }
}
