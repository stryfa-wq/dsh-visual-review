import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'

import { DEFAULTS, normalizeConfig } from '../src/config.mjs'
import { buildReviewInput } from '../src/input.mjs'
import { loadImages } from '../src/media.mjs'
import { VALID_PNG, makeFixture } from './helpers.mjs'

test('config exposes explicit input/output character limits and validates bounds', () => {
  const config = normalizeConfig()
  assert.equal(config.enabled, false)
  assert.equal(config.maxInputChars, 8000)
  assert.equal(config.maxInputChars, DEFAULTS.maxInputChars)
  assert.equal(config.maxOutputChars, DEFAULTS.maxOutputChars)
  assert.equal(config.maxOutputChars, 8192)
  assert.equal(config.maxTokens, DEFAULTS.maxTokens)
  assert.equal(config.maxTokens, 8192)
  assert.equal(normalizeConfig({ maxOutputChars: 16384, maxTokens: 16384 }).maxTokens, 16384)
  assert.throws(() => normalizeConfig({ maxInputChars: 10 }), /maxInputChars/)
  assert.throws(() => normalizeConfig({ maxInputChars: 8001 }), /maxInputChars/)
  assert.throws(() => normalizeConfig({ maxOutputChars: 999999 }), /maxOutputChars/)
  assert.throws(() => normalizeConfig({ maxTokens: 16385 }), /maxTokens/)
  assert.throws(() => normalizeConfig({ maxImageBytes: 4096, maxTotalImageBytes: 1024 }), />= maxImageBytes/)
})

test('image loading enforces allowlist, symlink escape, type, duplicate and size limits', async () => {
  const fixture = await makeFixture()
  try {
    const largePng = Buffer.concat([VALID_PNG, Buffer.alloc(2048)])
    const imagePath = path.join(fixture.shots, 'image.png')
    await fs.writeFile(imagePath, largePng)
    const base = normalizeConfig({
      allowedImageDirs: [fixture.shots],
      maxImageBytes: largePng.length,
      maxTotalImageBytes: largePng.length,
    })
    const ok = await loadImages([imagePath], base, fixture.root)
    assert.equal(ok.ok, true)
    assert.equal(ok.images[0].mediaType, 'image/png')

    const outside = path.join(fixture.root, 'outside.png')
    await fs.writeFile(outside, largePng)
    assert.equal((await loadImages([outside], base, fixture.root)).reason, 'image_outside_allowed_dirs')

    const link = path.join(fixture.shots, 'escape.png')
    await fs.symlink(outside, link)
    assert.equal((await loadImages([link], base, fixture.root)).reason, 'image_outside_allowed_dirs')

    const fake = path.join(fixture.shots, 'fake.png')
    await fs.writeFile(fake, Buffer.from('not an image'))
    assert.equal((await loadImages([fake], base, fixture.root)).reason, 'unsupported_image_type')
    const tooBig = path.join(fixture.shots, 'too-big.png')
    await fs.writeFile(tooBig, Buffer.concat([largePng, Buffer.from([0])]))
    assert.equal((await loadImages([tooBig], base, fixture.root)).reason, 'image_too_large')
    assert.equal((await loadImages([imagePath, imagePath], base, fixture.root)).reason, 'duplicate_image')
  } finally {
    await fixture.cleanup()
  }
})

test('review input uses character budgets and never includes absolute image paths', async () => {
  const fixture = await makeFixture()
  try {
    const images = [{ path: fixture.imagePath, name: 'page.png' }]
    const small = normalizeConfig()
    const ok = buildReviewInput(
      {
        page: 'ingest',
        projectSummary: 'RideWellYa 是面向个人骑友的骑行生物力学分析与 fitting 工具。',
        userRequestSummary: '导入页必须显示文件选择和解析摘要。',
        acceptance: '用户无需填写内部 ID 即可开始分析。',
        styleSummary: '{"accent":"#3DDC97"}',
      },
      images,
      small,
    )
    assert.equal(ok.ok, true)
    assert.match(ok.text, /page\.png/)
    assert.match(ok.text, /PRODUCT SUMMARY/)
    assert.match(ok.text, /USER REQUEST SUMMARY/)
    assert.doesNotMatch(ok.text, new RegExp(fixture.shots.replaceAll('\\', '\\\\')))

    const tiny = normalizeConfig({ maxInputChars: 1024 })
    const tooLarge = buildReviewInput(
      {
        projectSummary: 'x'.repeat(1000),
        userRequestSummary: 'y'.repeat(100),
      },
      images,
      tiny,
    )
    assert.equal(tooLarge.ok, false)
    assert.equal(tooLarge.reason, 'input_too_large')
    assert.match(tooLarge.message, /1024/)
    const empty = buildReviewInput({ page: 'ingest' }, images, small)
    assert.equal(empty.ok, false)
    assert.equal(empty.reason, 'empty_review_input')
    const missingUser = buildReviewInput({ projectSummary: '项目说明' }, images, small)
    assert.equal(missingUser.ok, false)
    assert.equal(missingUser.reason, 'empty_review_input')
  } finally {
    await fixture.cleanup()
  }
})
