# dsh-visual-review

Optional, read-only, fail-open visual UI review plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH).

The local model keeps implementation ownership. This plugin sends bounded screenshot context to any image-capable DSH model in a background job, validates a fixed JSON response, and never blocks local work when review is unavailable.

## Highlights

- Uses DSH `ctx.llm`, not a hard-coded vendor API. Switch providers/models through DSH configuration.
- Reviewer gets **no tools**: no shell, no file writes, no web tools. It only returns advisory JSON.
- Runs through DSH background jobs. `visual_review_submit` returns immediately; read findings later with `visual_review_result` (or native `job_output`).
- Tool descriptions, parameter bounds, and the reviewer system prompt are self-contained so the local model can use the plugin even without loading a skill.
- Explicit input limits: allowlisted real paths, image count/bytes, magic-byte type checks, total text character cap of 8000.
- Explicit output limits: fixed JSON schema, field lengths, issue count, output character cap, and `maxTokens`.
- Fail-open: timeout, missing vision capability, provider error, invalid JSON, busy state, or circuit-open all return `skipped`/`busy`; local work continues.
- Required context: `projectSummary` (README/AGENTS summary) and `userRequestSummary` (current user request summary), plus optional `acceptance` and `styleSummary`, all within 8000 characters total.
- Empty-data guard: at least one valid screenshot and both required summaries; otherwise the call returns `skipped/empty_review_input` without contacting the cloud.
- `product_suggestions` are non-blocking and require `requires_human_approval: true`; the local model must not implement them automatically.
- Loop guard: repeated invalid/empty submissions return `retryable: false` and temporarily enter `loop_guard` instead of retrying forever.
- Disabled by default (`enabled: false`), so installing it does not change the active tool catalog until configured.

> `dsh-experimental-auto-review` reviews tool calls for permission safety. This plugin reviews UI screenshots and content quality.

## Requirements

- Tested with `@deepseek-ai/dsh` `0.3.0-rc.2` with `dsh-jobs`, `dsh-tool-jobs`, `dsh-attachment-local`, and a configured image-capable LLM route.
- Node.js `>= 20`.

## Install

```bash
# Local checkout
dsh plugin --profile web add /absolute/path/to/dsh-visual-review

# From GitHub
dsh plugin --profile web add "github:stryfa-wq/dsh-visual-review"
```

Restart/reload DSH after installation. The package ships a `dsh.bundle.patch`; it starts disabled.

## Enable

Override the `visual-review` row in your profile overlay or `cordis.patch.yml`:

```yaml
- id: visual-review
  name: '@stryfa-wq/dsh-visual-review'
  config:
    enabled: true
    provider: deepseek-official
    model: deepseek-flash
    reasoningEffort: low
    allowedImageDirs:
      - /absolute/path/to/project/reports/screenshots
    outputDir: /absolute/path/to/project/reports/visual-review
    maxImages: 3
    maxImageBytes: 2097152
    maxTotalImageBytes: 4194304
    maxInputChars: 8000
    maxOutputChars: 4096
    maxTokens: 2048
    timeoutMs: 180000
    maxConcurrentJobs: 1
    circuitBreakerThreshold: 3
    circuitCooldownMs: 600000
```

Keep `allowedImageDirs` narrow (for example, `reports/screenshots`). An empty list rejects all images.

## Limits

| Field | Default | Range |
|---|---:|---|
| `maxImages` | `3` | 1–8 |
| `maxImageBytes` | `2 MiB` | 1 KiB–32 MiB |
| `maxTotalImageBytes` | `4 MiB` | >= `maxImageBytes`, up to 64 MiB |
| `maxInputChars` | **8000** | 1024–8000; page + projectSummary + userRequestSummary + acceptance + styleSummary |
| `maxOutputChars` | **4096** | 1024–8192; full JSON response |
| `maxTokens` | `2048` | 256–8192 |
| `timeoutMs` | `180000` | 100–600000 |
| `maxConcurrentJobs` | `1` | 1–4 |
| `circuitBreakerThreshold` | `3` | 1–20 |
| `circuitCooldownMs` | `600000` | 1000–86400000 |

Input limits are written into the tool description and parameter schema. Output character limits are included in the reviewer system prompt and enforced locally. Oversized inputs are rejected as `skipped` before any model request.

Field budget (8000 total): `projectSummary <=2400`, `userRequestSummary <=2400`, `acceptance <=1400`, `styleSummary <=1600`, `page <=200`.

No cloud request is made when `images` is empty or when `projectSummary` / `userRequestSummary` are missing. Each `skipped` response is marked `retryable: false`; repeated invalid submissions trip a temporary `loop_guard`.

## Usage

1. Capture sanitized screenshots into `allowedImageDirs`.
2. Call `visual_review_submit` with `images`, `projectSummary`, `userRequestSummary`, and optional `page`, `acceptance`, `styleSummary`.
3. Continue local work; read the result with `visual_review_result` (or the native `job_output` tool) after the completion notice.
4. Apply `blocking` findings first, re-capture, and review at most 2 more rounds.
5. On `skipped` or `busy`, record the reason and continue local implementation/testing.

Each review job makes exactly one stateless cloud call: fixed system prompt + the bounded context + screenshots. It carries no DSH chat history, no previous review, and no tools. `visual_review_result` only reads the stored result locally and makes no cloud call.

## Work model vs reviewer model

These are separate routes:

- **Main agent work model**: controlled by DSH `agent-default-model` (for example the local
  `strata-abliterated/qwen3.8-...` model). It writes code and runs local tools and needs no cloud API key.
- **visual-review reviewer**: controlled only by this plugin's `provider`/`model`
  (for example `deepseek-official/deepseek-flash`). The plugin calls `ctx.llm.stream` in the background
  with that explicit route; it does **not** switch the main agent or route local coding to the cloud.
- `reviewer_provider` / `reviewer_model` in the submit response identify the reviewer.

Enter the DeepSeek API key in DSH Web under **Settings → Models → DeepSeek official → API key**
(or **Settings → Account & Balance → Add API Key**). Alternatively set `DEEPSEEK_API_KEY` in the
DSH process environment or `$DSH_HOME/.env`; saved credentials take priority. Never put the key in
plugin configuration or commit it to git.

## Model switching

Change only `provider` and `model` to another DSH route that declares image input (via DSH's built-in DeepSeek adapter or `@deepseek-ai/dsh-llm-pi-ai` for OpenAI, Anthropic, or compatible gateways). The plugin's prompt, schema, limits, timeout, circuit breaker, and fail-open behavior stay unchanged.

## Security and privacy

- Real-path checks reject symlink escapes outside `allowedImageDirs`.
- Only PNG, JPEG, WebP, and GIF bytes are accepted.
- Reviewer requests declare no tools and cannot modify the workspace.
- The plugin does not read environment variables or scan the repository.
- Screenshots and caller-supplied summaries are sent to the configured provider. Use sample/redacted data; do not send secrets, real user data, raw GPS traces, or complete heart-rate series.
- Results are written locally under `outputDir`; error text is redacted and length-bounded.

## Development

```bash
npm test
npm run pack:check
```

## License

MIT
