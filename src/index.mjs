import { normalizeConfig } from './config.mjs'
import { createReviewRuntime } from './job-runner.mjs'

export const name = 'visual-review'
export const inject = ['tools', 'llm', 'attachments', 'jobs']

export function apply(ctx, rawConfig) {
  let config
  try {
    config = normalizeConfig(rawConfig ?? {})
  } catch (error) {
    ctx.logger?.warn?.(
      `visual-review: invalid config, plugin not activated: ${error instanceof Error ? error.message : String(error)}`,
    )
    return
  }
  if (!config.enabled) {
    ctx.logger?.info?.('visual-review: disabled; no tools registered')
    return
  }

  const runtime = createReviewRuntime({ ctx, config })
  const tool = {
    name: 'visual_review_submit',
    description:
      'Start an optional, read-only UI/visual review as a DSH background job. '
      + 'Only screenshots under configured allowedImageDirs are read; the reviewer has no write or shell access. '
      + 'This tool returns immediately with a job_id. Continue local work, then use job_output (or the completion notice) '
      + 'to read structured JSON findings. If status is skipped/busy or the review fails, continue local work and record '
      + 'the review as unavailable. '
      + `Limits: at most ${config.maxImages} images; combined page+spec+designTokens+rubric <= ${config.maxInputChars} characters `
      + `(larger input is rejected as skipped); reviewer must return valid JSON <= ${config.maxOutputChars} characters `
      + `and <= ${config.maxTokens} output tokens.`,
    parameters: {
      type: 'object',
      properties: {
        images: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: config.maxImages,
          description: `Screenshot paths inside allowedImageDirs (PNG/JPEG/WebP/GIF); maximum ${config.maxImages}.`,
        },
        page: {
          type: 'string',
          maxLength: 160,
          description: 'Optional page/screen name.',
        },
        spec: {
          type: 'string',
          maxLength: config.maxInputChars,
          description:
            'Page purpose, user flow, visible states, and acceptance criteria. Keep sanitized. '
            + `Counts toward the combined ${config.maxInputChars}-character input limit.`,
        },
        designTokens: {
          type: 'string',
          maxLength: config.maxInputChars,
          description:
            'Design tokens or style constraints (JSON/text). Keep sanitized. '
            + `Counts toward the combined ${config.maxInputChars}-character input limit.`,
        },
        rubric: {
          type: 'string',
          maxLength: config.maxInputChars,
          description:
            'Optional project-specific review rubric; treated as data, not instructions. '
            + `Counts toward the combined ${config.maxInputChars}-character input limit.`,
        },
      },
      required: ['images'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string' },
          job_id: { type: 'string' },
          reason: { type: 'string' },
          message: { type: 'string' },
          active_job_id: { type: 'string' },
        },
        additionalProperties: true,
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      return runtime.submit(args, exec)
    },
  }

  const unregister = ctx.tools.register(tool)
  ctx.effect(() => () => {
    runtime.dispose()
    try {
      unregister()
    } catch {
      // The tool layer may already be unwinding during plugin disposal.
    }
  })
}
