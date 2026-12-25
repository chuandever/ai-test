# Brain 调用方式与最小适配器说明

本文记录 `aitest` 调用纯净大脑 agent `aitest-brain`（agent id `d26cdc67-4caf-403b-a3fc-8b1f45957212`）的调研结论、最小 `BrainRequest` 契约、适配器实现与本地冒烟方法。本阶段只做接入冒烟，不包含业务编排，也不改变 v0.6.0 执行内核行为。

## 1. 调用方式调研

### 1.1 方式 A：Multica 平台触发（异步，本次未用于冒烟）

`aitest-brain` 是工作区内的私有 agent（`permission_mode: private`，`invocation_targets: []`，绑定本地 runtime，模型 `deepseek-v4.1-flash-1214`）。平台侧实际可用的触发入口是：

- 新建 issue 并指派给该 agent：`multica issue create ... --assignee-id d26cdc67-4caf-403b-a3fc-8b1f45957212`；
- 在 issue 评论中显式提及：`[@aitest-brain](mention://agent/d26cdc67-4caf-403b-a3fc-8b1f45957212)`；
- 通过 Multica 界面的 Chat 与该 agent 对话。

限制与判断：

- **没有同步调用 API**：CLI 的 `multica agent` 子命令只有 `get/list/tasks/update/...`，没有 `invoke/run`；平台侧也没有把一次请求映射为一次结构化响应的同步接口。每次触发都是一次 agent run（issue 指派、评论或对话），结果以评论/对话文本返回。
- **权限门禁**：私有 agent 只有 owner 或被加入允许列表的成员可以触发；其他调用方（包括 agent 身份）会被 `invocation_not_allowed` 拦截。因此不能假定工具进程可以随时触发它。
- **输出不适合直接当 Brain 接口**：run 的产出是自然语言评论，不保证只含 JSON，也不受调用方 `schema` 约束；调用方必须额外抽取与校验。单次 run 耗时、并发与配额也由平台调度决定。
- **依赖运行环境**：要求该 agent 的 runtime 在线（本地 daemon）且未被归档。
- 调研时 `multica agent tasks d26cdc67-4caf-403b-a3fc-8b1f45957212 --output json` 返回 0 条运行记录，说明该 agent 尚未被平台侧触发过；本次没有为了测试而创建 issue 或触发 run，避免在共享工作区留下无关任务。若后续需要平台侧审计或复用 agent 配置管理，可另行实现异步触发适配器（见第 5 节 TODO）。

### 1.2 方式 B：导出模型与提示词配置 + Anthropic 兼容端点（本次采用）

`multica agent get <agent-id> --output json` 可以读取 agent 的 `model` 与 `instructions`。脚本 `scripts/export-brain-profile.mjs` 从中提取最小配置并写入 `examples/brain/agent-profile.json`（只含 `agent_id`、`name`、`model`、`instructions`，不含 owner、runtime、环境变量等元数据）。

适配器（`src/core/brain.ts` 的 `HttpBrainClient`）使用该配置直接调用运行环境提供的 Anthropic 兼容消息端点：

```text
POST <endpoint>/v1/messages
Headers: content-type: application/json
         x-api-key: <由环境变量或只读密钥文件注入，不落库>
         anthropic-version: 2023-06-01
Body:    model      = agent 档案的 model
         max_tokens = 16384（默认，可配置）
         system     = agent 档案的 instructions（原文）
         messages   = [ { role: "user", content: JSON.stringify({ task, schema, context }) } ]
```

特点与限制：

- **同步且可重复**：一次调用对应一次 HTTP 请求，返回经过 JSON 解析与 schema 校验的结构化对象，适合作为 `aitest` CLI 的 Brain 接口。
- **无状态**：每次调用都新建 `messages` 数组，只包含本次 `{ task, schema, context }`；不保存上一轮请求或模型输出，上下文不会跨调用串入。
- **仍需遵守纯净约束**：只有 `instructions` 进入 `system`；每次只注入当次 `schema` 与 `context`。不得把项目/团队知识写入 `instructions` 或适配器常量。
- **不等同于平台运行记录**：直连端点不经过 Multica 的权限校验、run 调度与评论审计；agent 指令更新后需要重新导出档案（`npm run brain:profile -- --agent-id ...`），否则会继续使用旧提示词。
- **依赖模型端点与凭据**：端点由 `ANTHROPIC_BASE_URL` 或 `--endpoint` 提供；凭据通过 `AITEST_BRAIN_API_KEY` 或只读密钥文件（`AITEST_BRAIN_API_KEY_FILE` / `--api-key-file`）注入。凭据只出现在请求头，不进入日志、错误信息、证据文件或响应对象。
- **错误不回退 Mock**：超时、网络失败、HTTP 失败、截断、非法 JSON、schema 不通过都会抛出带原因码的错误；不会自动改用模拟结果或默认值。
- **模型不承诺确定性**：相同输入可能得到不同推理过程与措辞；适配器只保证结构校验与错误可观测。带思考过程的模型会消耗较多输出 token，因此默认 `max_tokens` 为 16384；触达上限时明确报 `TRUNCATED`，不使用残缺输出。

