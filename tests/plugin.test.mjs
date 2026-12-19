import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import { buildNextActions } from '../src/guidance.mjs'
import { createHarness, deferredStream, makeFixture, validReview } from './helpers.mjs'

function execFor(fixture) {
  return {
    callId: 'call-review',
    rootCallId: 'call-review',
    agent: {
      id: 'session-test',
      session: { id: 'session-test', header: { cwd: fixture.root } },
    },
  }
}

function enabledConfig(fixture, extra = {}) {
  return {
    enabled: true,
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    allowedImageDirs: [fixture.shots],
    outputDir: fixture.outputDir,
    maxImages: 3,
    maxInputChars: 8000,
    maxOutputChars: 4096,
    maxTokens: 512,
    timeoutMs: 5000,
    ...extra,
  }
}

function validArgs(fixture, overrides = {}) {
  return {
    images: [fixture.imagePath],
    page: 'ingest',
    projectSummary: 'RideWellYa 是面向个人骑友的骑行生物力学分析与 fitting 工具。',
    userRequestSummary: '用户需要导入 TCX/GPX/FIT，看到解析摘要后开始分析。',
    acceptance: '用户无需填写 session_id；空态和错误态有说明。',
    styleSummary: 'telemetry-dark; accent #3DDC97',
    ...overrides,
  }
}

test('disabled plugin registers nothing; enabled tool exposes explicit input/output limits', async () => {
  const manifest = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'))
  const zhMeta = JSON.parse(await fs.readFile(new URL('../locale/zh.json', import.meta.url), 'utf8'))
  assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
  assert.match(zhMeta.meta.description, /审计历史/)

  const disabled = createHarness({ enabled: false })
  assert.equal(disabled.tools.size, 0)
  disabled.dispose()

  const fixture = await makeFixture()
  try {
    const harness = createHarness(enabledConfig(fixture, { maxInputChars: 3000, maxOutputChars: 2000 }))
    const tool = harness.tools.get('visual_review_submit')
    assert.ok(tool)
    assert.ok(harness.tools.get('visual_review_result'))
    assert.ok(harness.tools.get('visual_review_history'))
    assert.match(harness.tools.get('visual_review_history').description, /不加载完整/)
    assert.match(tool.description, /含模型推理 token/)
    assert.match(tool.description, /不等于全站通过/)
    assert.match(tool.description, /合理简洁/)
    assert.match(tool.description, /3000 字符/)
    assert.match(tool.description, /2000 字符/)
    assert.match(tool.description, /deepseek-official\/deepseek-flash/)
    assert.match(tool.description, /projectSummary/)
    assert.match(tool.description, new RegExp(fixture.shots.replaceAll('\\', '\\\\')))
    assert.equal(tool.parameters.properties.projectSummary.maxLength, 2400)
    assert.equal(tool.parameters.properties.userRequestSummary.maxLength, 2400)
    assert.equal(tool.parameters.properties.acceptance.maxLength, 1400)
    assert.equal(tool.parameters.properties.styleSummary.maxLength, 1600)
    assert.equal(tool.parameters.properties.images.maxItems, 3)
    harness.dispose()
    assert.equal(harness.tools.size, 0)
  } finally {
    await fixture.cleanup()
  }
})

