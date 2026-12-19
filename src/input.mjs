export const CONTEXT_FIELD_LIMITS = Object.freeze({
  page: 200,
  projectSummary: 2400,
  userRequestSummary: 2400,
  acceptance: 1400,
  styleSummary: 1600,
})

function readText(value, name, limit, required) {
  if (value === undefined || value === null) {
    if (required) return { ok: false, reason: 'empty_review_input', message: `${name} 必填` }
    return { ok: true, value: '' }
  }
  if (typeof value !== 'string') {
    return { ok: false, reason: 'invalid_input', message: `${name} 必须是字符串` }
  }
  const trimmed = value.trim()
  if (required && trimmed === '') {
    return { ok: false, reason: 'empty_review_input', message: `${name} 不能为空` }
  }
  if (value.length > limit) {
    return { ok: false, reason: 'input_too_large', message: `${name} 超过 ${limit} 字符上限` }
  }
  return { ok: true, value: trimmed }
}

export function buildReviewInput(rawArgs, images, config) {
  if (rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return { ok: false, reason: 'invalid_input', message: '参数必须是对象' }
  }
  const page = readText(rawArgs.page, 'page', CONTEXT_FIELD_LIMITS.page, false)
  const projectSummary = readText(
    rawArgs.projectSummary,
    'projectSummary',
    CONTEXT_FIELD_LIMITS.projectSummary,
    true,
  )
  const userRequestSummary = readText(
    rawArgs.userRequestSummary,
    'userRequestSummary',
    CONTEXT_FIELD_LIMITS.userRequestSummary,
    true,
  )
  const acceptance = readText(rawArgs.acceptance, 'acceptance', CONTEXT_FIELD_LIMITS.acceptance, false)
  const styleSummary = readText(rawArgs.styleSummary, 'styleSummary', CONTEXT_FIELD_LIMITS.styleSummary, false)
  for (const parsed of [page, projectSummary, userRequestSummary, acceptance, styleSummary]) {
    if (!parsed.ok) return parsed
  }
  const total = page.value.length + projectSummary.value.length + userRequestSummary.value.length
    + acceptance.value.length + styleSummary.value.length
  if (total > config.maxInputChars) {
    return {
      ok: false,
      reason: 'input_too_large',
      message: `评审上下文共 ${total} 字符，超过 ${config.maxInputChars} 字符上限；请压缩总结后再试`,
    }
  }
  const imageLines = images.map((image, index) => `${index + 1}. ${image.name}`).join('\n')
  const userText = [
    `PAGE: ${page.value || 'unspecified'}`,
    '',
    'PRODUCT SUMMARY (what this project is; from README/AGENTS summary):',
    projectSummary.value,
    '',
    'USER REQUEST SUMMARY (what the user wants this time):',
    userRequestSummary.value,
    '',
    'ACCEPTANCE CRITERIA:',
    acceptance.value || '(not provided)',
    '',
    'STYLE / DESIGN TOKEN SUMMARY:',
    styleSummary.value || '(not provided)',
    '',
    'SCREENSHOTS (in display order):',
    imageLines,
  ].join('\n')
  return {
    ok: true,
    page: page.value || 'page',
    text: userText,
    inputChars: total,
    fields: {
      page: page.value,
      projectSummary: projectSummary.value,
      userRequestSummary: userRequestSummary.value,
      acceptance: acceptance.value,
      styleSummary: styleSummary.value,
    },
  }
}
