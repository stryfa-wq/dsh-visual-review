import os from 'node:os'
import path from 'node:path'

export const DEFAULTS = Object.freeze({
  enabled: false,
  provider: '',
  model: '',
  reasoningEffort: '',
  allowedImageDirs: [],
  outputDir: '',
  maxImages: 3,
  maxImageBytes: 2 * 1024 * 1024,
  maxTotalImageBytes: 4 * 1024 * 1024,
  maxInputChars: 8000,
  maxOutputChars: 8192,
  maxTokens: 8192,
  timeoutMs: 180000,
  maxConcurrentJobs: 1,
  circuitBreakerThreshold: 3,
  circuitCooldownMs: 600000,
})

const LIMITS = Object.freeze({
  maxImages: [1, 8],
  maxImageBytes: [1024, 32 * 1024 * 1024],
  maxTotalImageBytes: [1024, 64 * 1024 * 1024],
  maxInputChars: [1024, 8000],
  maxOutputChars: [1024, 16384],
  maxTokens: [256, 16384],
  timeoutMs: [100, 600000],
  maxConcurrentJobs: [1, 4],
  circuitBreakerThreshold: [1, 20],
  circuitCooldownMs: [1000, 86400000],
})

function integer(value, name, fallback) {
  if (value === undefined || value === null) return fallback
  const [min, max] = LIMITS[name]
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new TypeError(`visual-review: ${name} must be an integer from ${min} to ${max}`)
  }
  return value
}

function text(value, name, fallback = '', max = 512) {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'string') throw new TypeError(`visual-review: ${name} must be a string`)
  const trimmed = value.trim()
  if (trimmed.length > max) throw new TypeError(`visual-review: ${name} must be <= ${max} characters`)
  return trimmed
}

function stringList(value, name, maxItems = 50) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new TypeError(`visual-review: ${name} must be an array with at most ${maxItems} items`)
  }
  return value.map((item, index) => {
    const entry = text(item, `${name}[${index}]`, '', 4096)
    if (entry === '') throw new TypeError(`visual-review: ${name}[${index}] must not be empty`)
    return entry
  })
}

export function normalizeConfig(raw = {}) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new TypeError('visual-review: config must be an object')
  }
  if (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') {
    throw new TypeError('visual-review: enabled must be a boolean')
  }
  const maxImageBytes = integer(raw.maxImageBytes, 'maxImageBytes', DEFAULTS.maxImageBytes)
  const maxTotalImageBytes = integer(
    raw.maxTotalImageBytes,
    'maxTotalImageBytes',
    DEFAULTS.maxTotalImageBytes,
  )
  if (maxTotalImageBytes < maxImageBytes) {
    throw new TypeError('visual-review: maxTotalImageBytes must be >= maxImageBytes')
  }
  const config = {
    enabled: raw.enabled ?? DEFAULTS.enabled,
    provider: text(raw.provider, 'provider', DEFAULTS.provider),
    model: text(raw.model, 'model', DEFAULTS.model),
    reasoningEffort: text(raw.reasoningEffort, 'reasoningEffort', DEFAULTS.reasoningEffort, 64),
    allowedImageDirs: stringList(raw.allowedImageDirs, 'allowedImageDirs'),
    outputDir: text(raw.outputDir, 'outputDir', DEFAULTS.outputDir, 4096),
    maxImages: integer(raw.maxImages, 'maxImages', DEFAULTS.maxImages),
    maxImageBytes,
    maxTotalImageBytes,
    maxInputChars: integer(raw.maxInputChars, 'maxInputChars', DEFAULTS.maxInputChars),
    maxOutputChars: integer(raw.maxOutputChars, 'maxOutputChars', DEFAULTS.maxOutputChars),
    maxTokens: integer(raw.maxTokens, 'maxTokens', DEFAULTS.maxTokens),
    timeoutMs: integer(raw.timeoutMs, 'timeoutMs', DEFAULTS.timeoutMs),
    maxConcurrentJobs: integer(raw.maxConcurrentJobs, 'maxConcurrentJobs', DEFAULTS.maxConcurrentJobs),
    circuitBreakerThreshold: integer(
      raw.circuitBreakerThreshold,
      'circuitBreakerThreshold',
      DEFAULTS.circuitBreakerThreshold,
    ),
    circuitCooldownMs: integer(raw.circuitCooldownMs, 'circuitCooldownMs', DEFAULTS.circuitCooldownMs),
  }
  return Object.freeze(config)
}

export function resolveOutputDir(config, env = process.env) {
  if (config.outputDir !== '') return path.resolve(config.outputDir)
  const home = env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'visual-review')
}
