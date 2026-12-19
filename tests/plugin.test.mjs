import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import test from 'node:test'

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
    maxInputChars: 2048,
    maxOutputChars: 4096,
    maxTokens: 512,
    timeoutMs: 5000,
    ...extra,
  }
}

test('disabled plugin registers nothing; enabled tool exposes explicit input/output limits', async () => {
  const disabled = createHarness({ enabled: false })
  assert.equal(disabled.tools.size, 0)
  disabled.dispose()

  const fixture = await makeFixture()
  try {
    const harness = createHarness(enabledConfig(fixture, { maxInputChars: 3000, maxOutputChars: 2000 }))
    const tool = harness.tools.get('visual_review_submit')
    assert.ok(tool)
    assert.ok(harness.tools.get('visual_review_result'))
    assert.match(tool.description, /3000 字符/)
    assert.match(tool.description, /2000 字符/)
    assert.match(tool.description, /deepseek-official\/deepseek-flash/)
    assert.match(tool.description, new RegExp(fixture.shots.replaceAll('\\', '\\\\')))
    assert.equal(tool.parameters.properties.spec.maxLength, 3000)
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
    const submitted = await tool.execute(
      {
        images: [fixture.imagePath],
        page: 'ingest',
        spec: '用户导入 TCX/GPX/FIT，并看到摘要后开始分析',
        designTokens: '{"accent":"#3DDC97"}',
      },
      execFor(fixture),
    )
    assert.equal(submitted.status, 'running')
    assert.ok(submitted.job_id.startsWith('visual-review-'))
    assert.equal(submitted.reviewer_provider, 'deepseek-official')
    assert.equal(submitted.reviewer_model, 'deepseek-flash')
    const job = harness.jobs.get(submitted.job_id)
    assert.ok(job)
    const outcome = await job.settledPromise
    assert.equal(outcome.status, 'completed')
    const record = JSON.parse(outcome.result)
    assert.equal(record.status, 'ok')
    assert.equal(record.review.verdict, validReview().verdict)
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
    assert.equal(JSON.parse(await fs.readFile(record.outputPath, 'utf8')).jobId, submitted.job_id)
    harness.dispose()
  } finally {
    await fixture.cleanup()
  }
})

test('over-limit input is skipped before job creation; concurrent submit returns busy', async () => {
  const fixture = await makeFixture()
  try {
    const deferred = deferredStream('{"verdict":')
    const harness = createHarness(enabledConfig(fixture), { stream: () => deferred.stream })
    const tool = harness.tools.get('visual_review_submit')
    const tooLarge = await tool.execute(
      { images: [fixture.imagePath], spec: 'x'.repeat(2000), designTokens: 'y'.repeat(100) },
      execFor(fixture),
    )
    assert.equal(tooLarge.status, 'skipped')
    assert.equal(tooLarge.reason, 'input_too_large')
    assert.equal(tooLarge.retryable, false)
    assert.equal(harness.jobs.size, 0)
    const empty = await tool.execute({ images: [fixture.imagePath] }, execFor(fixture))
    assert.equal(empty.status, 'skipped')
    assert.equal(empty.reason, 'empty_review_input')
    assert.equal(harness.jobs.size, 0)

    const first = await tool.execute({ images: [fixture.imagePath], spec: 'small' }, execFor(fixture))
    assert.equal(first.status, 'running')
    const second = await tool.execute({ images: [fixture.imagePath], spec: 'again' }, execFor(fixture))
    assert.equal(second.status, 'busy')
    assert.equal(second.active_job_id, first.job_id)
    const running = await harness.tools.get('visual_review_result').execute(
      { job_id: first.job_id },
      execFor(fixture),
    )
    assert.equal(running.status, 'running')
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
    const first = await tool.execute({ images: [fixture.imagePath], spec: 'spec' }, execFor(fixture))
    const outcome = await harness.jobs.get(first.job_id).settledPromise
    assert.equal(outcome.status, 'completed')
    assert.equal(JSON.parse(outcome.result).reason, 'timeout')
    const timedOut = await harness.tools.get('visual_review_result').execute(
      { job_id: first.job_id },
      execFor(fixture),
    )
    assert.equal(timedOut.status, 'skipped')
    assert.equal(timedOut.reason, 'timeout')
    const blocked = await tool.execute({ images: [fixture.imagePath], spec: 'spec' }, execFor(fixture))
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
    const active = await secondTool.execute({ images: [fixture.imagePath], spec: 'spec' }, execFor(fixture))
    secondHarness.dispose()
    const killed = await secondHarness.jobs.get(active.job_id).settledPromise
    assert.equal(killed.status, 'killed')
    harness.dispose()
  } finally {
    await fixture.cleanup()
  }
})