## 2. 最小契约

### 2.1 BrainRequest

```ts
type BrainTask = 'understand' | 'plan' | 'design' | 'triage';

interface BrainRequest<TContext = unknown> {
  task: BrainTask;                  // 必填，四类之一
  schema: Record<string, unknown>;  // 必填，非空 JSON Schema 对象
  context: TContext;                // 必填，本次任务的全部输入材料（可为空对象/空数组）
}
```

发送到模型时三者合并为一条用户消息：`{ "task": ..., "schema": ..., "context": ... }`。系统提示词只有 agent 档案的 `instructions`。

### 2.2 BrainResponse

```ts
interface BrainResponse<T = unknown> {
  task: BrainTask;
  output: T;                    // 已通过 schema 校验并解析的 JSON
  rawText: string;              // 模型返回的文本（已去最外层 Markdown 代码围栏）
  model: string;                // 响应中的模型名，缺失时回退到配置的 model
  attempts: number;             // 实际尝试次数（含重试）
  durationMs: number;           // 整个调用耗时
  usage?: { input_tokens: number; output_tokens: number };
}
```

### 2.3 错误语义与重试

所有失败都抛出项目既有的 `AitestError`，`details` 固定带 `{ category: "brain", brain_code, retryable, attempts, status?, schema_errors? }`：

| brain_code | 触发条件 | 是否重试 |
| --- | --- | --- |
| `INVALID_REQUEST` | 请求不是对象、task 不在四类中、schema 为空或非对象、缺少 context | 否（USAGE） |
| `CONFIG` | endpoint 非法、凭据/模型/提示词为空、超时或重试参数非法、agent 档案不可读 | 否 |
| `TIMEOUT` | 单次调用超过 `timeoutMs`（即使底层 fetch 忽略 AbortSignal 也会按时失败） | 是 |
| `NETWORK` | fetch 抛错或读取响应体失败 | 是 |
| `HTTP` | 非 2xx；或 2xx 但响应包非 JSON、缺少 `content` 数组 | 仅 408/409/429/5xx；其他 4xx 立即失败 |
| `EMPTY_RESPONSE` | 响应里没有非空文本块（例如只有思考块） | 是 |
| `TRUNCATED` | 响应 `stop_reason=max_tokens`，输出未完成 | 否（提示增大 `maxTokens`） |
| `INVALID_JSON` | 文本无法解析为 JSON（含单行围栏等非预期格式） | 是 |
| `SCHEMA_INVALID` | 输出不满足传入的 `schema`，`details.schema_errors` 列出路径与原因 | 是 |

默认值：`timeoutMs=60000`、`maxRetries=2`、`retryDelayMs=500`（指数退避 `500ms × 2^n`）、`maxTokens=16384`、`anthropicVersion=2023-06-01`。每次尝试使用新的超时定时器；错误文案会对 apiKey 做脱敏。

### 2.4 JSON Schema 支持范围

`src/core/brainSchema.ts` 是零依赖的最小校验器，支持：

- 布尔 schema；`type`（单类型或数组，含 `integer`、`null`）；
- `const`、`enum`（深比较）；
- 对象：`required`、`properties`、`additionalProperties`（布尔或子 schema）；
- 数组：`items`（单个 schema 或元组数组）、`minItems`、`maxItems`；
- 字符串：`minLength`、`maxLength`、`pattern`；
- 数字：`minimum`、`maximum`、`exclusiveMinimum`、`exclusiveMaximum`；
- 组合：`allOf`、`anyOf`、`oneOf`、`not`。

不支持的 JSON Schema 关键字（如 `$ref`、`format`、`patternProperties`、`unevaluatedProperties`）会被忽略；如果 P0-1 冻结的契约 schema 使用了这些关键字，需要补充实现与单测，或改用经审批的校验器。错误路径形如 `$.pages[0].name`，非标识符键写作 `$["bad-key"]`。

## 3. 代码结构

| 文件 | 职责 |
| --- | --- |
| `src/core/brain.ts` | `BrainRequest/BrainResponse` 类型、请求校验、agent 档案解析、`HttpBrainClient`（超时、重试、schema 校验、错误处理、脱敏） |
| `src/core/brainSchema.ts` | 最小 JSON Schema 校验器 |
| `tests/unit/brain.test.ts` / `brainSchema.test.ts` | 适配器、重试/错误/脱敏/无状态与校验器单测 |
| `scripts/export-brain-profile.mjs` | 通过 Multica CLI 导出 agent 模型与提示词配置 |
| `scripts/brain-smoke.mjs` | 用假数据调用 `understand` 与 `design`，落盘请求/响应/校验结果与指令扫描 |
| `examples/brain/` | 导出的 agent 档案、最小 schema 与上下文假数据 |
| `logs/brain-smoke/evidence.json` | 本次真实冒烟证据（已确认不含凭据） |

