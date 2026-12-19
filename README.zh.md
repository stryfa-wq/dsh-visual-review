# dsh-visual-review

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）提供**只读、异步、失败不影响本地推进**的 UI/视觉评审插件。

一句话：本地 Qwen 负责写代码，插件把截图交给任意支持图片的 DSH 模型（如 `deepseek-official/deepseek-flash`）在后台评审，返回固定 JSON 缺陷单；评审超时、无额度或不可用时直接返回 `skipped`，本地继续开发。

## 特性

- 通过 DSH `ctx.llm` 路由调用模型，不写死 DeepSeek；后续可在 profile 中切换 OpenAI、Anthropic、自定义网关或其他支持图片的模型。
- 评审调用**不提供任何工具**（无 bash、无文件写入、无网络工具），只返回 JSON 建议。
- 通过 DSH background jobs 执行，`visual_review_submit` 立即返回 `job_id`；本地模型继续工作，完成后用 `visual_review_result`（或 `job_output`）读取结果。
- 工具 description、参数限制和 reviewer system prompt 都内置完整引导；本地模型即使没有加载 skill 也能按工具说明正确使用。
- 输入硬限制：图片目录白名单（realpath 防符号链接逃逸）、图片数量/单张/总量、PNG/JPEG/WebP/GIF magic bytes、总文本字符上限。
- 输出硬限制：固定 JSON schema、字段长度、问题总数、输出字符上限和 `maxTokens`；不合法就降级为 `skipped`。
- 空数据门禁：必须至少 1 张有效截图，且 `spec` / `designTokens` / `rubric` 至少一项非空；否则直接 `skipped/empty_review_input`，不调用云端。
- 死循环保护：连续无效/空提交触发临时 `loop_guard`，返回 `retryable: false`，不要连续重试。
- Fail-open：超时、网络错误、模型不支持图片、输出不合法、并发已满、连续失败熔断，都不会阻塞本地流程。
- 默认 `enabled: false`，未启用不注册任何工具；启用后才进入工具目录。

> `dsh-experimental-auto-review` 是工具执行前的权限安全审查；本插件是 UI/内容/视觉质量评审，两者不是同一个能力。

## 环境要求

- DSH Web/CLI 已验证版本：`@deepseek-ai/dsh` `0.3.0-rc.2`（要求包含 `dsh-jobs`、`dsh-tool-jobs`、`dsh-attachment-local` 和可用的 LLM provider）。
- 评审使用的模型必须声明支持 `image` 输入；DeepSeek Flash 在 DSH 内置目录中声明为 `text + image`。
- Node.js `>= 20`。

## 安装

本地目录安装（开发/验证）：

```bash
dsh plugin --profile web add /absolute/path/to/dsh-visual-review
```

GitHub 安装：

```bash
dsh plugin --profile web add "github:stryfa-wq/dsh-visual-review"
```

插件包自带 `dsh.bundle.patch`，安装后会在 profile 层插入 `visual-review` 行；默认 `enabled: false`。安装后重启/重载 DSH。

## 启用配置

在你的 profile 叠加层（或 `~/.dsh/profiles/web/cordis.patch.yml`）追加/覆盖：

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
    maxInputChars: 8192
    maxOutputChars: 4096
    maxTokens: 2048
    timeoutMs: 180000
    maxConcurrentJobs: 1
    circuitBreakerThreshold: 3
    circuitCooldownMs: 600000
