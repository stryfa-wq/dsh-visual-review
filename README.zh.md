# dsh-visual-review

为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）提供**只读、异步、失败不影响本地推进**的 UI/视觉评审插件。

一句话：本地 Qwen 负责写代码，插件把截图交给任意支持图片的 DSH 模型（如 `deepseek-official/deepseek-flash`）在后台评审，返回固定 JSON 缺陷单；评审超时、无额度或不可用时直接返回 `skipped`，本地继续开发。

## 特性

- 通过 DSH `ctx.llm` 路由调用模型，不写死 DeepSeek；后续可在 profile 中切换 OpenAI、Anthropic、自定义网关或其他支持图片的模型。
- 评审调用**不提供任何工具**（无 bash、无文件写入、无网络工具），只返回 JSON 建议。
- 通过 DSH background jobs 执行，`visual_review_submit` 立即返回 `job_id`；本地模型继续工作，完成后用 `visual_review_result`（或 `job_output`）读取结果。
- 工具 description、参数限制和 reviewer system prompt 都内置完整引导；本地模型即使没有加载 skill 也能按工具说明正确使用。
- 输入硬限制：图片目录白名单（realpath 防符号链接逃逸）、图片数量/单张/总量、PNG/JPEG/WebP/GIF magic bytes、正文总字符上限 8000。
- 输出硬限制：固定 JSON schema、字段长度、问题总数、输出字符上限和 `maxTokens`；不合法就降级为 `skipped`。默认 8192 字符 / 8192 token，可配至 16384；DeepSeek 的推理 token 与可见 JSON 共享该 token 预算。
- 评审范围诚实：verdict 只覆盖本次提交的截图；验收清单要求的页面/状态没截图时不得 `pass`，且不能把单批通过说成全站通过。
- 通过门槛：`pass` 要求没有 P0/P1/P2、验收项在截图中可见满足、核心区域有真实功能/分析/价值，只允许 P3 打磨。合理简洁可以过；“规划中/待接入/占位/TODO”占据核心区域按 P1 拦截。
- 需求上下文：必填 `projectSummary`（README/AGENTS 的项目总结）和 `userRequestSummary`（用户本次需求总结）；可选 `acceptance` / `styleSummary`。总正文 ≤8000 字符。
- 空数据门禁：必须至少 1 张有效截图 + 两项必填总结；否则直接 `skipped/empty_review_input`，不调用云端。
- 可审计：每次评审把完整 system prompt、本次精简上下文、图片元数据/SHA-256、reviewer 配置和 raw output 写入本地 `audit/<jobId>.json`（权限 0600）；`history.jsonl` 只存紧凑索引。
- `visual_review_history` 只读最近评审元数据（最多 20 条），不加载完整上下文，也不把 raw output 注入会话。
- 每次结果附带 `next_actions` 和 `review_round_policy`，明确评审后本地模型先修什么、怎样验证、何时不能再重试；每页最多再评 2 轮。
- 云端评审输出 `product_suggestions`（非阻塞、`requires_human_approval=true`），本地模型不能自动实现。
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
    maxInputChars: 8000
    maxOutputChars: 8192
    maxTokens: 8192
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
| `maxInputChars` | **8000** | 1024–8000；page + projectSummary + userRequestSummary + acceptance + styleSummary 总字符 |
| `maxOutputChars` | **8192** | 1024–16384；模型返回的完整 JSON 字符上限 |
| `maxTokens` | **8192** | 256–16384；模型输出 token 上限，包含 provider 的推理 token |
| `timeoutMs` | `180000` | 100–600000；后台评审硬超时 |
| `maxConcurrentJobs` | `1` | 1–4；支持并发提交时返回 `busy` |
| `circuitBreakerThreshold` | `3` | 1–20；连续失败后打开熔断 |
| `circuitCooldownMs` | `600000` | 1000–86400000；熔断冷却时间 |

