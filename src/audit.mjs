import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import { resolveOutputDir } from './config.mjs'
import { skip } from './outcomes.mjs'

export function sha256Text(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex')
}

function sha256Bytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function imageDescriptors(images) {
  return images.map(image => ({
    name: image.name,
    path: image.path,
    bytes: image.size,
    mediaType: image.mediaType,
    sha256: sha256Bytes(image.bytes),
  }))
}

export function callerDescriptor(exec) {
  let model = null
  try {
    model = exec?.agent?.model?.current?.() ?? null
  } catch {
    // Caller model is audit-only metadata; never fail a review because of it.
  }
  return {
    agentId: exec?.agent?.id ?? null,
    sessionId: exec?.agent?.session?.id ?? null,
    model,
  }
}

export function auditDirectory(config) {
  return path.join(resolveOutputDir(config), 'audit')
}

export function auditFilePath(config, jobId) {
  return path.join(auditDirectory(config), `${jobId}.json`)
}

export async function persistAudit(config, record) {
  const directory = auditDirectory(config)
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  const target = auditFilePath(config, record.jobId)
  await fs.writeFile(target, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  await fs.chmod(target, 0o600).catch(() => {})
  return target
}

export async function appendHistory(config, item) {
  const directory = resolveOutputDir(config)
  await fs.mkdir(directory, { recursive: true, mode: 0o700 })
  const target = path.join(directory, 'history.jsonl')
  await fs.appendFile(target, `${JSON.stringify(item)}\n`, { encoding: 'utf8', mode: 0o600 })
  await fs.chmod(target, 0o600).catch(() => {})
  return target
}

export async function readHistory(config, limit = 10) {
  const target = path.join(resolveOutputDir(config), 'history.jsonl')
  let text
  try {
    text = await fs.readFile(target, 'utf8')
  } catch {
    return []
  }
  const lines = text.split('\n').filter(Boolean).slice(-limit)
  const items = []
  for (const line of lines) {
    try {
      const value = JSON.parse(line)
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) items.push(value)
    } catch {
      // Ignore a truncated or hand-edited history line instead of failing the query.
    }
  }
  return items.reverse()
}

export function buildAuditRecord({
  jobId,
  createdAt,
  finishedAt,
  durationMs,
  caller,
  config,
  systemPrompt,
  input,
  images,
  publicResult,
  rawOutput,
}) {
  return {
    schemaVersion: 1,
    jobId,
    createdAt,
    finishedAt,
    durationMs,
    caller,
    reviewer: {
      provider: config.provider,
      model: config.model,
      reasoningEffort: config.reasoningEffort || null,
      maxInputChars: config.maxInputChars,
      maxOutputChars: config.maxOutputChars,
      maxTokens: config.maxTokens,
      timeoutMs: config.timeoutMs,
    },
    request: {
      systemPrompt,
      systemPromptSha256: sha256Text(systemPrompt),
      userText: input.text,
      inputChars: input.inputChars,
      fields: input.fields,
    },
    images: imageDescriptors(images),
    output: {
      publicResult,
      rawOutput: typeof rawOutput === 'string' ? rawOutput : null,
    },
  }
}

export function historyEntry(publicResult, auditPath) {
  return {
    jobId: publicResult.jobId,
    createdAt: publicResult.createdAt,
    finishedAt: publicResult.finishedAt,
    page: publicResult.page,
    status: publicResult.status,
    verdict: publicResult.review?.verdict ?? null,
    summary: publicResult.review?.summary ?? publicResult.message ?? null,
    provider: publicResult.provider ?? null,
    model: publicResult.model ?? null,
    publicResultPath: publicResult.outputPath ?? null,
    auditPath,
  }
}

export async function queryHistory(config, args = {}) {
  const rawLimit = args?.limit ?? 10
  if (!Number.isSafeInteger(rawLimit) || rawLimit < 1 || rawLimit > 20) {
    return skip('invalid_input', 'limit 必须是 1..20 的整数')
  }
  const items = await readHistory(config, rawLimit)
  return {
    status: 'ok',
    count: items.length,
    items,
    message: '仅返回评审审计索引，不包含完整上下文或 raw output；完整审计请人工查看 auditPath',
  }
}