```

`allowedImageDirs` 为空时不会读取任何图片；按项目指定截图目录，不要配置整个家目录或仓库根目录。

### 配置字段

| 字段 | 默认 | 范围/说明 |
|---|---:|---|
| `enabled` | `false` | `true` 时才注册工具 |
| `provider` / `model` | 空 | 使用 DSH 已注册的 provider/model；模型须支持 image |
| `reasoningEffort` | 空 | 可选，按 provider 支持的强度，如 `low` |
| `allowedImageDirs` | `[]` | 图片目录白名单；为空时拒绝所有图片 |
| `outputDir` | `$DSH_HOME/visual-review` | 评审 JSON 结果落盘目录 |
| `maxImages` | `3` | 1–8 |
| `maxImageBytes` | `2 MiB` | 1 KiB–32 MiB |
| `maxTotalImageBytes` | `4 MiB` | 必须 `>= maxImageBytes`，上限 64 MiB |
| `maxInputChars` | **8192** | 1024–16384；page + spec + designTokens + rubric 总字符 |
| `maxOutputChars` | **4096** | 1024–8192；模型返回的完整 JSON 字符上限 |
| `maxTokens` | `2048` | 256–8192；模型输出 token 上限 |
| `timeoutMs` | `180000` | 100–600000；后台评审硬超时 |
| `maxConcurrentJobs` | `1` | 1–4；支持并发提交时返回 `busy` |
| `circuitBreakerThreshold` | `3` | 1–20；连续失败后打开熔断 |
| `circuitCooldownMs` | `600000` | 1000–86400000；熔断冷却时间 |

输入字符限制同时写入工具的 `description`/字段 schema；输出字符限制写入 reviewer system prompt，并强制校验实际返回的 JSON。超限直接 `skipped`，不会发超长请求。

发送云端前还要求：`images` 至少一张有效截图，且 `spec`、`designTokens`、`rubric` 至少一项非空内容；缺任一项都不会调用云端。

## 使用

1. 用 Playwright / Flutter golden 生成脱敏截图，保存到 `allowedImageDirs` 内。
2. 本地模型调用 `visual_review_submit`：

```json
{
  "images": ["reports/screenshots/ingest-1440.png"],
  "page": "ingest",
  "spec": "用户导入 TCX/GPX/FIT，查看摘要后开始分析",
  "designTokens": "telemetry-dark; accent #3DDC97; 8pt grid",
  "rubric": "禁止裸露 session_id/import_id；检查空态和错误态"
}
```

3. 工具立即返回：

```json
{
  "status": "running",
  "job_id": "visual-review-xxxxxxxxxxxxxxxx",
  "page": "ingest",
  "images": 1,
  "message": "评审已在后台启动；继续本地工作，完成后用 visual_review_result(job_id) 或 job_output 读取 JSON 结果"
}
```

4. 继续本地工作；收到完成通知或到检查点时，用 `visual_review_result` 读取该 `job_id`（也可使用 DSH 原生 `job_output`）。
5. 结果形如：

```json
{
  "jobId": "visual-review-xxxxxxxxxxxxxxxx",
  "status": "ok",
  "verdict": "needs_revision",
  "summary": "首屏入口有结果预览，但缺少明确的导入动作。",
  "blocking": [
    {
      "severity": "P1",
      "screen": "ingest",
      "area": "primary action",
      "evidence": "页面显示了会话 ID，却没有文件选择或开始分析按钮。",
      "fix": "替换为文件选择、格式摘要和开始分析按钮。",
      "acceptance": "用户不填内部 ID 即可完成导入。"
    }
  ],
  "visual_issues": [],
  "content_gaps": [],
  "next_checks": ["验证空态和错误态"],
  "privacy_flags": [],
  "outputPath": "/absolute/path/reports/visual-review/visual-review-xxxxxxxxxxxxxxxx.json"
}
```

## Fail-open 状态

| 状态 | 含义 | 本地动作 |
|---|---|---|
| `running` | 已启动后台任务 | 继续本地工作，稍后用 `visual_review_result` 读取 |
| `ok` | 评审成功，JSON 已校验 | 先修 `blocking`，最多再评审 2 轮 |
| `skipped` | 未配置/空数据/输入超限/无图片能力/超时/网络或输出错误/熔断/`loop_guard` | 记录原因，继续本地实现，不立即重试 |
| `busy` | 已有评审任务在运行 | 继续本地工作，稍后读已有 `job_id` |

## 本地工作模型 vs 云端评审模型

两层模型完全分开：

- **主 Agent 工作模型**：由 DSH `agent-default-model` 决定，例如本地 Qwen
  `strata-abliterated/qwen3.8-flash-next-sc117-iq3_s-abliterated`，负责写代码、跑工具和本地任务，不需要云端 API Key。
- **visual-review 评审模型**：只由插件的 `provider`/`model` 决定，例如
  `deepseek-official/deepseek-flash`。插件在后台通过 `ctx.llm.stream` 显式使用这个路由，
  **不会切换主 Agent，也不会把本地编码请求发到云端**。
- 提交结果里的 `reviewer_provider` / `reviewer_model` 表示实际 reviewer；
  结果 JSON 里的 `provider` / `model` 也只描述该次评审。

### API Key

不要把 API Key 写进插件配置或提交到仓库：

- 在 DSH Web 中文界面：**设置 → 模型 → DeepSeek 官方 → API 密钥**，粘贴 DeepSeek API Key 并保存；
- 或 **设置 → 账号与余额 → 添加 API Key**；
- 也可在启动 DSH 的环境中设置 `DEEPSEEK_API_KEY`，或写入 `$DSH_HOME/.env` / 启动目录 `.env`
  （DSH 的凭据解析顺序：已保存凭据优先，然后启动环境、`$cwd/.env`、`$DSH_HOME/.env`）。

DeepSeek 官方 provider 使用的是 API Key 凭据；仅登录账号不会自动替代 `deepseek-official` 路由的 API Key。
保存后新请求即可使用；如界面没刷新，重启 DSH。

## 模型切换

模型由 DSH provider 配置决定，本插件只读取 `provider`/`model`。例如：

```yaml
# DeepSeek 官方（内置）
provider: deepseek-official
model: deepseek-flash

# 通过 @deepseek-ai/dsh-llm-pi-ai 配置的其他路由
provider: openai
model: <vision-capable-model>
# provider: anthropic / model: <vision-capable-model>
```

切换前确认：

1. DSH provider 已配置且模型目录声明 `inputModalities` 包含 `image`；
2. `contextWindow` / `maxTokens` 与图片预算可接受；
3. 新 provider 支持 JSON 输出（插件仍会在本地强制 schema 校验）。

## 安全与隐私

- 只读取 `allowedImageDirs` 内真实路径；符号链接逃逸、重复图片、超大图片、非图片格式全部拒绝。
- 调度给 reviewer 的请求不包含工具声明，reviewer 无法写文件或执行命令；结果只作为建议。
- 插件不会扫描仓库或读取环境变量；但 `spec`/`designTokens`/`rubric` 由调用方提供，务必放入脱敏后的样例数据。
- 图片和文本会发送到配置的模型 provider；不要提交真实用户隐私、密钥、原始 GPS 轨迹或完整心率序列。
- 结果文件保存在本地 `outputDir`，错误消息会脱敏后返回，长度受限。

## 开发与测试

```bash
npm test               # 10 个关键用例：输入/输出边界、路径逃逸、异步 job、超时/熔断
npm run pack:check     # npm pack --dry-run
```

该插件只做视觉评审，不保证模型判断一定正确；本地测试、构建、无障碍和人工确认仍然是最终门禁。

## License

MIT
