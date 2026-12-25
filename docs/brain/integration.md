# Brain 调用方式与最小适配器说明

本文记录 `aitest` 调用纯净大脑 agent `aitest-brain`（agent id `d26cdc67-4caf-403b-a3fc-8b1f45957212`）的调研结论、P0-4 冒烟方案与证据。P0-4 的传输层原型已按集成对齐要求从 `src/` 移除：生产 Brain 层以同仓库 `src/brain/` 与 `src/contracts/`（contract-v1）为唯一实现；本文保留调研结论、历史最小负载说明与冒烟证据，供 S4 真实端点联调参考。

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
- 调研时 `multica agent tasks d26cdc67-4caf-403b-a3fc-8b1f45957212 --output json` 返回 0 条运行记录，说明该 agent 尚未被平台侧触发过；本次没有为了测试而创建 issue 或触发 run，避免在共享工作区留下无关任务。若后续需要平台侧审计或复用 agent 配置管理，可另行实现异步触发适配器（见第 6 节后续事项）。

### 1.2 方式 B：导出模型与提示词配置 + Anthropic 兼容端点（本次采用）

`multica agent get <agent-id> --output json` 可以读取 agent 的 `model` 与 `instructions`。脚本 `scripts/export-brain-profile.mjs` 从中提取最小配置并写入 `examples/brain/agent-profile.json`（只含 `agent_id`、`name`、`model`、`instructions`，不含 owner、runtime、环境变量等元数据）。

P0-4 原型（`HttpBrainClient`，已从 `src/` 移除，可从提交 `f6e4e0bc` 取回）使用该配置直接调用运行环境提供的 Anthropic 兼容消息端点：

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
- **不等同于平台运行记录**：直连端点不经过 Multica 的权限校验、run 调度与评论审计；agent 指令更新后需要重新导出档案（`npm run brain:profile -- --agent-id ...`），否则会继续使用旧提示词。该导出脚本与 `examples/brain/agent-profile.json` 仍保留。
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

默认值：`timeoutMs=120000`（与 contract-v1 默认 `brain.timeout_ms` 对齐）、`maxRetries=2`、`retryDelayMs=500`（指数退避 `500ms × 2^n`）、`maxTokens=16384`、`anthropicVersion=2023-06-01`。每次尝试使用新的超时定时器；错误文案会对 apiKey 做脱敏。冒烟脚本因思考模型耗时波动较大，默认超时设为 180000ms 并可通过 `--timeout-ms` 调整。

### 2.4 JSON Schema 支持范围

P0-4 原型中的 `src/core/brainSchema.ts`（已移除）是零依赖的最小校验器；contract-v1 生产校验器为 `src/contracts/schemaValidator.ts`（覆盖 `format`、默认值注解、错误去重等）。原原型支持：

- 布尔 schema；`type`（单类型或数组，含 `integer`、`null`）；
- `const`、`enum`（深比较）；
- 对象：`required`、`properties`、`additionalProperties`（布尔或子 schema）；
- 数组：`items`（单个 schema 或元组数组）、`minItems`、`maxItems`；
- 字符串：`minLength`、`maxLength`、`pattern`；
- 数字：`minimum`、`maximum`、`exclusiveMinimum`、`exclusiveMaximum`；
- 组合：`allOf`、`anyOf`、`oneOf`、`not`；`if` / `then` / `else`；
- `$ref`：仅本地 JSON Pointer（`#`、`#/$defs/...`、`#/definitions/...` 等，含 `~0` / `~1` 转义）；不支持远程引用；嵌套上限 64 层，循环引用会在上限处报错。

原原型忽略 `format` 等关键字；该限制已在 contract-v1 的 `src/contracts/schemaValidator.ts` 中补齐，本文不再作为生产校验器说明。错误路径形如 `$.pages[0].name`，非标识符键写作 `$["bad-key"]`，生产校验器保持同格式。

