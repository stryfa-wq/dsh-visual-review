# dsh-visual-review

Optional, read-only, fail-open visual UI review plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH).

The local model keeps implementation ownership. This plugin sends bounded screenshot context to any image-capable DSH model in a background job, validates a fixed JSON response, and never blocks local work when review is unavailable.

## Highlights

- Uses DSH `ctx.llm`, not a hard-coded vendor API. Switch providers/models through DSH configuration.
- Reviewer gets **no tools**: no shell, no file writes, no web tools. It only returns advisory JSON.
- Runs through DSH background jobs. `visual_review_submit` returns immediately; read findings later with `visual_review_result` (or native `job_output`).
- Tool descriptions, parameter bounds, and the reviewer system prompt are self-contained so the local model can use the plugin even without loading a skill.
- Explicit input limits: allowlisted real paths, image count/bytes, magic-byte type checks, total text character cap of 8000.
- Explicit output limits: fixed JSON schema, field lengths, issue count, 8192-character JSON cap, and 8192 `maxTokens` by default (both configurable up to 16384). Provider reasoning tokens share the token budget.
- Honest review scope: a verdict covers only the submitted screenshots. Missing acceptance-required pages/states cannot pass, and a batch pass never implies whole-product approval.
- Strict pass bar: no P0/P1/P2 findings, visible satisfaction of every acceptance criterion, and real user-facing function/analysis/value in every primary area; only P3 polish may remain. Intentionally minimal UI can pass; planning-only/placeholder core areas are P1.
- Fail-open: timeout, missing vision capability, provider error, invalid JSON, busy state, or circuit-open all return `skipped`/`busy`; local work continues.
- Required context: `projectSummary` (README/AGENTS summary) and `userRequestSummary` (current user request summary), plus optional `acceptance` and `styleSummary`, all within 8000 characters total.
- Empty-data guard: at least one valid screenshot and both required summaries; otherwise the call returns `skipped/empty_review_input` without contacting the cloud.
- Auditable: each job writes the exact system prompt, bounded input fields, image metadata/SHA-256, reviewer config, and raw output to local `audit/<jobId>.json` (mode `0600`); `history.jsonl` stores only a compact index.
- `visual_review_history` returns recent metadata only (default 10, max 20); it loads neither full context nor raw output into the session.
- Every result includes `next_actions` and `review_round_policy` with concrete local follow-up rules, a maximum of 2 additional review rounds per page, and coverage continuation after a batch pass.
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
    maxOutputChars: 8192
    maxTokens: 8192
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
| `maxOutputChars` | **8192** | 1024–16384; full JSON response |
| `maxTokens` | **8192** | 256–16384; output token budget, including provider reasoning tokens |
| `timeoutMs` | `180000` | 100–600000 |
| `maxConcurrentJobs` | `1` | 1–4 |
| `circuitBreakerThreshold` | `3` | 1–20 |
| `circuitCooldownMs` | `600000` | 1000–86400000 |

Input limits are written into the tool description and parameter schema. Output character and token limits are included in the reviewer system prompt and enforced locally. DeepSeek still reasons at `reasoningEffort: low`, and reasoning tokens count against `max_tokens`; the previous 2048-token cap could therefore expire before the visible JSON completed. The default is now 8192 and may be raised to 16384 if a future model still truncates. Oversized inputs are rejected as `skipped` before any model request.

Field budget (8000 total): `projectSummary <=2400`, `userRequestSummary <=2400`, `acceptance <=1400`, `styleSummary <=1600`, `page <=200`.

No cloud request is made when `images` is empty or when `projectSummary` / `userRequestSummary` are missing. Each `skipped` response is marked `retryable: false`; repeated invalid submissions trip a temporary `loop_guard`.

## Usage

1. Capture sanitized screenshots into `allowedImageDirs`.
2. Call `visual_review_submit` with `images`, `projectSummary`, `userRequestSummary`, and optional `page`, `acceptance`, `styleSummary`.
3. Continue local work; read the result with `visual_review_result` (or the native `job_output` tool) after the completion notice.
4. Follow `next_actions`: fix P0/P1 first, then any core-affecting P2; missing necessary functionality/analysis/value is under-delivery. Run local tests/build, re-capture the same screen, and review at most 2 more rounds per page.
5. On `skipped` or `busy`, record the reason and continue local implementation/testing; never loop retries.

Each review job makes exactly one stateless cloud call: fixed system prompt + the bounded context + screenshots. It carries no DSH chat history, no previous review, and no tools. `visual_review_result` only reads the stored result locally and makes no cloud call.

## Audit, history, and local follow-up

- `outputDir/<jobId>.json` is the public result: review findings, `next_actions`, and metadata only. It excludes full input fields, system prompt, and raw output.
- `outputDir/audit/<jobId>.json` is the complete local audit file (mode `0600`). It stores the exact system prompt, supplied context fields, image paths/sizes/types/SHA-256, caller/reviewer config, and raw output. It stores no API key or image base64.
- `outputDir/history.jsonl` (mode `0600`) is a compact index. `visual_review_history(limit)` accepts `1..20` (default `10`) and returns only job/time/page/status/verdict/summary/provider/model/output path/audit path.
- Audit or history write failures log a warning and never replace the main review result.
- `next_actions` tells the local model what to do after each outcome. `review_round_policy` declares screenshot-only scope, 2 additional rounds per page, local verification and fresh screenshots before each round, continuation to remaining in-scope pages after a batch pass, and user approval for `product_suggestions`.

## Review scope and page coverage

- The cloud reviewer sees only `images` in the current submission. It cannot judge unsubmitted pages and must not turn a batch `pass` into whole-product approval.
- Before submitting, put scope pages/states and each page's necessary function, basic analysis, and real value into `acceptance`. A required page/state missing from screenshots is a coverage gap and cannot pass.
- After a batch `pass`, the local model checks the user's remaining scope. If core pages/states are still unreviewed, capture fresh screenshots and submit the next batch; do not resubmit the same image.
- Final delivery only after all in-scope pages pass or uncovered items are explicitly recorded and accepted by the user.
- Intentionally minimal UI can pass when complete and clear. Missing necessary functionality/analysis/value in scope is under-delivery; optional richness outside scope belongs only in `product_suggestions`.

## Fail-open states

| Status | Meaning | Local action |
|---|---|---|
| `running` | Background job started | Keep working locally without polling; read `visual_review_result` at a checkpoint |
| `ok` + `pass` | No P0/P1/P2; only P3 polish | This batch passed; continue covering remaining in-scope pages before final delivery |
| `ok` + `needs_revision`/`fail` | P0/P1/P2, planning placeholder, or screenshot coverage gap | Fix findings and add missing screenshots; verify locally and re-review the same page, at most 2 more rounds per page |
| `skipped` | Invalid/unsupported input, provider/output error, truncation, timeout, or circuit open | Record reason/job ID and continue local acceptance; do not auto-retry |
| `busy` | A review is already active | Keep working and read `active_job_id` |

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
