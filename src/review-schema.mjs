const TOP_KEYS = new Set([
  'verdict',
  'summary',
  'blocking',
  'visual_issues',
  'content_gaps',
  'product_suggestions',
  'next_checks',
  'privacy_flags',
])
const ISSUE_KEYS = new Set(['severity', 'screen', 'area', 'evidence', 'fix', 'acceptance'])
const SUGGESTION_KEYS = new Set(['idea', 'why', 'evidence', 'requires_human_approval'])
const VERDICTS = new Set(['pass', 'needs_revision', 'fail'])
const SEVERITIES = new Set(['P0', 'P1', 'P2', 'P3'])

function fail(reason, message) {
  return { ok: false, reason, message }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function requireText(value, name, maxLength, optional = false) {
  if (value === undefined && optional) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${name} 必须是非空字符串`)
  }
  const trimmed = value.trim()
  if (trimmed.length > maxLength) {
    throw new Error(`${name} 超过 ${maxLength} 字符上限`)
  }
  return trimmed
}

function validateIssue(item, name) {
  if (!isPlainObject(item)) throw new Error(`${name} 必须是对象`)
  for (const key of Object.keys(item)) {
    if (!ISSUE_KEYS.has(key)) throw new Error(`${name} 包含未知字段 ${key}`)
  }
  const severity = requireText(item.severity, `${name}.severity`, 8)
  if (!SEVERITIES.has(severity)) throw new Error(`${name}.severity 必须是 P0/P1/P2/P3`)
  const issue = {
    severity,
    area: requireText(item.area, `${name}.area`, 400),
    evidence: requireText(item.evidence, `${name}.evidence`, 400),
    fix: requireText(item.fix, `${name}.fix`, 400),
    acceptance: requireText(item.acceptance, `${name}.acceptance`, 400),
  }
  const screen = requireText(item.screen, `${name}.screen`, 120, true)
  if (screen !== undefined) issue.screen = screen
  return issue
}

function validateIssueArray(value, name) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 6) {
    throw new Error(`${name} 必须是数组且最多 6 项`)
  }
  return value.map((item, index) => validateIssue(item, `${name}[${index}]`))
}

function validateStringArray(value, name, maxLength) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 8) {
    throw new Error(`${name} 必须是数组且最多 8 项`)
  }
  return value.map((item, index) => requireText(item, `${name}[${index}]`, maxLength))
}

function validateSuggestion(item, name) {
  if (!isPlainObject(item)) throw new Error(`${name} 必须是对象`)
  for (const key of Object.keys(item)) {
    if (!SUGGESTION_KEYS.has(key)) throw new Error(`${name} 包含未知字段 ${key}`)
  }
  if (item.requires_human_approval !== true) {
    throw new Error(`${name}.requires_human_approval 必须为 true`)
  }
  return {
    idea: requireText(item.idea, `${name}.idea`, 300),
    why: requireText(item.why, `${name}.why`, 300),
    evidence: requireText(item.evidence, `${name}.evidence`, 300),
    requires_human_approval: true,
  }
}

function validateSuggestionArray(value, name) {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 4) {
    throw new Error(`${name} 必须是数组且最多 4 项`)
  }
  return value.map((item, index) => validateSuggestion(item, `${name}[${index}]`))
}

export function parseReviewText(rawText, maxOutputChars = 8192) {
  if (typeof rawText !== 'string' || rawText.trim() === '') {
    return fail('invalid_review_json', '评审模型没有返回文本')
  }
  if (rawText.length > maxOutputChars) {
    return fail('output_too_long', `评审输出 ${rawText.length} 字符，超过 ${maxOutputChars} 字符上限`)
  }
  let source = rawText.trim()
  const fenced = source.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  if (fenced) source = fenced[1].trim()
  const start = source.indexOf('{')
  const end = source.lastIndexOf('}')
  if (start < 0 || end < start) return fail('invalid_review_json', '评审输出不是 JSON 对象')
  let parsed
  try {
    parsed = JSON.parse(source.slice(start, end + 1))
  } catch (error) {
    return fail('invalid_review_json', `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`)
  }
  if (!isPlainObject(parsed)) return fail('invalid_review_json', '评审输出必须是 JSON 对象')
  try {
    for (const key of Object.keys(parsed)) {
      if (!TOP_KEYS.has(key)) throw new Error(`未知顶层字段 ${key}`)
    }
    let verdict = requireText(parsed.verdict, 'verdict', 32)
    if (!VERDICTS.has(verdict)) throw new Error('verdict 必须是 pass/needs_revision/fail')
    let summary = requireText(parsed.summary, 'summary', 800)
    const blocking = validateIssueArray(parsed.blocking, 'blocking')
    const visualIssues = validateIssueArray(parsed.visual_issues, 'visual_issues')
    const contentGaps = validateIssueArray(parsed.content_gaps, 'content_gaps')
    const productSuggestions = validateSuggestionArray(parsed.product_suggestions, 'product_suggestions')
    if (blocking.length + visualIssues.length + contentGaps.length > 12) {
      throw new Error('问题总数超过 12 项上限')
    }
    if (blocking.length > 0 && verdict === 'pass') {
      throw new Error('存在 blocking 问题时 verdict 不能为 pass')
    }
    const hasRevisionIssue = [...blocking, ...visualIssues, ...contentGaps]
      .some(issue => issue.severity !== 'P3')
    if (verdict === 'pass' && hasRevisionIssue) {
      // Never let a model-level pass bypass the strict no-P0/P1/P2 contract.
      verdict = 'needs_revision'
      summary = `插件校正：仍有 P0/P1/P2，不能 pass。${summary}`.slice(0, 800)
    }
    return {
      ok: true,
      value: {
        verdict,
        summary,
        blocking,
        visual_issues: visualIssues,
        content_gaps: contentGaps,
        product_suggestions: productSuggestions,
        next_checks: validateStringArray(parsed.next_checks, 'next_checks', 240),
        privacy_flags: validateStringArray(parsed.privacy_flags, 'privacy_flags', 240),
      },
    }
  } catch (error) {
    return fail('invalid_review_json', error instanceof Error ? error.message : String(error))
  }
}