## 3. 代码结构与集成对齐

| 文件/目录 | 状态 | 说明 |
| --- | --- | --- |
| `src/brain/` | 保留（contract-v1 生产层） | `BrainAdapter` 三后端（`mock` / `http` / `multica-agent` 桥接）、请求/响应校验、语义不变量、重试、预算、脱敏调用记录、`prompts/brain.v1.md` |
| `src/contracts/` | 保留（contract-v1 生产层） | 契约类型、轻量 JSON Schema 校验器、错误码/原因码 registry、`aitest.yaml` 加载校验 |
| `scripts/export-brain-profile.mjs` + `npm run brain:profile` | 保留 | 通过 Multica CLI 导出 agent 模型与提示词配置到 `examples/brain/agent-profile.json` |
| `examples/brain/` | 保留 | agent 档案、`understand`/`design` 最小 schema 与上下文夹具（历史冒烟夹具） |
| `logs/brain-smoke/evidence.json` | 保留 | P0-4 真实冒烟证据（已确认不含凭据） |
| `src/core/brain.ts`、`src/core/brainSchema.ts`、`tests/unit/brain.test.ts`、`tests/unit/brainSchema.test.ts`、`scripts/brain-smoke.mjs`、`npm run brain:smoke` | 已移除 | 按集成对齐收拢为单一生产层；原型实现可从提交 `f6e4e0bc` 取回；其测试由 `tests/unit/brain/*`、`tests/unit/contracts/schemaValidator.test.ts`、`tests/contract/*` 覆盖 |

集成对齐说明：P0-4 原型只做接入冒烟，不接入 CLI，也不改动执行内核；contract-v1 的生产 Brain 层已在 `src/brain/` 落地（`BrainAdapter`、三后端、重试/预算/记录与 `aitest brain check`）。为避免两套 HTTP 客户端与校验器并存，原型源码与冒烟脚本不再保留在生产树中；真实 `aitest-brain` 端点联调归 S4，如需复用 Anthropic 兼容传输层，可从 `f6e4e0bc` 取回并作为 `src/brain/` 内部传输实现接入，同时补齐 UT、覆盖率与评审。

## 4. 本地冒烟（历史记录）

> 冒烟脚本 `scripts/brain-smoke.mjs` 与 `npm run brain:smoke` 已按集成对齐移除；下列结果与 `logs/brain-smoke/evidence.json` 保留为 P0-4 历史证据。如需重跑真实端点冒烟，归属 S4：复用 contract-v1 `src/brain/` 适配层或按 §3 从 `f6e4e0bc` 取回原型脚本，并补齐相应测试与证据。

仍保留的 agent 档案导出方式：

```bash
# 重新导出 agent 档案（agent 指令变化后需要执行）
npm run brain:profile -- --agent-id d26cdc67-4caf-403b-a3fc-8b1f45957212
```

原 P0-4 冒烟脚本（已移除）曾通过 `AITEST_BRAIN_API_KEY_FILE` / `AITEST_BRAIN_API_KEY`、`--endpoint`、`--timeout-ms`、`--max-retries`、`--max-tokens` 调用 Anthropic 兼容端点并落盘 `logs/brain-smoke/evidence.json`。

**本次实际结果（2026-12-25，v0.6.0 源码基线 + P0-4 改动）**

