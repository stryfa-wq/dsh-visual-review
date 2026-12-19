import assert from 'node:assert/strict'
import test from 'node:test'

import { parseReviewText } from '../src/review-schema.mjs'
import { runReview } from '../src/review.mjs'
import { VALID_PNG, textStream, validReview } from './helpers.mjs'

test('review schema accepts fenced JSON and rejects limits/conflicts', () => {
  const valid = parseReviewText(`\`\`\`json\n${JSON.stringify(validReview())}\n\`\`\``, 4096)
  assert.equal(valid.ok, true)
  assert.equal(valid.value.verdict, 'needs_revision')
  assert.deepEqual(valid.value.product_suggestions, [])

  const suggested = parseReviewText(
    JSON.stringify(validReview({
      product_suggestions: [{
        idea: '增加最近骑行快捷入口',
        why: '减少重复选择文件的步骤',
        evidence: '当前页面只有文件选择',
        requires_human_approval: true,
      }],
    })),
    4096,
  )
  assert.equal(suggested.ok, true)
  assert.equal(suggested.value.product_suggestions[0].requires_human_approval, true)

  const unapproved = parseReviewText(
    JSON.stringify(validReview({
      product_suggestions: [{ idea: 'x', why: 'y', evidence: 'z' }],
    })),
    4096,
  )
  assert.equal(unapproved.ok, false)
  assert.equal(unapproved.reason, 'invalid_review_json')

  const long = parseReviewText(`{"verdict":"pass","summary":"${'x'.repeat(1200)}"}`, 256)
  assert.equal(long.ok, false)
  assert.equal(long.reason, 'output_too_long')

  const conflict = parseReviewText(JSON.stringify(validReview({ verdict: 'pass' })), 4096)
  assert.equal(conflict.ok, false)
  assert.equal(conflict.reason, 'invalid_review_json')
  assert.match(conflict.message, /blocking/)

  const p2Issue = { ...validReview().blocking[0], severity: 'P2' }
  const downgraded = parseReviewText(
    JSON.stringify(validReview({ verdict: 'pass', blocking: [], visual_issues: [p2Issue] })),
    8192,
  )
  assert.equal(downgraded.ok, true)
  assert.equal(downgraded.value.verdict, 'needs_revision')
  assert.match(downgraded.value.summary, /插件校正/)

  const p3Pass = parseReviewText(
    JSON.stringify(validReview({
      verdict: 'pass',
      blocking: [],
      visual_issues: [{ ...p2Issue, severity: 'P3' }],
    })),
    8192,
  )
  assert.equal(p3Pass.ok, true)
  assert.equal(p3Pass.value.verdict, 'pass')
})

test('review call carries provider/model, images, temperature, tools-off and explicit limits', async () => {
  let captured
  const saved = []
  const llm = {
    async resolveModelInfo(provider, model) {
      assert.equal(provider, 'deepseek-official')
      assert.equal(model, 'deepseek-flash')
      return { provider, id: model, name: model, inputModalities: ['text', 'image'] }
    },
    stream(options) {
      captured = options
      return textStream(JSON.stringify(validReview()))
    },
  }
  const attachments = {
    async saveImage(input) {
      saved.push(input)
      return { attachmentId: 'sha256:test', mediaType: input.mediaType, bytes: input.data.length, width: 1, height: 1 }
    },
  }
  const result = await runReview({
    llm,
    attachments,
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    reasoningEffort: 'low',
    images: [{ bytes: VALID_PNG, mediaType: 'image/png', name: 'page.png' }],
    userText: 'PAGE: ingest\nPRODUCT SUMMARY: RideWellYa\nUSER REQUEST SUMMARY: choose a file',
    maxInputChars: 8000,
    maxOutputChars: 8192,
    maxTokens: 8192,
    signal: new AbortController().signal,
    sessionId: 'sess-1',
  })
  assert.equal(result.status, 'ok')
  assert.equal(result.review.verdict, 'needs_revision')
  assert.equal(saved.length, 1)
  assert.equal(saved[0].mediaType, 'image/png')
  assert.equal(captured.provider, 'deepseek-official')
  assert.equal(captured.model, 'deepseek-flash')
  assert.equal(captured.maxTokens, 8192)
  assert.equal(captured.temperature, 0)
  assert.equal(captured.reasoningEffort, 'low')
  assert.equal(captured.tools, undefined)
  assert.match(captured.system, /8000 characters/)
  assert.match(captured.system, /8192 characters/)
  assert.match(captured.system, /8192 tokens/)
  assert.match(captured.system, /thinking tokens share this budget/)
  assert.match(captured.system, /ONLY to the supplied screenshots/)
  assert.match(captured.system, /Intentional simplicity is allowed/)
  assert.match(captured.system, /规划中/)
  assert.match(captured.system, /only P3 polish/)
  assert.equal(captured.messages[0].content[0].type, 'text')
  assert.equal(captured.messages[0].content[1].type, 'image')
})

test('non-vision and provider failures downgrade to skipped', async () => {
  const attachments = { saveImage: async () => ({ attachmentId: 'sha256:x' }) }
  const base = {
    attachments,
    provider: 'p',
    model: 'm',
    images: [{ bytes: VALID_PNG, mediaType: 'image/png', name: 'page.png' }],
    userText: 'SPEC',
    maxInputChars: 8000,
    maxOutputChars: 4096,
    maxTokens: 512,
    signal: new AbortController().signal,
  }
  const nonVision = await runReview({
    ...base,
    llm: {
      resolveModelInfo: async (provider, model) => ({ provider, id: model, name: model, inputModalities: ['text'] }),
      stream: () => {
        throw new Error('must not be called')
      },
    },
  })
  assert.equal(nonVision.status, 'skipped')
  assert.equal(nonVision.reason, 'model_not_vision')

  const failure = await runReview({
    ...base,
    llm: {
      resolveModelInfo: async (provider, model) => ({ provider, id: model, name: model, inputModalities: ['text', 'image'] }),
      stream: async function* failing() {
        yield { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: 'too many requests' } } }
      },
    },
  })
  assert.equal(failure.status, 'skipped')
  assert.equal(failure.reason, 'provider_error')
  assert.match(failure.message, /RATE_LIMIT/)

  const truncated = await runReview({
    ...base,
    maxTokens: 512,
    llm: {
      resolveModelInfo: async (provider, model) => ({ provider, id: model, name: model, inputModalities: ['text', 'image'] }),
      stream: () => textStream('', 'max-tokens'),
    },
  })
  assert.equal(truncated.status, 'skipped')
  assert.equal(truncated.reason, 'truncated')
  assert.match(truncated.message, /512/)
  assert.match(truncated.message, /推理 token/)

  const tooLong = await runReview({
    ...base,
    maxOutputChars: 100,
    llm: {
      resolveModelInfo: async (provider, model) => ({ provider, id: model, name: model, inputModalities: ['text', 'image'] }),
      stream: () => textStream('x'.repeat(200)),
    },
  })
  assert.equal(tooLong.status, 'skipped')
  assert.equal(tooLong.reason, 'output_too_long')
})