test('submit returns immediately and background job produces validated JSON + output file', async () => {
  const fixture = await makeFixture()
  try {
    const harness = createHarness(enabledConfig(fixture))
    const tool = harness.tools.get('visual_review_submit')
    const submitted = await tool.execute(validArgs(fixture), execFor(fixture))
    assert.equal(submitted.status, 'running')
    assert.ok(submitted.job_id.startsWith('visual-review-'))
    assert.equal(submitted.reviewer_provider, 'deepseek-official')
    assert.equal(submitted.reviewer_model, 'deepseek-flash')
    assert.equal(submitted.review_round_policy.max_additional_rounds, 2)
    assert.equal(submitted.review_round_policy.max_additional_rounds_per_page, 2)
    assert.equal(submitted.review_round_policy.scope, 'submitted_screenshots_only')
    assert.match(submitted.next_actions[0], /继续本地/)
    const job = harness.jobs.get(submitted.job_id)
    assert.ok(job)
    const outcome = await job.settledPromise
    assert.equal(outcome.status, 'completed')
    const record = JSON.parse(outcome.result)
    assert.equal(record.status, 'ok')
    assert.equal(record.review.verdict, validReview().verdict)
    assert.match(record.next_actions[0], /blocking/)
    assert.equal(record.review_round_policy.fresh_screenshots, true)
    assert.equal(record.raw_text, undefined)
    assert.equal(record.projectSummary, undefined)
    assert.equal(record.userRequestSummary, undefined)
    assert.equal(record.systemPrompt, undefined)
    const final = await harness.tools.get('visual_review_result').execute(
      { job_id: submitted.job_id },
      execFor(fixture),
    )
    assert.equal(final.status, 'ok')
    assert.equal(final.review.verdict, validReview().verdict)
    assert.equal(harness.calls.saveImage.length, 1)
    assert.equal(harness.calls.llm.length, 1)
    assert.equal(harness.calls.llm[0].provider, 'deepseek-official')
    assert.equal(harness.calls.llm[0].model, 'deepseek-flash')
    assert.equal(harness.calls.llm[0].tools, undefined)
    const persisted = JSON.parse(await fs.readFile(record.outputPath, 'utf8'))
    assert.equal(persisted.jobId, submitted.job_id)
    assert.equal(persisted.raw_text, undefined)
    assert.equal(persisted.projectSummary, undefined)

    const history = await harness.tools.get('visual_review_history').execute({ limit: 10 })
    assert.equal(history.status, 'ok')
    assert.equal(history.count, 1)
    assert.equal(history.items[0].jobId, submitted.job_id)
    assert.equal(history.items[0].status, 'ok')
    assert.equal(history.items[0].verdict, validReview().verdict)
    assert.match(history.items[0].auditPath, /history|audit/)
    assert.doesNotMatch(JSON.stringify(history), /raw_text|PRODUCT SUMMARY|RideWellYa 是面向个人骑友/)

    const audit = JSON.parse(await fs.readFile(history.items[0].auditPath, 'utf8'))
    assert.equal(audit.jobId, submitted.job_id)
    assert.match(audit.request.systemPrompt, /Runtime limits enforced by the harness/)
    assert.equal(audit.request.fields.projectSummary, validArgs(fixture).projectSummary)
    assert.equal(audit.request.fields.userRequestSummary, validArgs(fixture).userRequestSummary)
    assert.match(audit.images[0].sha256, /^[a-f0-9]{64}$/)
    assert.equal(audit.reviewer.maxTokens, 512)
    assert.equal(audit.output.rawOutput, JSON.stringify(validReview()))
    assert.equal(audit.output.publicResult.raw_text, undefined)
    assert.equal((await fs.stat(history.items[0].auditPath)).mode & 0o777, 0o600)
    assert.equal((await fs.stat(path.join(fixture.outputDir, 'history.jsonl'))).mode & 0o777, 0o600)

    const passActions = buildNextActions({
      status: 'ok',
      review: { verdict: 'pass', blocking: [], product_suggestions: [] },
    })
    assert.match(passActions[0], /不要为同一截图重复提交/)
    assert.match(passActions[1], /未评审的核心页面/)
    assert.match(passActions[2], /才做最终本地验收/)
    const suggestionActions = buildNextActions({
      status: 'ok',
      review: {
        verdict: 'needs_revision',
        blocking: [{ severity: 'P1' }],
        product_suggestions: [{ requires_human_approval: true }],
      },
    })
    assert.ok(suggestionActions.some(line => /不得自动实现/.test(line)))
    assert.match(buildNextActions({ status: 'skipped', reason: 'truncated' }).join(' '), /不要自动连续重试/)

    const badOut = path.join(fixture.root, 'bad-out')
    await fs.mkdir(badOut, { recursive: true })
    await fs.writeFile(path.join(badOut, 'audit'), 'not-a-directory')
    await fs.mkdir(path.join(badOut, 'history.jsonl'))
    const failOpen = createHarness(enabledConfig(fixture, { outputDir: badOut }))
    const failOpenSubmit = await failOpen.tools.get('visual_review_submit').execute(
      validArgs(fixture),
      execFor(fixture),
    )
    const failOpenOutcome = await failOpen.jobs.get(failOpenSubmit.job_id).settledPromise
    const failOpenRecord = JSON.parse(failOpenOutcome.result)
    assert.equal(failOpenRecord.status, 'ok')
    assert.ok(failOpenRecord.outputPath)
    assert.ok(failOpen.warnings.some(line => /could not persist audit/.test(line)))
    assert.ok(failOpen.warnings.some(line => /could not persist history/.test(line)))
    failOpen.dispose()
    harness.dispose()
  } finally {
    await fixture.cleanup()
  }
})

