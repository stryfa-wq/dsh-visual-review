import fs from 'node:fs/promises'
import path from 'node:path'

import { resolveOutputDir } from './config.mjs'

const JOB_ID_PATTERN = /^visual-review-[A-Za-z0-9_-]{1,96}$/

export function validJobId(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return JOB_ID_PATTERN.test(trimmed) ? trimmed : null
}

export async function persistResult(config, record) {
  const directory = resolveOutputDir(config)
  await fs.mkdir(directory, { recursive: true })
  const target = path.join(directory, `${record.jobId}.json`)
  await fs.writeFile(target, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  return target
}

export async function readPersistedResult(config, jobId) {
  const target = path.join(resolveOutputDir(config), `${jobId}.json`)
  try {
    const value = JSON.parse(await fs.readFile(target, 'utf8'))
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}