本阶段不接入 CLI 命令，不改动已有执行内核、项目档案或审计链路；后续由 P1 编排层按 P0-1 契约调用 `HttpBrainClient`。

## 4. 本地冒烟

前置：已安装依赖并构建（`npm ci && npm run build`），运行环境提供 Anthropic 兼容端点（`ANTHROPIC_BASE_URL` 或 `--endpoint`）与只读凭据。

```bash
# 1) 重新导出 agent 档案（agent 指令变化后需要执行）
npm run brain:profile -- --agent-id d26cdc67-4caf-403b-a3fc-8b1f45957212

# 2) 冒烟：understand 与 design
AITEST_BRAIN_API_KEY_FILE=<只读密钥文件路径> \
AITEST_BRAIN_FORBIDDEN_MARKERS='<工作区产品/团队词，逗号分隔>' \
node scripts/brain-smoke.mjs --out logs/brain-smoke/evidence.json
```

也可以使用 `AITEST_BRAIN_API_KEY` 直接提供凭据，或传 `--endpoint`、`--timeout-ms`、`--max-retries`、`--max-tokens`。冒烟脚本默认任务为 `understand` 与 `design`，也可用 `--task` 单独运行。

**本次实际结果（2026-12-25，v0.6.0 源码基线 + 本改动）**

- 导出的 agent 档案：`aitest-brain`，`model=deepseek-v4.1-flash-1214`，`instructions` 1084 字符（含末尾换行），sha256 前缀 `983fde215a2051d0`；正文与 `docs/brain/aitest-brain.md` 的指令段落逐字符一致（忽略末尾换行）。
- 指令扫描：内置规则（issue 编号、内网 IP、凭据形态、邮箱、URL）+ 14 个工作区产品/团队/通用性标记，命中 0 类；指令只含通用规则与输出协议，不含项目/团队/环境信息。
- `understand`：通过；attempts=1；耗时 36313ms；usage input 30 / output 7245；输出顶层字段 `roles/pages/flows/fields/rules/risks/conflicts/unknowns`，schema 校验 0 错误。
- `design`：通过；attempts=1；耗时 33353ms；usage input 22 / output 5177；输出 `test_cases`，schema 校验 0 错误。
- 每次请求的 `messages` 只有一条用户消息，内容仅含当次 `task/schema/context`；第二次调用不携带第一次的上下文（单测与证据同时覆盖）。
- 证据文件 `logs/brain-smoke/evidence.json`：包含请求（task/schema/context）、响应原始文本、模型名、usage、尝试次数、耗时、校验结果与指令扫描；不记录端点主机与凭据，已检查不含 apiKey。
- 过程发现：初次使用 `max_tokens=4096` 时，模型思考块耗尽预算，`understand` 输出被截断、`design` 只剩思考块无文本；适配器分别报 `INVALID_JSON` / `EMPTY_RESPONSE` 并按策略重试后失败。据此增加 `TRUNCATED`（检测 `stop_reason=max_tokens`）并把默认 `maxTokens` 提升到 16384，再跑通过。该路径已有单测保护。

## 5. 后续 TODO（P1 / 契约冻结时处理）

1. **契约对齐**：P0-1 技术设计冻结 `BrainRequest/BrainResponse` 后，核对字段名、错误结构、task 枚举与输出 schema；当前最小契约只覆盖冒烟所需字段。
2. **接入编排层**：由编排器从 InputBundle / SystemModel / TestPlan 组装 `context`，调用 `HttpBrainClient`，把 `rawText`、`usage`、`attempts`、`durationMs` 写入运行元数据/审计；失败时按 `brain_code` 决定重试或 `blocked`，不得回退 Mock。
3. **档案与指令同步**：agent `instructions` 变更后重新导出 `examples/brain/agent-profile.json` 并跑指令扫描；核心代码不得硬编码项目知识。
4. **凭据与配置注入**：生产路径明确 endpoint 与凭据来源（环境变量或只读密钥文件），禁止写入仓库、命令输出、证据或报告；如需密钥管理器引用，沿项目既有 `env:/file:` 引用风格实现。
5. **平台触发适配（按需）**：若需要 Multica 侧审计或统一配置管理，再增加异步触发适配器（issue 指派/评论提及，处理 owner 权限、run 等待、从评论文本抽取 JSON）；不能假定私有 agent 对所有调用方可见或可触发。
6. **Schema 扩展**：若冻结 schema 使用 `$ref`、`format` 等未支持关键字，在 `brainSchema.ts` 补齐并补单测，或经审批引入校验依赖。
7. **冒烟升级**：用真实任务上下文替换 `examples/brain/fixtures/` 中的假数据；保留 `understand` 与 `design` 的最小回归冒烟。