输入字符限制同时写入工具的 `description`/字段 schema；输出字符和 token 限制写入 reviewer system prompt，并强制校验实际返回的 JSON。DeepSeek 即使设置为 `reasoningEffort: low` 仍会思考，且推理 token 计入 `max_tokens`；因此旧值 2048 容易在可见 JSON 生成前耗尽。默认改为 8192，若以后模型仍截断可在配置中加倍到 16384。超限直接 `skipped`，不会发超长请求。

字段预算（合计正好 8000）：

| 字段 | 必填 | 上限 |
|---|---|---:|
| `projectSummary` | 是 | 2400 |
| `userRequestSummary` | 是 | 2400 |
| `acceptance` | 否 | 1400 |
| `styleSummary` | 否 | 1600 |
| `page` | 否 | 200 |

发送云端前还要求：`images` 至少一张有效截图，`projectSummary` 和 `userRequestSummary` 都非空；缺任一项都不会调用云端。

## 使用

1. 用 Playwright / Flutter golden 生成脱敏截图，保存到 `allowedImageDirs` 内。
2. 本地模型调用 `visual_review_submit`：

```json
{
  "images": ["reports/screenshots/ingest-1440.png"],
  "page": "ingest",
  "projectSummary": "RideWellYa 是面向个人骑友的本地骑行生物力学分析与 fitting 工具；核心流程是导入骑行/视频数据、查看分析、获得 fitting 建议并生成报告。",
  "userRequestSummary": "用户要求把数据接入页改成文件选择/拖入 TCX/GPX/FIT，显示解析摘要后一键开始分析；禁止要求用户手填 session_id 或 file_path。",
  "acceptance": "用户无需填写内部 ID 即可导入；空态、解析中、错误态、成功态都有明确说明；摘要展示距离、时长、心率/功率覆盖情况。",
  "styleSummary": "telemetry-dark；主强调色 #3DDC97；8pt grid；等宽数字；克制阴影。"
}
```

3. 工具立即返回：

```json
{
  "status": "running",
  "job_id": "visual-review-xxxxxxxxxxxxxxxx",
  "page": "ingest",
  "images": 1,
  "reviewer_provider": "deepseek-official",
  "reviewer_model": "deepseek-flash",
  "message": "云端评审模型 deepseek-official/deepseek-flash 已在后台启动（不是主工作模型）；继续本地工作，完成后用 visual_review_result(job_id) 或 job_output 读取 JSON 结果",
  "next_actions": [
    "继续本地实现、测试或构建，不要等待或轮询云端。",
    "收到完成通知或到检查点时调用 visual_review_result(job_id) 读取结果。"
  ],
  "review_round_policy": {
    "max_additional_rounds": 2,
    "max_additional_rounds_per_page": 2,
    "scope": "submitted_screenshots_only",
    "after_pass": "review_remaining_in_scope_pages_with_fresh_screenshots",
    "requires_local_verification_before_next_round": true,
    "fresh_screenshots": true,
    "product_suggestions_require_user_approval": true
  }
}
```

4. 继续本地工作；收到完成通知或到检查点时，用 `visual_review_result` 读取该 `job_id`（也可使用 DSH 原生 `job_output`）。
   `visual_review_result` 只读本地保存的结果，不会再次请求云端。

每次 `visual_review_submit` 只触发**一次无状态云端调用**：固定 system prompt + 本次 8000 字符上下文 + 截图。
它不带 DSH 聊天历史、不带上一轮评审、也没有工具循环；不同次提交之间互不记忆。要延续上一轮，必须在新的 `userRequestSummary`/`acceptance` 中显式写入上一轮结论与修改点。

5. 结果形如：