- 导出的 agent 档案：`aitest-brain`，`model=deepseek-v4.1-flash-1214`，`instructions` 1084 字符（含末尾换行），sha256 前缀 `983fde215a2051d0`；正文与 `docs/brain/aitest-brain.md` 的指令段落逐字符一致（忽略末尾换行）。
- 指令扫描：内置规则（issue 编号、内网 IP、凭据形态、邮箱、URL）+ 14 个工作区产品/团队/通用性标记，命中 0 类；指令只含通用规则与输出协议，不含项目/团队/环境信息。
- `understand`：通过；attempts=1；耗时 34773ms；usage input 30 / output 6694；输出顶层字段 `roles/pages/flows/fields/rules/risks/conflicts/unknowns`，schema 校验 0 错误。
- `design`：通过；attempts=1；耗时 47220ms；usage input 22 / output 9460；输出 `test_cases`，schema 校验 0 错误。
- 另一轮冒烟（提交 `d68bc12`，输出到独立文件）同样通过：understand 53786ms、design 68805ms，退出码 0；说明思考模型耗时波动明显，冒烟默认 180000ms 超时仍有裕量，并据此将默认超时对齐为 120000ms。两次成功只证明可重复跑通，不构成稳定性结论。
- 每次请求的 `messages` 只有一条用户消息，内容仅含当次 `task/schema/context`；第二次调用不携带第一次的上下文（原原型单测与证据同时覆盖；原型单测已随 Q5 对齐移除）。
- 证据文件 `logs/brain-smoke/evidence.json`：包含请求（task/schema/context）、响应原始文本、模型名、usage、尝试次数、耗时、校验结果与指令扫描；不记录端点主机与凭据，已检查不含 apiKey。
- 过程发现：初次使用 `max_tokens=4096` 时，模型思考块耗尽预算，`understand` 输出被截断、`design` 只剩思考块无文本；适配器分别报 `INVALID_JSON` / `EMPTY_RESPONSE` 并按策略重试后失败。据此增加 `TRUNCATED`（检测 `stop_reason=max_tokens`）并把默认 `maxTokens` 提升到 16384，再跑通过。该路径已有单测保护。

## 5. 与 contract-v1 的关系

P0-1 技术设计（`contract-v1`，评审修订 1）已定义对外冻结的 `BrainRequest`（`aitest/brain-request@1`）/ `BrainResponse`（`aitest/brain-response@1`）与 `BrainAdapter` 三后端（`multica-agent` / `http` / `mock`），并要求 Multica 调用方式封装在适配器/桥接之后、不改变外层契约。本任务是 P0 最小冒烟，按任务书实现的是传输层最小负载 `{ task, schema, context }`，与 contract-v1 的关系和未实现项如下：

| 本阶段最小实现 | contract-v1 对应 | 说明 |
| --- | --- | --- |
| `BrainRequest.task` | `BrainRequest.task` | 四类任务枚举一致 |
| `BrainRequest.schema`（JSON Schema 对象） | `BrainRequest.output.json_schema` | 外层 `schema_id`、`request_id`、`prompt_version`、`untrusted_materials`、`constraints`、`metadata` 由 P1 的外层封装生成 |
| `BrainRequest.context` | `BrainRequest.context` | 业务上下文仍只放当次材料，不进 agent 指令；`untrusted_materials` 的拆分与截断由 P1 处理 |
| `BrainResponse.output` / `rawText` / `usage` / `attempts` / `durationMs` | `BrainResponse.output` / `usage` / `status` / `echo` | 外层封装、`request_id` 回显、`status=partial/rejected`、`warnings` 与语义不变量校验由 P1 补齐 |
| `HttpBrainClient`（Anthropic Messages 端点） | 模型端点传输层（可复用） | **不是** contract-v1 §4.5 的 `brain.backend=http` 业务后端（后者为 `POST /v1/brain/invoke`，收发 `BrainRequest`/`BrainResponse`）；P1 实现该后端或桥接时可在内部复用本传输层 |
| `BrainError`（`brain_code`） | §2.2 错误码表 | 映射见下表；具体到 `blocked` 原因码与退出码由 P1 按 contract-v1 落地 |

错误码映射建议（供 P1 对齐）：