test('over-limit input is skipped before job creation; concurrent submit returns busy', async () => {
  const fixture = await makeFixture()
  try {
    const deferred = deferredStream('{"verdict":')
    const harness = createHarness(
      enabledConfig(fixture, { maxInputChars: 2048 }),
      { stream: () => deferred.stream },
    )
    const tool = harness.tools.get('visual_review_submit')
    const tooLarge = await tool.execute(
      validArgs(fixture, {
        projectSummary: 'x'.repeat(1200),
        userRequestSummary: 'y'.repeat(1000),
      }),
      execFor(fixture),
    )
    assert.equal(tooLarge.status, 'skipped')
    assert.equal(tooLarge.reason, 'input_too_large')
    assert.equal(tooLarge.retryable, false)
    assert.ok(tooLarge.next_actions.length > 0)
    assert.equal(harness.jobs.size, 0)
    const empty = await tool.execute(
      validArgs(fixture, { projectSummary: '', userRequestSummary: '' }),
      execFor(fixture),
    )
    assert.equal(empty.status, 'skipped')
    assert.equal(empty.reason, 'empty_review_input')
    assert.equal(harness.jobs.size, 0)

    const first = await tool.execute(validArgs(fixture), execFor(fixture))
    assert.equal(first.status, 'running')
    const second = await tool.execute(validArgs(fixture), execFor(fixture))
    assert.equal(second.status, 'busy')
    assert.equal(second.active_job_id, first.job_id)
    assert.ok(second.next_actions.length > 0)
    const running = await harness.tools.get('visual_review_result').execute(
      { job_id: first.job_id },
      execFor(fixture),
    )
    assert.equal(running.status, 'running')
    assert.ok(running.next_actions.length > 0)
    deferred.release()
    await harness.jobs.get(first.job_id).settledPromise
    harness.dispose()
  } finally {
    await fixture.cleanup()
  }
})

test('timeout fails open, circuit opens, and plugin disposal cancels active review', async () => {
  const fixture = await makeFixture()
  try {
    const hanging = options => (async function* abortable() {
      await new Promise((_, reject) => {
        if (options.signal.aborted) return reject(options.signal.reason)
        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
      })
    })()
    const harness = createHarness(
      enabledConfig(fixture, { timeoutMs: 100, circuitBreakerThreshold: 1, circuitCooldownMs: 60000 }),
      { stream: hanging },
    )
    const tool = harness.tools.get('visual_review_submit')
    const first = await tool.execute(validArgs(fixture), execFor(fixture))
    const outcome = await harness.jobs.get(first.job_id).settledPromise
    assert.equal(outcome.status, 'completed')
    assert.equal(JSON.parse(outcome.result).reason, 'timeout')
    const timedOut = await harness.tools.get('visual_review_result').execute(
      { job_id: first.job_id },
      execFor(fixture),
    )
    assert.equal(timedOut.status, 'skipped')
    assert.equal(timedOut.reason, 'timeout')
    assert.ok(timedOut.next_actions.length > 0)
    const blocked = await tool.execute(validArgs(fixture), execFor(fixture))
    assert.equal(blocked.status, 'skipped')
    assert.equal(blocked.reason, 'circuit_open')

    const guardHarness = createHarness(enabledConfig(fixture, { circuitBreakerThreshold: 1 }))
    const guardTool = guardHarness.tools.get('visual_review_submit')
    const invalid = await guardTool.execute({ images: [] }, execFor(fixture))
    assert.equal(invalid.status, 'skipped')
    assert.equal(invalid.reason, 'no_images')
    assert.equal(invalid.retryable, false)
    assert.equal(invalid.loop_guard, true)
    const loopBlocked = await guardTool.execute({ images: [] }, execFor(fixture))
    assert.equal(loopBlocked.status, 'skipped')
    assert.equal(loopBlocked.reason, 'loop_guard')
    assert.equal(loopBlocked.loop_guard, true)
    assert.equal(guardHarness.jobs.size, 0)
    guardHarness.dispose()

    const secondHarness = createHarness(
      enabledConfig(fixture, { timeoutMs: 5000 }),
      { stream: hanging },
    )
    const secondTool = secondHarness.tools.get('visual_review_submit')
    const active = await secondTool.execute(validArgs(fixture), execFor(fixture))
    secondHarness.dispose()
    const killed = await secondHarness.jobs.get(active.job_id).settledPromise
    assert.equal(killed.status, 'killed')
    harness.dispose()
  } finally {
    await fixture.cleanup()
  }
})