```json
{
  "jobId": "visual-review-xxxxxxxxxxxxxxxx",
  "status": "ok",
  "review": {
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
    "product_suggestions": [
      {
        "idea": "在导入页增加最近三次骑行快捷入口",
        "why": "减少重复选择文件的步骤",
        "evidence": "当前页面只有文件选择，没有最近记录",
        "requires_human_approval": true
      }
    ],
    "next_checks": ["验证空态和错误态"],
    "privacy_flags": []
  },
  "provider": "deepseek-official",
  "model": "deepseek-flash",
  "outputPath": "/absolute/path/reports/visual-review/visual-review-xxxxxxxxxxxxxxxx.json",
  "next_actions": [
    "先修 blocking 中的 P0/P1，再修影响核心任务、内容真实性或验收的 P2；缺少必要功能/基础分析/真实价值属于欠交付，不能当作可选打磨。",
    "修改后运行相关测试、构建并重新截取同页；验收要求的缺失页面/状态也要在新截图中补齐。",
    "本地验证通过后可再提交评审，每个页面最多再评 2 轮；仍不通过就把剩余问题和证据交给用户决定。",
    "product_suggestions 只列给用户确认，未获确认前不得自动实现。"
  ],
  "review_round_policy": {
    "max_additional_rounds": 2,
    "max_additional_rounds_per_page": 2,
    "scope": "submitted_screenshots_only",
    "after_pass": "review_remaining_in_scope_pages_with_fresh_screenshots",
    "requires_local_verification_before_next_round": true,
    "fresh_screenshots": true,
    "product_suggestions_require_user_approval": true
  }
}
```

## 评审范围与页面覆盖

- 云端 reviewer 只看本次 `images`。它不能判断没有提供的页面，也不应把一批截图的 `pass` 说成全站通过。
- 提交前在 `acceptance` 写明范围页面/关键状态与每页必要功能、基础分析、真实价值。清单要求了但截图没有，reviewer 应返回 `needs_revision` 并标记覆盖缺口。
- 某批 `pass` 后，本地模型先核对用户范围：还有未评审的核心页面或关键状态，就生成新截图并按批继续提交；不要重复提交原图。
- 只有范围内页面都通过，或未覆盖项已明确记录并获用户确认，才做最终本地验收与交付。
- 页面可以合理简洁，不能因为组件少就强行要求增加功能；范围内缺少必要功能/分析或只剩规划占位是欠交付，范围外丰富化只放 `product_suggestions`。

## 审计与历史

- `outputDir/<jobId>.json`：公共结果，只含评审摘要、`next_actions` 和元数据，不含完整用户输入、system prompt 或 raw output。
- `outputDir/audit/<jobId>.json`：完整审计，权限 `0600`；保存精确 system prompt、本次 `projectSummary` / `userRequestSummary` / `acceptance` / `styleSummary` / `page`、图片路径/字节数/类型/SHA-256、caller 与 reviewer 配置、raw output。不保存 API key，也不保存图片 base64。
- `outputDir/history.jsonl`：紧凑索引，权限 `0600`。
- `visual_review_history(limit)`：参数范围 `1..20`，默认 `10`；只返回 `jobId`、时间、page、status、verdict、summary、provider/model、结果路径和 `auditPath`。完整审计只由人工打开对应文件查看，不自动注入会话。
- 审计或历史文件写入失败只记录 warning，不改变主评审结果，也不阻塞本地流程。

## Fail-open 状态

| 状态 | 含义 | 本地动作 |
|---|---|---|
| `running` | 已启动后台任务 | 继续本地工作，不轮询；到检查点再读 `visual_review_result` |
| `ok` + `pass` | 没有 P0/P1/P2，仅 P3 打磨 | 本批截图通过；继续覆盖范围内其余核心页面，全部覆盖后再交付 |
| `ok` + `needs_revision`/`fail` | 有 P0/P1/P2、规划占位或截图覆盖缺口 | 先修问题并补新截图；本地测试后重评同页，每页最多再评 2 轮 |
| `skipped` | 输入/能力/网络/输出失败、截断、超时或熔断 | 记录原因和 jobId，继续本地验收；不自动连续重试 |
| `busy` | 已有评审任务 | 继续本地工作，用 `active_job_id` 读取已有任务 |

`next_actions` 是给本地工作模型的明确后续动作；`review_round_policy` 固定说明评审只覆盖提交截图、每页最多再评 2 轮、每轮先本地验证并重拍、`pass` 后继续覆盖范围内剩余页面，`product_suggestions` 始终需要用户批准。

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
- 插件不会扫描仓库或读取环境变量；但 `projectSummary` / `userRequestSummary` / `acceptance` / `styleSummary` 由调用方提供，务必放入脱敏后的样例数据。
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