| 本阶段 `brain_code` | contract-v1 对应 | 备注 |
| --- | --- | --- |
| `INVALID_REQUEST` | `BRAIN_REQUEST_INVALID` | 调用前本地报错 |
| `CONFIG` | 配置/鉴权错误（`BRAIN_AUTH_FAILED` 等） | 调用前本地报错 |
| `TIMEOUT` | `BRAIN_TIMEOUT` | 可重试 |
| `NETWORK` | `BRAIN_UNAVAILABLE` | 可重试 |
| `HTTP`（429） | `BRAIN_RATE_LIMITED` | 可重试；contract-v1 要求遵循 `Retry-After`，本阶段未读取该响应头 |
| `HTTP`（408/409/5xx） | `BRAIN_TIMEOUT` / `BRAIN_UNAVAILABLE` | 可重试 |
| `HTTP`（其他 4xx） | `BRAIN_REQUEST_INVALID` / `BRAIN_AUTH_FAILED` / `BRAIN_UNAVAILABLE` | 不可重试 |
| `EMPTY_RESPONSE` / `INVALID_JSON` / `SCHEMA_INVALID` | `BRAIN_SCHEMA_INVALID` | 可重试；contract-v1 要求重试时把 `validation_errors` 写入下一次 `metadata` |
| `TRUNCATED` | 新发现的传输错误（`stop_reason=max_tokens`） | 需在 P1 映射到预算或校验类错误码并保留原因；本阶段明确失败、不使用残缺输出 |

原原型未实现项（P0-4 已完成的历史记录；除 S4 真实端点联调外，其余已在 contract-v1 `src/brain/` 落地）：外层 `BrainRequest`/`BrainResponse` 封装与语义不变量校验、`metadata.validation_errors` 重试、`untrusted_materials` 处理、`mock` 后端与后端切换、`src/brain/prompts/brain.v1.md` 版本化指令副本、调用落盘（`tasks/<task_id>/brain/calls/...`）、`BrainAdapter.describe()` 与 `aitest brain check` 命令。

**对 §4.6 `multica-agent` 桥接的影响**：本环境未发现可同步触发 Multica agent 的 API/CLI（见 §1.1），私有 agent 还受 owner 权限门禁限制；已实测可行的路径是"导出 agent 模型与提示词配置 + 调用 Anthropic 兼容端点"。contract-v1 的 `multica-agent` 后端以 stdin `BrainRequest` → stdout `BrainResponse` 的桥接命令为边界（`src/brain/backends/multicaAgent.ts`）；若 S4 需要该端点传输层，可在桥接命令内部复用 `f6e4e0bc` 中的原型实现，再按 contract-v1 包装，外层契约不变。若后续要求通过 Multica 平台 run 触发，需另行解决权限与异步等待。

## 6. 后续事项（S4 / 后续阶段）

1. **真实端点联调（S4）**：按 contract-v1 的 `BrainAdapter` / 桥接边界接入真实 `aitest-brain` 端点；如需复用 Anthropic 兼容传输层，从 `f6e4e0bc` 取回原型实现后迁入 `src/brain/` 内部并补齐 UT、覆盖率与评审。
2. **编排接入（后续任务）**：由编排器从 InputBundle / SystemModel / TestPlan 组装 `context`，调用 `src/brain/` 适配器并记录 usage/重试/校验结果。
3. **档案与指令同步**：agent `instructions` 变更后重新导出 `examples/brain/agent-profile.json` 并做通用性扫描；`src/brain/prompts/brain.v1.md` 保持与 `docs/brain/aitest-brain.md` 一致。
4. **凭据与配置注入**：生产路径使用 `aitest.yaml` 的 `env:`/`file:` 引用与 `aitest brain check` 校验，凭据不进入仓库、日志、证据或报告。
5. **平台触发适配（按需）**：若需要 Multica 侧审计或统一配置管理，再评估平台 API/任务排队触发（处理 owner 权限、run 等待、从评论文本抽取 JSON）；不能假定私有 agent 对所有调用方可见或可触发。
6. **冒烟升级（S4）**：用真实任务上下文替换 `examples/brain/fixtures/` 中的假数据，并将真实端点冒烟作为 S4 回归证据。
