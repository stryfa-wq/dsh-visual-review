import { appendHistory, buildAuditRecord, historyEntry, persistAudit } from './audit.mjs'
import { withGuidance } from './guidance.mjs'
import { persistResult } from './results.mjs'

export async function finalizeJobResult({
  jobId,
  startedAt,
  startedMs,
  caller,
  config,
  systemPrompt,
  input,
  images,
  result,
  warn,
}) {
  const {
    raw_text: rawOutput,
    provider: resultProvider,
    model: resultModel,
    ...publicFields
  } = result
  const finishedAt = new Date().toISOString()
  let record = withGuidance({
    jobId,
    page: input.page,
    createdAt: startedAt,
    finishedAt,
    ...publicFields,
    provider: resultProvider ?? config.provider,
    model: resultModel ?? config.model,
  })
  try {
    record.outputPath = await persistResult(config, record)
  } catch (error) {
    warn('could not persist result', error)
  }
  let auditPath = null
  try {
    const auditRecord = buildAuditRecord({
      jobId,
      createdAt: startedAt,
      finishedAt,
      durationMs: Date.now() - startedMs,
      caller,
      config,
      systemPrompt,
      input,
      images,
      publicResult: record,
      rawOutput,
    })
    auditPath = await persistAudit(config, auditRecord)
  } catch (error) {
    warn('could not persist audit', error)
  }
  try {
    await appendHistory(config, historyEntry(record, auditPath))
  } catch (error) {
    warn('could not persist history', error)
  }
  return { record, serialized: JSON.stringify(record, null, 2) }
}
