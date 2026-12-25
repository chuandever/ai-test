# aitest v1 API 契约（contract-v1）

| 项 | 值 |
|---|---|
| 契约版本 | `contract-v1`（评审修订 1，对应 G1 返工 Q1–Q22；未冻结前修订不升主版本） |
| 状态 | 已冻结（G1 复审通过，无必修项；拆解员台账 D-012 记录放行，2026-12-25） |
| 文档修订 | rev 7（2026-12-25）：§6.4 补充 `--scope cases` 可选参数 `--accept-migration` 与迁移门禁语义；§7 补充任务级确认记录/副本命名空间约定 `<task_id>__<case_id>`（Q17 文档同步；不改变 `contract-v1` 语义与冻结状态；rev 6 见 §11.2） |
| 日期 | 2026-12-25 |
| 作者 | 契约与架构设计 |
| 设计基线 | 父 issue AE-1877 基线 v1；源码基线 `aitest v0.6.0`（附件 SHA-256 `5b2e43daa3b894df108f97b7c71ad8f45a973658fb4eaf638ad95f71282d334e`） |
| 适用范围 | `aitest v1` P1–P4 编码与验收；P1 必须完全按本契约实现 |
| 配套文件 | `design.md`、`db-change.md`、`external-dependencies.md`（外部依赖探测附录）、`schemas/v1/*.schema.json`、`examples/*` |

**结论先行**

1. `aitest v1` 保持**本地 CLI + 项目工作区文件**形态，不新增常驻 HTTP 服务、不引入数据库/原生模块；对外契约由三类组成：**CLI 命令**、**项目工作区文件 Schema**、**Brain 适配器边界**。
2. Brain 对外契约冻结为 `BrainRequest` / `BrainResponse`（`aitest/brain-request@1`、`aitest/brain-response@1`）与 `BrainAdapter` 接口；`aitest-brain` agent（`d26cdc67-4caf-403b-a3fc-8b1f45957212`）的 Multica 内部调用方式由 P0-4 封装在适配器内，**不改变本契约**。
3. 判定与执行解耦：既有 `RunResult`（执行事实）不改语义；新增独立 `Verdict`（判定结论，`aitest/verdict@1`），`pass` 必须同时满足"断言通过 + 证据门禁通过 + 全部 machine 预期项已核验"，证据不足只能 `blocked` / `unverified`，不得假通过。
4. 用例格式沿用 `aitest/case@1`，v1 只做**可选字段扩展**（来源、证据类型、证据计划、清理等），不升 `case@2`，以兼容既有 777 个单测与全部存量用例。
5. 端点、DTO、错误码、鉴权四类均无 TBD；唯一外部不确定项（Multica 侧 agent 调用方式）被隔离在 `BrainTransport` 之后，不影响上述四类。

---

## 0. 约定

### 0.1 传输形态

- 工具是本地 CLI（Node.js ≥ 22，ESM），在用户机器 / CI 容器内运行；不监听端口。
- "端点" = CLI 子命令 + 进程内适配器边界 + 文件契约。
- `aitest task ...`、`aitest brain ...`、`aitest knowledge ...`、`aitest eval ...` 为 v1 新增命令；v0.6.0 全部既有命令保持兼容（见 §9）。
- 所有新命令支持 `--json`，结构化结果同时落盘到任务目录。

### 0.2 通用标量与标识

| 约定 | 规则 |
|---|---|
| Schema 标识 | `aitest/<name>@<major>`，主版本为整数；本契约全部为 `@1`（用例沿用 `aitest/case@1`） |
| ID | `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`；带前缀：`task-`、`bundle-`、`model-`、`plan-`、`tp-`、`pg-`、`fld-`、`if-`、`rule-`、`perm-`、`state-`、`risk-`、`conf-`、`unk-`、`gap-`、`as-`、`br-`、`vrd-`、`ev-`、`rcp-`、`lsn-`、`q-`；业务实体 ID 由 `slug + shortHash` 生成 |
| 时间 | UTC ISO-8601 毫秒，如 `2026-12-25T05:45:25.123Z` |
| 哈希 | 小写 hex；SHA-256 完整 64 hex；短哈希 8 hex |
| 路径 | 项目工作区内统一 POSIX 相对路径（`/` 分隔）；不得含 `..` 或绝对路径 |
| 敏感值 | 只允许凭据引用 `env:<VAR>` 或 `file:<path>#<key>`；任何 DTO 禁止明文密码/令牌/Cookie |
| 枚举扩展 | 消费方遇到未知枚举值按 `unknown` 处理并保留原文，不得崩溃；生成方只能输出本文枚举 |
| 未知字段 | v1 校验器对未知字段默认**警告并忽略**（`additionalProperties: true`），但 `aitest/verdict@1`、`aitest/brain-response@1` 封装层为严格（`additionalProperties: false`） |
| 数值单位 | 时间 `ms`（除 `timeout_ms` 等带后缀），金额 `USD`（字段 `*_usd`），比例 `0..1` 小数 |
| 语言 | 默认 `zh-CN`；由 `InputBundle.task.delivery.language` 或 `context.language` 指定 |

### 0.3 版本策略

- 契约版本 `contract-vN` 由本文件记录；任何字段或语义变化必须升版并列出受影响任务，禁止口头变更。
- Schema 主版本 `@1` 内只允许**加法变更**（新增可选字段、新增枚举值）；删除字段、改语义、改必填必须升 `@2`。
- `aitest/case@1` v1 扩展字段全部可选；既有 `case@2` 仍按非法 schema 拒绝（与现有单测一致）。
- Brain 请求记录 `prompt_version`、模型名、`contract_version`；响应回显 `echo`；任务记录到 `task.json.version` 与每次 `RunResult.version` 的 v1 扩展字段。

### 0.4 本契约的四个冻结面

| 冻结面 | 位置 | 结论 |
|---|---|---|
| 端点 | §1、§6、§7 | 全部冻结 |
| DTO | §4、§5、`schemas/v1/*.schema.json` | 全部冻结 |
| 错误码 | §2.2、§8 | 全部冻结 |
| 鉴权 | §3、§4.5、§4.6 | 全部冻结 |

### 0.5 权威源、优先级与派生一致性（Q22）

| 项 | 约定 |
|---|---|
| 定义方 | 契约与架构设计负责 `contract-v1` 语义；需求/范围以拆解员维护的 baseline-v1 为准；实现方不得自行改契约 |
| 权威源与优先级 | **`api-contract.md` 为唯一语义权威源**；`schemas/v1/*.schema.json` 为 DTO 的机器可读规范实现，与 `api-contract.md` 字段级约束逐项对应；`examples/*` 为**非规范**测试夹具（仅用于验证理解与 CI 校验）。`design.md`、`db-change.md`、`external-dependencies.md` 为解释性文档，与 `api-contract.md`/Schema 冲突时以 `api-contract.md` 为准并修正解释文档。`api-contract.md` 与 Schema 冲突时：语义以 `api-contract.md` 为准，同时必须同步修 Schema；修改前不得擅自定义第三套口径 |
| 冻结时点 | G1 独立评审无必修项 → 需求分析拆解员在根 issue 决策台账记录放行 → `contract-v1` 冻结；冻结前修订以「评审修订 N」记录在 §11.2，不升主版本；冻结后任何字段/语义变化升 `contract-v2` 并列出受影响任务 |
| 派生文件 | `src/contracts/`（TS 类型/校验器/错误码 registry）、`src/brain/prompts/brain.v1.md`、CLI help/错误映射、`tests/contract/**` 由 `api-contract.md` 派生；派生文件不得引入契约外字段或新错误码 |
| 一致性校验（CI，P1-T1 落地） | ① 全部 Schema JSON 可解析；② `examples/*` 全部通过对应 Schema 校验；③ DTO 字段表 ↔ Schema 字段对照测试（字段名/必填/枚举/类型/默认值）；④ 错误码 registry ↔ §2.2/§8 一致；⑤ 契约内 grep 无未处置 TBD；⑥ `check:generic` 覆盖新目录与 Schema/prompt（`ts|md|json`） |

---

## 1. 端点总览

### 1.1 新增 CLI 命令（v1）

| 端点 | 方法/形式 | 用途 | 阶段 |
|---|---|---|---|
| `aitest task start` | 同步 CLI | 从 InputBundle 创建并推进任务至需人工确认或完成 | P1 |
| `aitest task status` | 查询 CLI | 读取 `task.json` 摘要与当前门禁 | P1 |
| `aitest task resume` | 同步 CLI | 从断点恢复任务 | P1 |
| `aitest task confirm` | 同步 CLI | 人工确认计划/用例/写授权范围，写确认记录 | P1 |
| `aitest task cancel` | 同步 CLI | 安全取消任务并触发清理账本 | P1 |
| `aitest task list` | 查询 CLI | 列任务（分页排序） | P1 |
| `aitest task report` | 查询 CLI | 输出交付报告（Markdown/JSON） | P1 |
| `aitest task export` | 同步 CLI | 导出格式（json / markdown / xmind / xlsx / bug / 自定义模板） | P1（json/markdown）、P3（其余） |
| `aitest brain check` | 同步 CLI | 校验 Brain 适配器配置、连通性、schema 冒烟 | P1 |
| `aitest knowledge status` | 查询 CLI | 展示 profile / map / recipes / lessons 状态与过期 | P3 |
| `aitest knowledge verify` | 同步 CLI | 复用前核验（版本/选择器/页面存在性） | P3 |
| `aitest knowledge import-legacy` | 同步 CLI | 从 v0.6.0 知识库可重入导入 | P3 |
| `aitest eval run` | 同步 CLI | 运行评估套件并产出评估报告 | P0-2 接口 / P1 接入 |

### 1.2 既有命令（保持不变，v1 复用）

`init`、`project list|use|status|validate|template|export`、`source add|list|sync|index`、`auth set`、`login`、`explore`、`kb list|search|get|confirm|export|add`、`ask`、`answer`、`req add|list|show`、`case draft|validate|confirm|list|run|migrate`、`report list|show|export`、`evidence pack|scan`、`capability list|validate|show`、`write policy show|set`、`apply validate|run|status`。

> 兼容承诺：既有命令的参数、输出与退出码不变；既有 `--json` 输出结构不变。新命令使用 §2.1 响应封装。

---

## 2. 通用响应与错误

### 2.1 CLI JSON 响应封装（新命令）

成功（`--json`）：

```json
{
  "schema": "aitest/cli-response@1",
  "status": "ok",
  "command": "task.start",
  "data": {}
}
```

失败（`--json`，退出码见 §2.3）：

```json
{
  "schema": "aitest/cli-response@1",
  "status": "error",
  "command": "task.start",
  "error": {
    "code": "CONFIG_MISSING_INPUT",
    "reason_code": "input_missing_target",
    "message": "缺少被测系统入口（target.base_url）",
    "hint": "在 InputBundle 中补齐 target.environments[].base_url 后重试",
    "details": { "gap_ids": ["gap-001"] },
    "retryable": false
  }
}
```

- `code`：错误类别（§2.2）。
- `reason_code`：稳定细码（`^[a-z][a-z0-9_]*$`），用于统计与断言；同一类 `code` 可有多个 `reason_code`。
- `retryable`：仅对 Brain 调用/瞬态环境错误为 `true`。
- `HTTP 服务端模式不在本契约范围`；若未来增加服务端，另立契约。

### 2.2 错误码表

| code | 退出码 | 含义 | 典型 reason_code |
|---|---|---|---|
| `USAGE` | 2 | 参数或输入格式错误 | `invalid_argument` |
| `NOT_FOUND` | 1 | 任务/用例/知识条目不存在 | `task_not_found`、`knowledge_not_found` |
| `CONFIG` | 1 | 配置/工作区/用例静态校验失败 | `validation_failed`、`schema_invalid`、`checkpoint_mismatch` |
| `CONFIG_MISSING_INPUT` | 3 | 缺少必需输入（环境变量、凭据引用、目标入口、Brain 配置） | `input_missing_target`、`input_missing_goal`、`credentials_missing`、`brain_config_missing` |
| `BLOCKED` | 3 | 被安全边界、能力缺失、证据门禁或外部条件阻塞 | `no_write_auth`、`write_scope`、`write_approval_required`、`capability_missing`、`evidence_insufficient`、`gate_failed`、`budget_exceeded`、`task_locked`、`model_invalid`、`plan_incomplete`、`case_static_invalid`、`brain_invalid_after_retries`、`instruction_echo` |
| `IRREVERSIBLE_DENIED` | 3 | 不可逆操作被拒 | `irreversible_not_allowed` |
| `DATA_MISSING_ACCOUNT` | 3 | 数据/账号缺失 | `data_missing_account` |
| `OUT_OF_PHASE_WRITE` | 3 | 只读轮遇到写声明 | `out_of_phase_write` |
| `FAILED` | 1 | 任务内部不可恢复错误（工具缺陷/IO/持久化失败；**不含**用例断言失败） | `internal_error`、`unrecoverable_io` |
| `ENV` | 1 | 环境/浏览器启动失败 | `browser_unavailable` |
| `INPUT_INVALID` | 2 | InputBundle / 输入材料不合法 | `untrusted_material_too_large`、`material_unreadable` |
| `BRAIN_REQUEST_INVALID` | 2 | 发给 Brain 的请求不符合 `BrainRequest` Schema/约束（调用方缺陷；不重试） | `invalid_request` |
| `BRAIN_UNAVAILABLE` | 1 | Brain 后端不可达 | `backend_unreachable` |
| `BRAIN_AUTH_FAILED` | 1 | Brain 鉴权失败 | `token_missing`、`token_rejected` |
| `BRAIN_TIMEOUT` | 1 | Brain 调用超时（重试后） | `request_timeout` |
| `BRAIN_RATE_LIMITED` | 1 | Brain 限流（重试后） | `too_many_requests` |
| `BRAIN_SCHEMA_INVALID` | 1 | Brain 输出不符合 JSON Schema（重试后） | `json_parse_failed`、`schema_violation` |
| `BRAIN_SEMANTIC_INVALID` | 1 | Brain 输出违反语义不变量（重试后） | `missing_source`、`unknown_ref`、`instruction_echo` |
| `BRAIN_REFUSED` | 3 | Brain 明确拒绝执行（`status=rejected`） | `refused` |
| `BRAIN_BUDGET_EXCEEDED` | 3 | 超出 Brain 调用/Token/成本预算 | `brain_calls_exceeded`、`token_budget_exceeded` |
| `KNOWLEDGE_STALE` | 3 | 知识复用时核验失效且无法降级 | `knowledge_version_mismatch`、`recipe_invalid` |
| `EVAL_INVALID` | 2 | 评估套件/夹具不合法 | `suite_schema_invalid` |

> `BRAIN_BUDGET_EXCEEDED` 与通用 `BLOCKED/budget_exceeded` 同时出现时，以更具体者为准；任务 `blockers[].code` 保留 `blocked:<category>` 原有约定，另带 `reason_code`。

### 2.3 退出码（Q5 修订）

沿用 v0.6.0：`0` 成功；`1` 失败/内部错误；`2` 用法或输入格式错误；`3` 阻塞/待输入/待人工确认。

**任务命令状态映射（`task start` / `task resume` / `task status` 无 `--fail-on` 时）**：

| TaskState | 退出码 | 说明 |
|---|---|---|
| `COMPLETED` | `0` | 任务交付完成；**用例判定为 `fail`/`blocked`/`unverified` 不影响任务状态与退出码**，结论在 `verdicts/` 与 `05-delivery-report` 中 |
| `AWAITING_CONFIRMATION` | `3` | 等待人工确认 |
| `BLOCKED` | `3` | 门禁/能力/授权/预算/外部条件阻塞 |
| `FAILED` | `1` | 仅内部不可恢复错误（工具缺陷、IO/持久化失败、未捕获异常）；**断言失败不进入 `FAILED`** |
| `CANCELLED` | `0` | 取消成功，输出取消原因 |
| `CREATED` / `INTAKEN`（`--dry-run`） | `0` | 仅 `task start --dry-run` |

- **`--fail-on <verdict>`（可选，用于 CI/验收）**：取值 `fail|blocked|unverified`（逗号分隔可组合）；`task start`/`task resume` 在任务 `COMPLETED` 后若任一 `Verdict.status` 命中，退出码为 `3`（`BLOCKED/gate_failed`，details 列出命中用例）；默认不开启（默认只反映任务是否完成）。
- `aitest eval run`：任一**硬门禁**失败 → 退出码 `3`（`BLOCKED/gate_failed`）；否则 `0`；报告始终落盘。

---

## 3. 鉴权与凭据

### 3.1 CLI 本地鉴权

- `aitest` 不提供网络服务，CLI 调用方即本机用户；任务级写操作与人工确认仍要求显式 `--by` 与审批引用，见 §3.3。
- 所有凭据只以引用存在：`env:<VAR>` 或 `file:<path>#<key>`；`secrets.ts` 解析；任何配置/输入/输出/审计中不得出现明文。

### 3.2 Brain 鉴权

| 后端 | 鉴权方式 | 配置 |
|---|---|---|
| `multica-agent` | 使用本机已配置的 Multica CLI 凭据（`MULTICA_CLI_PATH` / 登录态）；不把令牌写入项目或请求体 | `aitest.yaml: brain.backend=multica-agent`、`brain.agent_id=<部署方配置>`（惰性默认配置中为 `null`，内核不固化具体 agent id；未配置返回 `CONFIG_MISSING_INPUT/brain_config_missing`） |
| `http` | `Authorization: Bearer <token>`；`<token>` 由 `brain.token_ref` 解析，仅允许 `env:`/`file:` 引用 | `brain.base_url`、`brain.token_ref` |
| `mock` | 无（测试/离线夹具） | 仅测试环境可用；生产运行若 `backend=mock` 必须在报告中标记 `brain_mode: mock` |

### 3.3 目标系统与写操作鉴权

- 目标系统登录沿用 `auth` 配置与 `env:`/`file:` 凭据引用，不新增鉴权方式。
- 写操作**四点授权**（沿用并强化 v0.6.0）：
  1. `write_policy.status = approved`，且 `operation`、`environment`、`scope`、`window`、`approval_ref`、`max_writes_per_run`、`forbidden_ops` 全部满足；
  2. 能力声明 `before` + `readback` + `cleanup`/`restore`，可回读、可清理/恢复；
  3. 不可逆操作要求 `allow_irreversible = true` 且任务级人工确认（L1/L2/L3 均不得自动通过不可逆操作）；
  4. 每次写操作受项目写锁与任务级 `max_writes` 预算约束，全程审计；清理失败必须列出残留并将任务置为 `BLOCKED`。
- `aitest task confirm --scope write` 只记录任务级人工确认，**不能**修改 `project.yaml` 的 `write_policy`；写策略仍由 `aitest write policy set` 单独授权。

---

## 4. Brain 接口契约

### 4.1 `BrainAdapter` 接口（冻结）

```ts
export interface BrainAdapter {
  /** 标识后端：multica-agent | http | mock */
  readonly backend: BrainBackend;
  /** 描述当前配置（模型、agent id、prompt_version），用于 task.json 记录与 brain check */
  describe(): BrainBackendInfo;
  /** 单次调用；内部完成超时、重试、Schema 校验前置；抛出 BrainError */
  invoke(request: BrainRequest, options?: BrainInvokeOptions): Promise<BrainResponse>;
  /**
   * 可选扩展：单次尝试调用（不做内部重试）；供调用方在统一重试预算下自行编排重试。
   * 未实现时调用方回退使用 invoke；不改变 invoke 语义与请求/响应 DTO。
   */
  invokeSingleAttempt?(request: BrainRequest, options?: BrainInvokeOptions): Promise<BrainResponse>;
}

export type BrainBackend = 'multica-agent' | 'http' | 'mock';
export type BrainTask = 'understand' | 'plan' | 'design' | 'triage';
export type BrainBackendInfo = {
  backend: BrainBackend;
  model: string | null;
  agent_id: string | null;
  prompt_version: string;
  contract_version: 'contract-v1';
};
export type BrainInvokeOptions = {
  timeout_ms?: number;          // 默认取 aitest.yaml brain.timeout_ms，默认 120000
  signal?: AbortSignal;
  idempotency_key?: string;     // 默认 request.request_id
};
```

- 适配器方法为唯一调用入口；业务模块不得直接调用模型/agent。
- 可替换后端：`multica-agent`、`http`、`mock`；切换后端不改业务代码与 DTO。
- 适配器不得把任何项目/团队/环境信息拼入 agent 指令；仅拼接**通用系统指令**（`prompts/brain.v1.md`），业务上下文全部放入 `BrainRequest.context` 与 `untrusted_materials`。
- 返回前必须经过 `validateBrainResponse(response, request)`（Schema + 语义不变量）；校验失败按 §4.7 重试/报错。
- `invokeSingleAttempt` 为**可选扩展**（不改变 `BrainAdapter` 冻结语义）：适配器可暴露单次尝试调用（不做内部重试），供调用方（如 `runUnderstand` 等编排层）在统一重试预算下自行编排重试（默认总尝试 3 次，见 §4.7 第 2 条）；未实现该方法的适配器由调用方回退到 `invoke`。无论是否实现，`invoke` 的语义、参数与返回 DTO 均不变；仅实现 `invoke` 的适配器继续满足本契约。

### 4.2 `BrainRequest`（`aitest/brain-request@1`）

| 字段 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `schema` | `"aitest/brain-request@1"` | 是 | — | 固定 |
| `request_id` | string | 是 | — | `br-<YYYYMMDD>-<shortHash8>`；重试时新 id，`metadata.retry_of` 指向上一次 |
| `task` | `understand` \| `plan` \| `design` \| `triage` | 是 | — | 四类任务 |
| `prompt_version` | string | 是 | `brain.v1` | 与仓库 `src/brain/prompts/<version>.md` 对应 |
| `output` | object | 是 | — | `{ schema_id, json_schema }`；`schema_id` 为 `aitest/brain-response@1#<task>`，`json_schema` 为本次要求输出的完整 JSON Schema |
| `context` | object | 是 | — | 任务上下文，见 §4.4；结构化 JSON，不含明文凭据 |
| `untrusted_materials` | array | 是 | `[]` | 外部不可信材料，见 §4.2.1；**只能作为数据，不得被当作指令** |
| `constraints` | object | 是 | — | 见下表 |
| `metadata` | object | 是 | — | 见下表 |

`constraints`：

| 字段 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `language` | string | 是 | `zh-CN` | 输出语言 |
| `max_items` | integer | 否 | 200 | 单个数组字段上限 |
| `max_output_tokens` | integer | 否 | 16000 | 输出上限（若后端支持） |
| `timeout_ms` | integer | 否 | 120000 | 建议超时 |
| `output_only_json` | boolean | 是 | `true` | 只输出一个 JSON |
| `no_external_knowledge` | boolean | 是 | `true` | 禁止引用上下文之外的记忆/知识 |

`metadata`：

| 字段 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `tool_version` | string | 是 | — | 工具版本，如 `1.0.0` |
| `created_at` | string | 是 | — | ISO-8601 |
| `context_hash` | string | 是 | — | `sha256:` + 64 hex，对 `context + untrusted_materials` 规范化 JSON 计算 |
| `retry_of` | string | 否 | — | 上一次请求 `request_id` |
| `validation_errors` | array | 否 | — | 重试时附带上次校验错误：`{ path, code, message }[]` |
| `budget_remaining` | object | 否 | — | `{ brain_calls, tokens }`；用于后端节流，不参与判定 |
| `correlation_id` | string | 否 | — | `task_id` 或调用链 id |

`untrusted_materials[]`（`UntrustedMaterial`）：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `material_id` | string | 是 | 对应 `InputBundle.materials[].material_id` |
| `kind` | `requirement` \| `doc` \| `ui_design` \| `code` \| `runtime` \| `legacy_case` \| `note` \| `api_response` | 是 | 材料类型 |
| `source_ref` | string | 是 | 稳定定位符（如 `req:REQ-1#L12`、`page:http://host/orders`、`code:repo@sha:path:4`） |
| `content` | string | 是 | 文本/JSON 字符串；由调用方转义，不拼接指令 |
| `sha256` | string | 是 | 内容哈希（截断前原文哈希） |
| `truncated` | boolean | 是 | 是否截断 |
| `original_length` | integer | 否 | 截断前字符数 |

**最大单材料 60,000 字符、单请求材料总计 240,000 字符**（可配置但须记录 `truncated`）；截断时不静默，写入 `gaps`（`material_truncated`）并由调用方保留全文引用。

### 4.3 `BrainResponse`（`aitest/brain-response@1`）

`additionalProperties: false` 的封装层：

| 字段 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `schema` | `"aitest/brain-response@1"` | 是 | — | 固定 |
| `request_id` | string | 是 | — | 必须等于请求 `request_id` |
| `task` | `understand` \| `plan` \| `design` \| `triage` | 是 | — | 必须等于请求 `task` |
| `status` | `ok` \| `partial` \| `rejected` | 是 | — | `partial`：部分产出，允许有 `warnings`；`rejected`：输出为 `null`，必须给 `warnings` |
| `output` | object \| null | 是 | — | 按 task 的载荷，见 §4.4；`status=rejected` 时为 `null` |
| `warnings` | array | 是 | `[]` | `{ code, message, ref? }` |
| `usage` | object | 否 | — | `{ input_tokens?, output_tokens?, total_tokens?, latency_ms, model, prompt_version, backend }` |
| `echo` | object | 是 | — | `{ schema_id, context_hash }`，必须与请求一致 |

- `output` 内不得出现 `status: "pass"` / `verdict` 字段（triage 只给归因假设）。
- `echo.context_hash` 或 `request_id` 不匹配按 `BRAIN_SEMANTIC_INVALID` 处理。

### 4.4 四类任务输出载荷

#### 4.4.1 `understand`

输入 `context`：

```json
{
  "objective": "理解被测系统并产出可测试系统模型",
  "task_goal": "...",
  "scope": { "in_scope": ["..."], "out_of_scope": ["..."] },
  "acceptance_criteria": [{ "id": "AC-1", "text": "..." }],
  "target": { "base_url": "http://127.0.0.1:4173" },
  "input_bundle_ref": "bundle-...",
  "input_summary": { "materials": [{ "material_id": "m1", "kind": "requirement", "title": "..." }] },
  "runtime_observation": { "pages": [], "nav_items": [], "form_fields": [], "captured_requests": [] },
  "source_index_summary": { "routes": [], "apis": [], "fields": [], "validations": [], "permissions": [] },
  "existing_model": null,
  "knowledge_hits": { "profile": null, "map_summary": null, "recipes": [], "lessons": [] }
}
```

输出 `output`：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `system_model` | `SystemModel`（§5.2） | 是 | 完整候选模型；调用方再做确定性校验与合并 |
| `gaps` | `Gap[]` | 是 | 模型缺口（可为空数组） |
| `questions` | `QuestionV1[]` | 是 | 需人工/任务方确认的问题 |
| `navigation_recipes` | `KnowledgeRecipeDraft[]` | 是 | 可沉淀的导航/定位配方草稿（可为空） |

不变量：每个 page/field/rule/permission/state/interface/risk 至少 1 条 `sources[]`；ID 唯一；引用一致；冲突不少于两条独立来源；无法判断进入 `unknowns`，不得编造。

#### 4.4.2 `plan`

输入 `context`：`system_model`（完整）、`task_goal`、`scope`、`acceptance_criteria`、`budgets`（上限）、`capability_table`（能力名/是否可用/摘要）、`coverage_targets`（可选，未给由 Brain 提出）、`risk_scale`（`1..5`）。

输出 `output`：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `test_plan` | `TestPlan`（§5.3） | 是 | 完整测试计划 |
| `questions` | `QuestionV1[]` | 是 | 可为空 |
| `gaps` | `Gap[]` | 是 | 计划缺口 |

不变量：每条验收标准至少被 1 个测试点覆盖，或在 `scope.out_of_scope[]` 给出理由；每个测试点有 `method`、`priority`、`risk_score`(`1..25`)、`oracle.source_refs`（≥1）；所有引用 ID 必须存在于输入模型/验收标准；`needs_write=true` 的测试点只能出现在已授权的写阶段；能力需求必须取自 `capability_table`。

#### 4.4.3 `design`

输入 `context`：`system_model`、`test_plan`、`selected_test_points`（本轮设计的测试点）、`case_schema`（`aitest/case@1` + v1 扩展的 JSON Schema）、`capability_table`、`data_plan`、`constraints`（只读阶段/写阶段、预算）。

输出 `output`：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `cases` | `TestCaseV1[]`（§5.4） | 是 | 可直接落为 YAML 的用例（`schema: aitest/case@1` + v1 可选字段） |
| `coverage_map` | `[{ test_point_id, case_ids[] }]` | 是 | 覆盖映射；必须覆盖 `selected_test_points` |
| `questions` | `QuestionV1[]` | 是 | 可为空 |
| `gaps` | `Gap[]` | 是 | 可为空 |

不变量：用例符合 §5.4；`test_point_ids` 存在；每个 `expected_items[]` 含 `source` 与 `evidence_type[]`；每个 machine 预期项被至少一个步骤的断言/回读 `covers`；每个步骤 `action` 在允许动作表中；写用例（`write: true` / `phase: 2`）只能由 `needs_write=true` 的测试点产生；无空断言；ID 全局唯一；只读阶段禁止 `write`/`phase: 2` 用例。

#### 4.4.4 `triage`

输入 `context`：`case`（id/title/test_point_ids）、`expected_items`、`run_result_summary`、`failed_steps[]`、`evidence_refs[]`、`system_model_refs`、`history_lessons`（可选）、`untrusted_materials`（日志/响应摘录）。

输出 `output`：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `attributions` | `Attribution[]` | 是 | 归因假设列表，可为空 |
| `summary` | string | 是 | 归因摘要 |
| `questions` | `QuestionV1[]` | 是 | 可为空 |
| `unknowns` | `Unknown[]` | 是 | 可为空 |

`Attribution`（**唯一形状，BrainResponse 与 Verdict 共用**，见 §5.5）：`{ attribution_id, case_id, category: product_defect|environment|data|test_defect|tool_capability|flaky|unknown, hypothesis, evidence_refs[], confidence: high|medium|low, supporting_expected_item_ids[], suggested_next_action }`。

不变量：`category` 在枚举内；`evidence_refs` 必须引用输入中给出的证据 id/ref；不得输出 pass/fail/blocked；**仅在 `Verdict.status` 为 `fail` 或 `blocked` 时调用 `triage`**；调用方把归因原样写入 `Verdict.attribution` 作为辅助，不改判定；`pass`/`unverified` 必须 `attribution=null`、`triage_source="none"`。

### 4.5 HTTP 后端契约

`brain.backend = "http"` 时调用：

```
POST {brain.base_url}/v1/brain/invoke
Content-Type: application/json
Authorization: Bearer <resolved brain.token_ref>
X-Aitest-Contract: contract-v1
```

- 请求体 = `BrainRequest`；响应体 = `BrainResponse`。
- `request_id` 作为幂等键；服务端在 10 分钟内对相同 `request_id` 可返回同一响应。
- 状态码与错误体：

| HTTP | 语义 | 错误体 `error.code` | 是否可重试 |
|---|---|---|---|
| 200 | 返回合法 `BrainResponse`（含 `status=partial/rejected`） | — | — |
| 400 | 请求格式/Schema 非法 | `BRAIN_REQUEST_INVALID` | 否 |
| 401 / 403 | 鉴权失败 | `BRAIN_AUTH_FAILED` | 否 |
| 404 | 路径或模型不存在 | `BRAIN_UNAVAILABLE` | 否 |
| 408 | 超时 | `BRAIN_TIMEOUT` | 是 |
| 429 | 限流；响应头 `Retry-After`（秒） | `BRAIN_RATE_LIMITED` | 是 |
| 500 / 502 / 503 / 504 | 服务端错误 | `BRAIN_UNAVAILABLE` | 是 |
| 其它 4xx | 不可重试 | `BRAIN_UNAVAILABLE` | 否 |

错误体：

```json
{ "error": { "code": "BRAIN_RATE_LIMITED", "message": "...", "retryable": true, "request_id": "br-..." } }
```

超时默认 `brain.timeout_ms = 120000`；HTTP 连接超时 10s；单次调用总超时含读响应。

### 4.6 `multica-agent` 后端契约（桥接边界）

- 目标 agent（当前部署配置，非内核默认值）：`aitest-brain`，agent id `d26cdc67-4caf-403b-a3fc-8b1f45957212`（私有，runtime local，模型 `deepseek-v4.1-flash-1214`）；是否可用以 P0-4 冒烟为准。
- **本工具侧冻结的桥接契约**：适配器启动配置的桥接命令（默认 `multica` CLI 包装；实现路径由 P0-4 冒烟确定），通过 **stdin 写入一个 `BrainRequest` JSON**，**stdout 读取一个 `BrainResponse` JSON**，退出码 `0` 表示成功，非 0 时 stderr 为 `{ "error": { "code", "message", "retryable" } }`。
- 桥接命令只负责"把 `BrainRequest` 作为单条用户消息发给 `aitest-brain`，把 agent 返回的 JSON 文本解析为 `BrainResponse`"；不得改写 `context`/输出语义，不得注入项目知识。
- 鉴权：桥接命令使用 Multica 运行环境既有凭据（`MULTICA_CLI_PATH`、登录态/环境变量），不把令牌写入参数、项目文件或 `BrainRequest`。
- 配置校验：`aitest.yaml` 中 `backend=multica-agent` 且 `agent_id` 为空 → `CONFIG_MISSING_INPUT/brain_config_missing`；具体 agent id 仅来自部署配置/示例，不写入内核默认值（Q19）。
- 通用指令：`aitest-brain` 的 agent instructions 保持**通用**（见其当前 instructions：角色、四类任务、铁律）；仓库内 `src/brain/prompts/brain.v1.md` 为等价通用指令的版本化副本，用于 prompt_version 追溯与 `http`/等价模型端点复用；二者变更均须升 `prompt_version`。
- 若 P0-4 发现 Multica 侧无法直接程序化触发 agent，则由桥接进程实现所需触发方式（如平台 API/任务排队），**外层 `BrainRequest` / `BrainResponse` 不变**；如仍无法满足超时/结构化输出要求，按契约挑战流程升级。
- 每次调用落盘 `tasks/<task_id>/brain/calls/<request_id>.request.json`（脱敏后）与 `<request_id>.response.json`、`<request_id>.meta.json`；记录 `backend/model/prompt_version/latency_ms/tokens/validation`。

### 4.7 Schema 校验、语义校验与重试

1. **传输后校验顺序**：JSON 解析 → `BrainResponse` 封装 Schema → 对应 task `output` Schema → 语义不变量（§4.4）→ 引用完整性（ID 存在、来源可达）。
2. **重试**：`brain.max_attempts` 默认 `3`（首次 + 2 次重试）。可重试错误：`BRAIN_TIMEOUT`、`BRAIN_RATE_LIMITED`、`BRAIN_UNAVAILABLE`、`BRAIN_SCHEMA_INVALID`、`BRAIN_SEMANTIC_INVALID`。
   - 网络/限流重试间隔：`500ms × 2^(attempt-1)`，并遵守 `Retry-After`（上限 30s）。
   - Schema/语义重试：把 `validation_errors[]` 写入下次请求 `metadata.validation_errors`，`metadata.retry_of` 指向上次 `request_id`，`temperature=0`（若后端支持）；不追加项目知识。
   - 同一 `request_id` 不重发；每次重试新 `request_id`。
3. **失败处理**：
   - `understand`/`plan`/`design` 重试耗尽 → 任务进入 `BLOCKED`，`reason_code=brain_invalid_after_retries`（或对应错误码），保留最后一次请求/响应与校验错误供人工修复；
   - `triage` 重试耗尽 → **不阻塞判定**：`Verdict.attribution = null`，`warnings` 记录 `triage_failed`，判定仍由确定性引擎给出；
   - `BRAIN_REFUSED` → `BLOCKED`，不得自动降级为跳过。
4. **预算**：每次调用前检查 `max_calls_per_task`、`max_tokens_per_task`、`max_cost_usd_per_task`；超限抛 `BRAIN_BUDGET_EXCEEDED`（`BLOCKED`），不静默继续；`triage` 预算耗尽可降级为无归因但必须写 warning。
5. **成本核算**：`usage` 缺 tokens 时按可配置单价估算并标 `estimated: true`；单价放 `aitest.yaml`，不写入契约默认值。

---

## 5. 核心 DTO 契约

> 完整字段级约束以 `schemas/v1/*.schema.json` 为准；下表为规范字段、必填、默认值、枚举与语义。所有对象默认 `additionalProperties: true`（除特别说明）。

### 5.1 `InputBundle`（`aitest/input-bundle@1`）

| 字段 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `schema` | `"aitest/input-bundle@1"` | 是 | — | 固定 |
| `bundle_id` | string | 是 | — | `bundle-<shortHash8>` |
| `created_at` | string | 是 | — | ISO-8601 |
| `project` | object | 是 | — | `{ name?, description?, language, version_ref? }` |
| `task` | `TaskSpec` | 是 | — | 见下 |
| `target` | object | 是 | — | `{ environments: [{ id, base_url, allowed_hosts[], auth: { enabled, login_path?, success_url_contains?, credential_refs?: { username, password } }, reset?: { mode: script|manual|none, ref? } }], entry_points?: [{ role?, url }] }` |
| `materials` | `Material[]` | 是 | `[]` | 输入材料，见下 |
| `execution` | object | 是 | — | `{ write_policy: WritePolicySpec（引用/内联，仅引用凭据）, capabilities_available: string[], budget?: Budget, existing_case_refs?: string[] }` |
| `gaps` | `Gap[]` | 是 | `[]` | 输入缺口 |
| `assumptions` | `Assumption[]` | 是 | `[]` | 假设与置信度 |
| `provenance` | object | 是 | — | `{ built_by: "aitest"|"user", tool_version, source_hashes: [{ ref, sha256 }] }` |

`TaskSpec`：

| 字段 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `goal` | string | 是 | — | 测试目标（自然语言） |
| `scope` | `{ in_scope: string[], out_of_scope: string[] }` | 是 | — | 范围 |
| `acceptance_criteria` | `[{ id, text, source_ref? }]` | 是 | `[]` | 验收标准；id `AC-*`/`REQ-*` |
| `autonomy_level` | `L1` \| `L2` \| `L3` | 是 | `L1` | 自主级别 |
| `delivery` | `{ formats: string[], language: string, include_evidence: boolean }` | 是 | `{ formats:["json","markdown"], language:"zh-CN", include_evidence:true }` | 交付要求 |
| `execution_mode` | `readonly` \| `readonly_then_write` \| `full` | 否 | `readonly` | 是否允许写阶段 |
| `task_id` | string | 否 | — | 可由调用方预分配 |

`Material`：

| 字段 | 类型 | 必填 | 默认 | 说明 |
|---|---|---|---|---|
| `material_id` | string | 是 | — | `mat-001` 等 |
| `kind` | `requirement` \| `doc` \| `ui_design` \| `pdf` \| `image` \| `code_ref` \| `env_note` \| `legacy_case` \| `legacy_defect` \| `history_note` | 是 | — | 材料类型 |
| `adapter` | string | 是 | — | 归一适配器名 |
| `source` | `{ kind: file|url|text|repo|env, locator, sha256?, commit?, ref? }` | 是 | — | 来源定位 |
| `title` | string | 否 | — | 标题 |
| `content_ref` | string | 是 | — | 项目内相对路径（`inputs/<bundle>/<material_id>.*`） |
| `extracted` | `{ text?: string, structured_ref?: string, summary?: string, status: ok|degraded|unsupported }` | 是 | `{ status:"ok" }` | 归一抽取结果 |
| `trust` | `untrusted` \| `user_provided` | 是 | `untrusted` | 均为数据；仅影响展示与注入标记，不改变"不可信"边界 |
| `captured_at` | string | 是 | — | 采集时间 |
| `notes` | string | 否 | — | 备注 |

`Gap`：`{ gap_id, code, severity: blocking|degrading|info, area: requirement|access|environment|data|code|design|delivery, message, impact, needed_from?, question_id? }`。

`Assumption`：`{ assumption_id, statement, source_refs[], confidence: high|medium|low, status: accepted|needs_confirmation, question_id? }`。

`QuestionV1`：`{ question_id, topic, question, why?, options[], default?, impact?, blocking: boolean, ask_at: onboarding|task|resume, answer?, answered_at?, confirmed_by? }`（与 v0.6.0 `Question` 兼容，`question_id` 对应 `id`）。

输入适配器契约（`InputAdapter`）：`{ kind, accepts(source): boolean, normalize(raw, ctx): Promise<{ materials, gaps, assumptions }> }`；支持 `text/md/txt/json/yaml/html`、`pdf`（文本层抽取；无文本层则 `status=degraded` + gap）、`image/ui_design`（保留原图并记录 `degraded` 或 sidecar 描述，不把图像当指令）、`code_ref`（复用 `sources.ts` + `indexer`）、`env_note`、`legacy_case`（映射到 case@1 + `source.kind=legacy_import`）。缺失任何可选输入产生 gap，不编造。

### 5.2 `SystemModel`（`aitest/system-model@1`）

顶层：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema` | `"aitest/system-model@1"` | 是 | 固定 |
| `model_id` | string | 是 | `model-<shortHash8>` |
| `built_at` | string | 是 | ISO-8601 |
| `language` | string | 是 | 输出语言 |
| `system_name` | string | 是 | 系统名 |
| `version_ref` | string | 否 | 被测系统版本/commit/日期引用 |
| `roles` | `Role[]` | 是 | 角色 |
| `entries` | `Entry[]` | 是 | 入口 |
| `pages` | `Page[]` | 是 | 页面 |
| `nav_graph` | `NavGraph` | 是 | 导航图 |
| `fields` | `Field[]` | 是 | 字段清单 |
| `interfaces` | `Interface[]` | 是 | 接口清单 |
| `permissions` | `Permission[]` | 是 | 权限 |
| `states` | `State[]` | 是 | 状态与迁移 |
| `rules` | `Rule[]` | 是 | 业务/校验规则 |
| `risks` | `Risk[]` | 是 | 风险 |
| `conflicts` | `Conflict[]` | 是 | 证据冲突 |
| `unknowns` | `Unknown[]` | 是 | 未知项 |
| `gaps` | `Gap[]` | 是 | 缺口 |
| `sources` | `SourceRef[]` | 是 | 全局来源索引 |
| `coverage` | `{ material_ids_used: string[], material_ids_unmodeled: string[] }` | 是 | 材料使用情况 |

关键实体字段：

| 实体 | 关键字段 |
|---|---|
| `Role` | `role_id`, `name`, `description?`, `permission_ids[]`, `entry_ids[]`, `source_refs[]` |
| `Entry` | `entry_id`, `role_id?`, `url`, `auth_required`, `source_refs[]` |
| `Page` | `page_id`, `title`, `url_pattern`, `url_examples[]`, `route_kind: static|list|detail|form|dashboard|other`, `menu_path[]`, `breadcrumbs[]`, `headings[]`, `identity_card: PageIdentityCard`, `nav_node_ids[]`, `field_ids[]`, `interface_ids[]`, `rule_ids[]`, `state_id?`, `capabilities: { can_read: boolean, can_write: boolean, write_ops: string[] }`, `status: observed|inferred|conflicting|unknown`, `confidence: high|medium|low`, `source_refs[]` |
| `PageIdentityCard` | `page_id`, `url_pattern`, `title`, `breadcrumb_signature`, `menu_path_signature`, `key_selectors: [{ selector, role, note? }]`, `field_signature_hash`, `disambiguator?`（同名消歧：菜单路径 + 面包屑 + 主标题 + 关键选择器），`state: view|edit|unknown` |
| `NavGraph` | `nodes: NavNode[]`, `edges: NavEdge[]`, `recipe_ids[]`；`NavNode`: `{ node_id, page_id, label, parent_node_id?, menu_path[], selectors[], hover_parent?, reachable_by: { kind: url|menu_click|recipe, recipe_id? }, requires_role_id?, state_before?, verified: boolean, last_verified_at? }`；`NavEdge`: `{ edge_id, from_node_id, to_node_id, action: click|hover|goto|recipe, label?, selector?, recipe_id?, verified: boolean }` |
| `Field` | `field_id`, `page_id`, `label`, `name?`, `html_name?`, `selector`, `role?: field|filter|search|submit|other`, `control: input|textarea|select|checkbox|radio|file|button|other`, `data_type: string|number|date|enum|boolean|array|unknown`, `required: boolean|null`, `default?`, `constraints: [{ kind: min_length|max_length|pattern|min|max|enum|required|format|custom, value, message?, source_ref }]`, `options?: [{ label, value }]`, `sensitive: boolean`, `validation_messages?: [{ text, trigger, source_ref }]`, `observed?: { placeholder?, aria_label?, disabled? }`, `source_refs[]` |
| `Interface` | `interface_id`, `method: GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS`, `path`, `url_pattern?`, `purpose: query|auth|create|update|delete|other`, `request_schema?`, `response_schema?`, `auth_required?`, `called_from_page_ids[]`, `tunnel?: TunnelSpec`, `source_refs[]` |
| `Permission` | `permission_id`, `role_id?`, `resource`, `action: read|create|update|delete|other`, `rule_text`, `enforced_at: ui|api|both|unknown`, `source_refs[]` |
| `State` | `state_id`, `scope: page|entity|flow`, `name`, `values[]`, `transitions: [{ from, to, trigger, permission_id?, source_ref }]`, `page_ids[]`, `source_refs[]` |
| `Rule` | `rule_id`, `statement`, `type: validation|behavior|data_invariant|permission|state|display|other`, `scope: { page_id?, field_id?, interface_id?, entity? }`, `testable: boolean`, `expected_observable?: dom|api|data|screenshot|file`, `source_refs[]`, `confidence: high|medium|low`, `status: observed|inferred|conflicting|unknown` |
| `Risk` | `risk_id`, `title`, `area`, `likelihood: 1..5`, `impact: 1..5`, `score: 1..25`（= likelihood × impact）, `rationale`, `test_point_hint?`, `source_refs[]` |
| `Conflict` | `conflict_id`, `topic`, `claims: [{ source_ref, statement }]`（≥2 条不同来源）, `resolution: unresolved|chosen|deferred`, `chosen_claim_ref?`, `note?` |
| `Unknown` | `unknown_id`, `topic`, `question`, `blocking: boolean`, `impact`, `suggested_action`, `needed_from?` |
| `SourceRef` | `ref_id`, `kind: requirement|doc|ui_design|runtime|code|user|knowledge`, `locator`（如 `req:REQ-1#§2`、`page:<url>`、`code:<repo>@<sha>:<path>:<line>`、`runtime:<evidence path>`）, `excerpt?`, `captured_at?`, `trust: untrusted|verified`, `sha256?` |

### 5.3 `TestPlan`（`aitest/test-plan@1`）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema` | `"aitest/test-plan@1"` | 是 | 固定 |
| `plan_id` | string | 是 | `plan-<shortHash8>` |
| `task_id` | string | 是 | 任务 ID |
| `system_model_id` | string | 是 | 引用的系统模型 |
| `model_hash` | string | 是 | 系统模型规范化哈希 |
| `version` | integer | 是 | 起始 `1`，修订递增 |
| `created_at` | string | 是 | ISO-8601 |
| `objective` | string | 是 | 计划目标 |
| `scope` | `{ in_scope: string[], out_of_scope: [{ item, reason }] }` | 是 | 范围 |
| `strategy` | `{ risk_formula: string, scale: "1-5", high_risk_threshold: number, autonomy_level, phases: [{ phase: readonly|write_sandbox|api_data|visual_a11y, test_point_ids[] }] }` | 是 | 策略与执行顺序 |
| `coverage_targets` | `CoverageTarget[]` | 是 | `{ target_id, dimension: acceptance_criterion|page|field|permission|state|rule|risk|method, target_ref, target: 0..1, rationale }` |
| `test_points` | `TestPoint[]` | 是 | 见下 |
| `data_plan` | `{ datasets: [{ dataset_id, description, setup_ref?, cleanup_ref?, reset_ref? }], accounts: [{ role, credential_ref, source }] }` | 是 | 数据计划；`credential_ref` 为 `env:`/`file:` 引用（Schema `secretRef`，Q6） |
| `capability_plan` | `{ required: [{ capability, available: boolean, fallback: blocked|manual|skip, test_point_ids[] }] }` | 是 | 能力计划 |
| `budgets` | `Budget` | 是 | `{ brain_calls, tokens, cost_usd, seconds, pages, writes, cases, retries_per_step }` |
| `gates` | `{ require_human_confirmation: boolean, require_write_authorization: boolean, evidence_policy: { expected_source_coverage: 1.0, expected_coverage: 1.0, evidence_completeness: 0.95, allow_manual_evidence: boolean } }` | 是 | 门禁门槛 |
| `unknowns` | `Unknown[]` | 是 | 未知项 |
| `questions` | `QuestionV1[]` | 是 | 待确认问题 |
| `sources` | `SourceRef[]` | 是 | 来源 |

`TestPoint`：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `test_point_id` | string | 是 | `tp-...` |
| `title` | string | 是 | 测试点标题 |
| `description` | string | 是 | 测试点描述 |
| `kind` | `functional` \| `boundary` \| `negative` \| `permission` \| `state_transition` \| `data_invariant` \| `contract` \| `change_impact` \| `a11y` \| `visual` \| `exploratory` | 是 | 类型 |
| `method` | `equivalence_class` \| `boundary_value` \| `decision_table` \| `state_transition` \| `pairwise` \| `scenario` \| `error_guess` \| `permission_matrix` \| `data_invariant` \| `contract_rule` \| `change_impact` | 是 | 方法 |
| `priority` | `P0` \| `P1` \| `P2` | 是 | 优先级 |
| `risk_score` | integer `1..25` | 是 | 风险分 |
| `acceptance_criterion_ids` | string[] | 是 | 关联验收标准 |
| `page_ids` | string[] | 否 | 关联页面 |
| `field_ids` | string[] | 否 | 关联字段 |
| `rule_ids` | string[] | 否 | 关联规则 |
| `permission_ids` | string[] | 否 | 关联权限 |
| `interface_ids` | string[] | 否 | 关联接口 |
| `oracle` | `{ expected_summary, evidence_types: (dom|api|data|screenshot|file|manual)[], source_refs: string[] }` | 是 | 预期依据；`source_refs` 为 `SystemModel.sources[].ref_id` 的字符串列表且 ≥1（与 Schema/示例一致；Q2） |
| `preconditions` | `[{ id, description, data_ref? }]` | 是 | 前置条件 |
| `needs_write` | boolean | 是 | 是否需要写 |
| `capability_requirements` | string[] | 是 | 来自能力表 |
| `depends_on` | string[] | 否 | 依赖测试点 |
| `estimated_cases` | integer | 否 | 预估用例数（≥1） |
| `out_of_scope_reason` | string | 否 | 若被排除，填理由 |

### 5.4 `TestCase` v1（`aitest/case@1` + v1 可选扩展）

**兼容性（Q7 修订）**：`schema` 仍为 `aitest/case@1`；v0.6.0 解析器已保留步骤层的额外字段，但**会丢弃**顶层未知字段与 `expected_items[]` 的未知嵌套字段。P1 必须做两处加法修改（缺省时不写入对象，确保既有用例的 `case_hash` 不变）：

1. `parseCaseDefinition`（`src/core/caseRunner.ts:857`）保留以下**可选**顶层字段：`plan_id`、`test_point_ids`、`risk_refs`、`source`、`preconditions`、`capability_claims`、`evidence_plan`、`cleanup`、`metadata`；
2. `parseExpectedItems`（`src/core/caseRunner.ts:528-598`）同步保留 `expected_items[]` 的嵌套可选字段：`source`、`evidence_type`、`acceptance_criterion_ids`。

单测要求：① 旧 `aitest/case@1` 用例解析结果与 `caseDefinitionHash` 与 v0.6.0 完全一致；② v1 用例中 `expected_items[].source/evidence_type` 或顶层 v1 字段变化会改变 `caseDefinitionHash`；③ `schema: aitest/case@2` 仍被拒绝。P1 生成用例必须包含 `plan_id`、`test_point_ids`、`source`、`evidence_plan` 与至少一个 `expected_items[]`。

**legacy/manual 用例校验路径（Q17）**：`test-case-v1.schema.json` 约束的是**规范化后的 v1 用例**（G4 唯一入口）。

- `source.kind="generated"`：由 Brain `design` 直接产出，必须原生满足全部必填字段；
- `source.kind="legacy_import"`：由 `design/legacyAdapter.ts` 在进入 G4 前规范化——① 若当前计划无对应测试点，追加合成测试点 `tp-legacy-<case_id>`（`kind=exploratory`、`method=scenario`、`oracle` 由原 `expected_items` 摘要生成）；② `plan_id` = 当前 `plan_id`（无计划时创建 `plan-legacy`）；`test_point_ids=["tp-legacy-<case_id>"]`；③ `source={kind:"legacy_import", source_file, source_sha256}`；④ 缺失的 `expected_items[].source` 补 `{kind:"legacy_case", ref:"legacy_case:<case_id>#<item_id>"}`；`evidence_type` 按断言推导（DOM 断言→`dom`、`expect_response`/`http_get`→`api`、`expect_file`/`expect_document`→`file`、`screenshot`→`screenshot`、`criterion=manual`→`manual`）；⑤ 缺失的 `evidence_plan` 按机器预期项逐项合成 `required:true` 证据项（绑定到覆盖步骤）+ 失败截图 `required:false`。适配器输出必须通过 v1 Schema 与 G4；
- `source.kind="manual"`：由人工按 v1 格式编写；缺必填字段视为校验错误（不自动补）。

v0.6.0 已有字段（语义不变，见源码 `src/types.ts` / `src/core/caseRunner.ts`）：`id`、`title`、`description?`、`read_only`、`requires?`、`write?`、`phase?`、`migration?`、`requirement_ids?`、`knowledge_refs?`、`expected_items?`、`data_preconditions?`、`capture?`、`on_failure?`、`steps[]`。

v1 新增可选字段：

| 字段 | 类型 | 必填（v1 生成用例） | 说明 |
|---|---|---|---|
| `plan_id` | string | 是 | 来源测试计划 |
| `test_point_ids` | string[] | 是 | 覆盖的测试点（≥1） |
| `risk_refs` | string[] | 否 | 关联风险 ID |
| `source` | `{ kind: generated|legacy_import|manual, generator?: aitest-brain|human, prompt_version?, model?, generated_at?, source_file?, source_sha256? }` | 是 | 来源与可追溯性 |
| `preconditions` | `[{ id, description, data_ref?, capability_ref? }]` | 否 | 用例前置条件 |
| `capability_claims` | `[{ capability, available_at_design_time: boolean, fallback: blocked|manual|skip }]` | 否 | 设计期能力声明；与 `requires` 对齐 |
| `evidence_plan` | `{ items: [{ evidence_id, type: dom|api|data|screenshot|file|manual, step_id, expected_item_ids?: string[], purpose, required: boolean }], min_completeness: number }` | 是 | 证据计划；`items[]` 必填；`min_completeness` 默认 `0.95`；`required=true` 恒计入、`required=false` 仅运行状态为 `failed`/`blocked` 时计入（见 §5.4.2，Q1） |
| `cleanup` | `{ steps: CaseStep[], always_run: true }` | 写用例必填 | 清理/恢复步骤；只读用例可省略 |
| `metadata` | `{ created_at, updated_at?, tags: string[], owner?, version: integer }` | 否 | 元数据（默认 `tags: []`, `version: 1`） |

`expected_items[]` 扩展（在 v0.6.0 `ExpectedItem` 上新增，v1 生成用例必填）：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 预期项 ID（用例内唯一） |
| `description` | string | 是 | 预期描述 |
| `criterion` | `machine` \| `manual` | 是 | 机器断言 / 人工确认 |
| `source` | `{ kind: requirement|rule|interface_contract|permission|state|ui_design|legacy_case|knowledge, ref: string, locator?: string, quote?: string }` | 是 | **预期依据来源**；`ref` 必须能在系统模型/需求/知识中找到。`kind=knowledge` 仅允许指向**已验证的 profile/map/recipe 资产**（`verified_at` 有效且版本一致）；**`lessons` 不得作为 `ExpectedItem.source`**（仅可作为步骤 `knowledge_refs` 的辅助提示，Q16） |
| `evidence_type` | `(dom|api|data|screenshot|file|manual)[]` | 是 | 非空；machine 项不得只含 `manual` |
| `step_ids` | string[] | 否 | 可显式映射；步骤 `covers` 或此字段并集生效 |
| `manual_evidence` | object | 否 | `{ confirmed_by, confirmed_at, evidence? }` |
| `acceptance_criterion_ids` | string[] | 否 | 关联验收标准 |

`steps[]` 扩展（步骤对象已允许额外字段，v1 规范如下）：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 步骤 ID（用例内唯一） |
| `action` | v0.6.0 `CASE_ACTIONS` + v1 预留动作（见 §5.4.1） | 是 | 动作 |
| `covers` | string[] | 机器断言步骤必填 | 本步骤断言/回读覆盖的 `expected_items[].id` |
| `evidence` | `{ types: (dom|api|data|screenshot|file)[], on: always|failure }` | 否 | 步骤证据策略；默认 `{types:[], on:"failure"}` |
| 其余 | 见 v0.6.0 `CaseStep` | — | `selector`、`path`、`value`、`value_ref`、`contains`、`equals`、`min`、`max`、`requirement_ids`、`knowledge_refs` 等 |

**v1 只读阶段允许动作** = v0.6.0 `CASE_ACTIONS` 全集（`goto`、`login`、`click_link`、`click`、`select`、`choose`、`fill`、`hover`、`press`、`auth_prompt`、`expect_visible`、`expect_text`、`expect_value`、`expect_count`、`expect_url`、`assert_data_distinct`、`assert_series_order`、`assert_row_pattern`、`assert_rows_in_set`、`assert_row_set`、`expect_no_request`、`http_get`、`wait_for_response`、`expect_response`、`screenshot`、`download`、`expect_file`、`expect_document`）。

#### 5.4.1 能力注册表 v1 扩展（P2 启用）

能力表 `capability.table@v1` 在 v0.6.0 六项基础上追加；未实现或未启用能力在用例声明 `requires` 时执行前收口为 `blocked:tool / capability_missing:<code>`，不执行任何步骤：

| 能力 | 可用阶段 | 说明 | 对应新增动作 |
|---|---|---|---|
| `api_data_assert` | P2 | 接口/数据断言（JSONPath、状态码、字段/集合） | `http_request`、`assert_json`、`assert_data` |
| `data_prepare_cleanup` | P2 | 数据准备与清理（受写授权与沙箱约束） | `seed_data`、`cleanup_data` |
| `complex_interaction` | P2 | 复杂交互（拖拽/键盘序列/多步上下文） | `interact` |
| `visual_compare` | P2 | 视觉回归/截图对比 | `expect_visual` |
| `a11y_check` | P2 | 可访问性检查 | `expect_a11y` |
| `self_heal` | P2 | 仅修改测试资产（选择器/配方）的自愈 | 不新增动作；执行器行为 |
| `cell_series_read` / `icon_segment_read` | 已有 | 保持 | 既有 |
| `cross_source_compare` / `temporal_compare` / `trend_compare` / `export_read` | 保持 `available:false` 或按 P2 实现后置 `true` | 不得虚报可用 | 既有 |

> 能力表是唯一事实源；`design` 时 Brain 只能引用表中能力；执行前按表对账。

#### 5.4.2 证据门禁口径（`evidence_gate@1`，Q1）

`Verdict.evidence_gate` 由 `judge/evidenceGate.ts` 按以下**唯一公式**计算（不得由各实现自行解释）：

**输入**：`case.evidence_plan.items[]`、`case.expected_items[]`、`RunResult`（`status` ∈ `passed|failed|blocked`、步骤结果、证据引用）。

1. **计数集合**：
   - `counted = items.filter(i => i.required === true || run.status !== "passed")`
   - 即：`required=true` 恒计入分母；`required=false`（失败/阻塞时才需采集的条件证据）仅在 `RunResult.status` 为 `failed` 或 `blocked` 时计入；`run.status=passed` 时不要求。
   - `required = counted.length`（`evidence_gate.required`）。
2. **绑定规则**：
   - 每个 `counted` 项的绑定目标 = `expected_item_ids[]`（若给出）∪ `step_id` 对应步骤的 `covers[]`；两者并集为空 → 记绑定错误 `binding:<evidence_id>:no_expected_item`；
   - 每个 machine `expected_items[]` 必须至少有 1 个 `counted` 项绑定到它；否则记 `binding:<expected_item_id>:no_evidence_item`；
   - 以上绑定错误进入 `evidence_gate.gaps[]` 并使 `passed=false`。
3. **存在判定（present）**：一个 `counted` 项计入 `present` 当且仅当：
   - 其绑定步骤在本次运行中已执行（未被阻塞/跳过且结果含有效观测）；
   - 按 `type` 存在对应证据且可定位：`dom`→步骤读值/断言记录（`StepResult.assertions`/`readback` 非空）；`api`→`result.json`/`network.jsonl` 中的响应引用；`data`→回读/数据断言记录；`screenshot`/`file`→`EvidenceRef` 指向的文件存在且哈希匹配（若记录 `sha256`）；`manual`→有效 `manual_evidence`；
   - 证据文件存在但被判定为空/仅占位（如 `""`、`***` 全脱敏）不计为 present。
4. **计算**：
   - `present = counted.filter(isPresent).length`；
   - `completeness = required === 0 ? 1.0 : present / required`；
   - `passed = (required === 0 || present / required >= min_completeness) && gaps 中无 binding 错误`（比较用精确分数，不先四舍五入；`min_completeness` 默认 `0.95`）；
   - `gaps[]` 记录缺失/绑定错误：`missing:<evidence_id>:<type>`、`binding:<ref>:<reason>`。
5. **与 `expected_items[].status` 的关系**：
   - machine 预期项 `verified` 当且仅当：覆盖它的断言全部通过，且至少 1 个 `counted` 证据项绑定到它且 `isPresent`；
   - manual 预期项 `verified` 当且仅当 `manual_evidence` 完整（`confirmed_by`/`confirmed_at` 非空）；
   - 断言失败 → `failed`；其余未满足 → `unverified`。
6. **示例（与 `examples/test-case.example.yaml` / `examples/verdict.example.json` 对齐）**：
   - 用例 `evidence_plan.items`：`ev-1`（dom，step `check-url`，绑定 `ei-1`，`required:true`）、`ev-2`（dom，step `check-list-hidden`，绑定 `ei-2`，`required:true`）、`ev-3`（screenshot，step `check-url`，绑定 `ei-1`，`required:false`）；
   - 运行 `RunResult.status="blocked"`（受环境错误中断，第二步未执行；失败截图 `ev-3` 已落盘）→ `counted` = 3 项（`run.status!=passed`，条件项 `ev-3` 计入）；`present` = 2（`ev-1`、`ev-3`），`ev-2` 缺失；`required=3`、`present=2`、`completeness=0.6667`（展示值，比较用 `2/3 < 0.95`）、`passed=false`、`gaps=["missing:ev-2:dom"]`；
   - `ei-1` = `verified`（URL 断言通过 + `ev-1` 存在）；`ei-2` = `unverified`（`ev-2` 缺失）；
   - `Verdict.status="blocked"`、`reason_code="blocked_environment"`，因 `blocked` 触发 `triage`，`attribution` 为环境归因。

### 5.5 `RunResult`（既有，不改）与 `Verdict`（`aitest/verdict@1`）

`RunResult` 保持 v0.6.0 结构（`src/types.ts:RunResult`）：`run_id`、`kind`、`project`、`started_at`、`finished_at`、`status: passed|failed|blocked`、`summary`、`steps`、`blockers`、`evidence_dir`、`audit_file`、`verification`、`write` 等。v1 任务执行产生的每个 case run 仍是 `RunResult`；v1 不修改其字段语义，仅在任务层通过 `toVerdict()` 产出独立 `Verdict`。

`Verdict`（判定结论，严格封装）：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema` | `"aitest/verdict@1"` | 是 | 固定 |
| `verdict_id` | string | 是 | `vrd-<shortHash8>` |
| `task_id` | string | 是 | 任务 ID |
| `case_id` | string | 是 | 用例 ID |
| `run_id` | string | 是 | 对应 `RunResult.run_id` |
| `decided_at` | string | 是 | ISO-8601 |
| `decided_by` | `deterministic_judge` \| `human` \| `hybrid` | 是 | 默认 `deterministic_judge` |
| `status` | `pass` \| `fail` \| `blocked` \| `unverified` | 是 | 判定四态 |
| `reason_code` | string | 是 | 见下表 |
| `expected_items` | `ExpectedItemVerdict[]` | 是 | 逐项核验 |
| `evidence_gate` | `{ formula_version: "evidence_gate@1", required: integer, present: integer, completeness: number, passed: boolean, gaps: string[] }` | 是 | 证据门禁；按 §5.4.2 唯一公式计算 |
| `summary` | `{ total: integer, verified: integer, failed: integer, unverified: integer }` | 是 | 统计自洽 |
| `attribution` | `Attribution \| null` | 是 | 归因假设；与 §4.4.4 **同一形状**：`{ attribution_id, case_id, category, hypothesis, evidence_refs[], confidence, supporting_expected_item_ids[], suggested_next_action }`；仅 `fail`/`blocked` 可非空，`pass`/`unverified` 必须 `null` |
| `triage_source` | `brain` \| `heuristic` \| `human` \| `none` | 是 | 归因来源；仅 `fail`/`blocked` 可非 `none`，`pass`/`unverified` 必须 `none` |
| `contradictions` | `[{ channel_a, channel_b, detail }]` | 否 | 双路判定冲突 |
| `warnings` | `string[]` | 否 | 警告 |
| `overridden_by` | `{ by, at, reason }` | 否 | 人工改判；原判定保留在审计 |

`ExpectedItemVerdict`：`{ expected_item_id, status: verified|failed|unverified, criterion: machine|manual, step_ids[], assertions: AssertionResult[], evidence_refs: EvidenceRef[], reason? }`。

**判定规则（确定性，不得由 Brain 决定；按优先级从高到低）**：

1. `fail`：任一 `expected_items[]` 存在失败断言/失败步骤；或 RunResult `status=failed`；
2. `blocked`：RunResult 存在 `blockers`（按主因分类），或写授权缺失、能力缺失、双路判定冲突、证据门禁强制阻塞；
3. `unverified`：无失败/阻塞（RunResult `status=passed`），但存在 machine 预期项未覆盖/未 `verified` 或 `evidence_gate.passed=false`（证据不足只能 `unverified` 或 `blocked`，**不得 pass**）；
4. `pass`：RunResult `status=passed`、无 blocker、`evidence_gate.passed=true`、所有 machine 预期项 `verified`、所有 `criterion=manual` 项有有效人工确认，且证据门禁无 binding 错误；同时满足才可写 `all_expected_items_verified`；
5. 双路判定冲突（如确定性断言与视觉/语义复核相反）→ `blocked` + `dual_channel_conflict`，交人工；
6. **`triage` 触发**：仅 `fail`/`blocked` 调用 Brain `triage`；`pass`/`unverified` 不调用（`attribution=null`、`triage_source="none"`）；
7. 人工改判必须写 `overridden_by` 并审计，不能删除原判定；改判为 `pass` 仍需满足证据门禁或记录人工豁免理由（`overridden_by.reason`）。

`reason_code` 枚举：`all_expected_items_verified`、`assertion_failed`、`step_failed`、`expected_item_uncovered`、`expected_item_manual_missing`、`evidence_insufficient`、`capability_missing`、`blocked_environment`、`blocked_data`、`blocked_tool`、`blocked_irreversible`、`write_not_authorized`、`dual_channel_conflict`、`manual_review_required`、`human_override`。

### 5.6 Task 状态文档（`aitest/task@1`）

落盘 `tasks/<task_id>/task.json`：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema` | `"aitest/task@1"` | 是 | 固定 |
| `task_id` | string | 是 | `task-<YYYYMMDD>-<shortHash8>` |
| `project_id` | string | 是 | 项目 ID |
| `created_at` / `updated_at` | string | 是 | ISO-8601 |
| `state` | `TaskState` | 是 | 见 §5.6.1 |
| `status_reason` | string | 否 | 状态原因/阻塞说明 |
| `goal` | string | 是 | 任务目标 |
| `autonomy` | `L1` \| `L2` \| `L3` | 是 | 自主级别 |
| `input` | `{ bundle_id, bundle_path, bundle_sha256, gaps_count, degraded: boolean }` | 是 | 输入 |
| `stages` | `Record<StageName, StageRecord>` | 是 | `{ status: pending|running|done|failed|blocked|skipped, started_at?, finished_at?, attempts, artifact_refs[] }` |
| `gates` | `[{ gate_id, name, status: pending|passed|failed, checked_at?, details? }]` | 是 | 门禁记录 |
| `approvals` | `[{ approval_type: plan|cases|write, approval_ref, approved_by, approved_at, scope, artifact_hash }]` | 是 | 审批 |
| `budgets` | `{ brain_calls, tokens, cost_usd, seconds, writes, pages, cases }` 各 `{ used, max }` | 是 | 预算 |
| `retries` | `{ brain, step, case }` 各 `{ used, max }` | 是 | 重试计数 |
| `artifacts` | `{ input_bundle, system_model?, test_plan?, cases_dir?, verdicts_dir?, evidence_pack?, delivery_report?, metrics? }` | 是 | 产物路径 |
| `blockers` | `Blocker[]` | 是 | 阻塞 |
| `checkpoint` | `{ last_safe_state, checkpoint_path, artifact_hashes: [{ path, sha256 }] }` | 否 | 断点 |
| `knowledge` | `{ hits: [], stale: [], updated: [] }` | 是 | 知识复用 |
| `version` | `{ tool_version, contract_version: "contract-v1", prompt_version, model, backend }` | 是 | 版本 |

#### 5.6.1 `TaskState` 枚举

`CREATED`、`INTAKEN`、`UNDERSTANDING`、`MODEL_READY`、`PLANNING`、`PLAN_READY`、`DESIGNING`、`CASES_DRAFTED`、`VALIDATING`、`AWAITING_CONFIRMATION`、`READY_TO_EXECUTE`、`EXECUTING`、`JUDGING`、`DELIVERING`、`COMPLETED`、`BLOCKED`、`FAILED`、`CANCELLED`。

状态迁移与门禁见 `design.md` §5；`task.json` 每步原子写入（临时文件 + rename）。

### 5.7 Knowledge 文件契约（四类小文件）

目录：`<project>/knowledge/v1/`（legacy `knowledge/<type>/` 保留不动）。

| 文件 | Schema | 必填核心字段 |
|---|---|---|
| `profile.yaml` | `aitest/knowledge-profile@1` | `profile_id`, `name`, `language`, `version`, `created_at`, `updated_at`, `scope: {in_scope[], out_of_scope[]}`, `environments: [{id, base_url, allowed_hosts[], auth_refs?: {username, password}}]`（凭据字段均为 `env:`/`file:` 引用，Q6）, `roles: [{role_id, name, description?, credential_refs?: {username, password}}]`, `conventions: {delivery_formats[], default_autonomy?}`, `sources: SourceRef[]`, `validity: {version_ref?, verified_at, expires_at?, verify_on_use: true}` |
| `map.json` | `aitest/knowledge-map@1` | `map_id`, `version_ref?`, `verified_at`, `updated_at`, `pages: PageIdentityCard[]`（含 `selector` 与字段摘要）, `nav_graph: {nodes, edges}`, `recipe_ids[]`, `stale: {is_stale, reasons[], marked_at?}`, `sources[]` |
| `recipes/<recipe_id>.yaml` | `aitest/knowledge-recipe@1` | `recipe_id`, `title`, `kind: navigation|login|setup|data_prep|cleanup|verification`, `version`, `created_at`, `updated_at`, `verified_at`, `version_ref?`, `preconditions: [{description, capability?}]`, `steps: [{step_id, action, selector?, text?, url?, value_ref?（`env:`/`file:` 引用）, expect_url_contains?, wait_selector?, optional?}]`, `postconditions[]`, `validity: {verify_on_use: true, version_ref?, expires_at?}`, `confidence`, `sources[]`, `tags[]`。`action` 枚举：`goto|click|hover|fill|select|press|wait|login|http_get|http_request|expect_visible|expect_text|expect_url|expect_response|seed_data|cleanup_data|assert_json|assert_data`；P2 动作按能力表 `capability.table@v1` 门控（Q15） |
| `lessons.jsonl` | `aitest/knowledge-lesson@1`（每行一条） | `lesson_id`, `title`, `situation`, `lesson`, `applies_to: {page_ids[], rule_ids[], test_point_kinds[], task_goal_terms[]}`, `evidence_refs[]`, `source_task_id`, `created_at`, `updated_at`, `confidence`, `status: active|stale|retracted`, `validity: {version_ref?, verified_at?, expires_at?, verify_on_use: true}`（`verify_on_use` 必填）, `usage_count`, `last_verified_at?` |
| `index.json` | `aitest/knowledge-index@1` | `{ version, updated_at, profile?, map?, recipes: [{recipe_id, title, kind, stale}], lessons: [{lesson_id, title, status}] }` |

复用规则：`map`/`recipes` 复用前必须核验：`version_ref` 与当前系统版本/源码 commit 一致；运行时可达性核验（页面存在、选择器命中）通过；否则标 `stale`、回退重探、任务结束更新并保留 `source_task_id`。`lessons` 不可作为预期来源的唯一依据（只能辅助，且不得写入 `ExpectedItem.source`，Q16）；`profile` 的环境地址变更需人工确认。

> 四类文件的机器 Schema 与上表字段逐项一致（`created_at`、`validity.verify_on_use` 等必填项以上表与 Schema 为准，二者任一变动须同步修订，Q15）。

### 5.8 评估报告（`aitest/evaluation-report@1`）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema` | `"aitest/evaluation-report@1"` | 是 | 固定 |
| `suite_id` | string | 是 | 评估套件 ID |
| `variant` | `clean` \| `seeded` \| `mixed` | 是 | 被测变体 |
| `repeats` | integer | 是 | 每夹具重复次数 |
| `started_at` / `finished_at` | string | 是 | ISO-8601 |
| `cases` | array | 是 | `{ fixture_id, function_point_ids[], variant, repeat, task_id, expected: pass|fail|blocked, verdict_status, run_status, attribution_category?, matched: boolean, evidence_refs[], cost: {brain_calls, tokens, cost_usd, seconds} }[]` |
| `metrics` | object | 是 | 见 `design.md` §8 指标定义 |
| `gates` | `[{ metric, operator: >=|<=|==, threshold, actual, passed }]` | 是 | 门禁判定 |
| `environment` | `{ base_url, commit?, reset_ref? }` | 是 | 环境记录 |
| `baseline_ref` | string | 否 | 基线报告路径/ID |

---

## 6. CLI 端点详细

### 6.1 `aitest task start`

```
aitest task start --bundle <path> [--config <aitest.yaml>] [--autonomy L1|L2|L3]
                  [--out <task-dir>] [--dry-run] [--fail-on fail|blocked|unverified] [--json]
```

- 请求：`bundle` 为 §5.1 `InputBundle`（YAML/JSON）；`--autonomy` 覆盖任务自主级别（不得高于 bundle 声明）；`--dry-run` 只做输入归一、缺口计算与静态校验，不调用 Brain、不执行。
- 响应（`data`）：`{ task_id, task_dir, state, gaps, blockers, artifacts, next_action: "continue"|"confirm"|"input"|"none" }`。
- 门禁：输入缺失必需字段 → `CONFIG_MISSING_INPUT`，exit 3；任务默认停在 `AWAITING_CONFIRMATION`（L1）或 `COMPLETED`（L2/L3 无写操作）；阻塞返回 `BLOCKED`。
- `--dry-run` 成功返回 `state: "INTAKEN"`。
- `--fail-on`：见 §2.3；任务 `COMPLETED` 但命中指定 verdict 时退出码 3（不改变任务状态与报告）。

### 6.2 `aitest task status`

```
aitest task status <task_id> [--json]
```

- 响应（`data`）：`{ task_id, state, status_reason, autonomy, gates, approvals, budgets, blockers, artifacts, next_action }`。

### 6.3 `aitest task resume`

```
aitest task resume <task_id> [--fail-on fail|blocked|unverified] [--json]
```

- 行为：获取任务锁 → 校验 checkpoint 与产物哈希 → 从 `last_safe_state` 继续；若缺失/不匹配则报 `CONFIG/schema_invalid` 并保留现场。
- 响应同 `task start`；`AWAITING_CONFIRMATION` 时返回待确认项。

### 6.4 `aitest task confirm`

```
aitest task confirm <task_id> --scope plan|cases|write
                      [--case <case_id>...] [--all]
                      [--accept-migration]
                      [--approval-ref <ref>] --by <name> [--note <text>] [--json]
```

- `--scope plan`：记录计划审批（`aitest/plan-approval@1`，Schema 见 `schemas/v1/plan-approval.schema.json`）：
  `{ schema: "aitest/plan-approval@1", task_id, plan_id, plan_hash, approved_by, approved_at, scope: "plan", note? }`；`plan_hash` = `sha256(canonical(test-plan.yaml))`；产物变化后旧审批失效（哈希不匹配 → `confirmation_hash_mismatch`）。
- `--scope cases`：对 `--case` 指定用例（或 `--all`）调用既有确认逻辑（`aitest/case-confirmation@1`），哈希绑定文件与解析语义（含 v1 扩展字段，Q7）；`--by` 必填，不得代填。确认复用既有 `confirmCase`，以 `<task_id>__<case_id>` 作为文件名命名空间键，写入 `cases/confirmations/<task_id>__<case_id>.json` 与 `cases/confirmed/<task_id>__<case_id>.yaml`（见 §7）。
  - 可选 `--accept-migration`（仅 `--scope cases` 生效；`--scope plan|write` 忽略）：仅对带 `migration` 标记的迁移草稿（`case migrate` 产物）生效；与既有 `aitest case confirm --accept-migration` 的迁移门禁保持一致，非迁移用例传入该参数无效果。
  - 未提供 `--accept-migration` 时：迁移草稿不自动接受——L2/L3 低风险只读用例的自动确认路径不自动放行迁移草稿，迁移草稿转为人工待确认（任务停留 `AWAITING_CONFIRMATION`，`pending_approvals` 含该用例）；显式执行 `task confirm --scope cases` 返回 `CONFIG`（`reason_code=validation_failed`，退出码 `1`）。
  - 显式提供 `--accept-migration` 时：接受迁移草稿，并在确认记录的 `migration` 对象中记录 `accepted_by`（取 `--by`）与 `accepted_at`（UTC ISO-8601，与 `confirmed_at` 同刻）；`migration` 其余既有字段（`schema`、`status`、`generated_at`、`generated_by`、`source_file`、`source_sha256`）原样保留。

- `--scope write`：记录写范围审批（`aitest/write-approval@1`，Schema 见 `schemas/v1/write-approval.schema.json`）。字段与生成规则（唯一口径，Q8）：
  - 必填字段：`{ schema: "aitest/write-approval@1", task_id, capability_ids[], scopes[], environment, approval_ref, approved_by, approved_at, irreversible: boolean, write_policy_hash, note? }`；
  - `capability_ids` = 本次选择的写用例/写测试点涉及的写能力 ID 并集（`--case` 指定时取这些用例；`--all` 时取 `TestPlan.strategy.phases` 中 `write_sandbox` 阶段测试点声明的写能力；为空 → `USAGE`）；
  - `scopes` = 上述能力 `scope` 的去重集合；`environment` = 当前任务目标环境 id；
  - `approval_ref` = `--approval-ref` 显式值；未传时取 `InputBundle.execution.write_policy.approval_ref`；两者皆空 → `CONFIG_MISSING_INPUT/input_missing_approval_ref`；
  - `irreversible` = 所选能力中存在 `irreversible=true`（仍须 `write_policy.allow_irreversible=true` 才放行）；
  - `write_policy_hash` = 生效 `write_policy` 的规范化 sha256（审批与策略绑定，策略变更后旧审批失效）；
  - 前置：`project.yaml` 的 `write_policy.status` 必须为 `approved`，否则返回 `BLOCKED/no_write_auth`（CLI 不能修改写策略）；
  - `--by` 必填，不得代填。
- 响应（`data`）：`{ task_id, approval_type, confirmation_refs[], approval: <记录路径或内联>, state, next_action }`。
- 错误：`--by` 为空 → `USAGE`；用例哈希/计划哈希/写策略哈希不匹配 → `CONFIG/confirmation_hash_mismatch`；未到确认阶段或所选非写用例 → `USAGE`；未显式接受迁移草稿 → `CONFIG/validation_failed`；写策略未 approved → `BLOCKED/no_write_auth`；缺 `approval_ref` → `CONFIG_MISSING_INPUT/input_missing_approval_ref`。

### 6.5 `aitest task cancel`

```
aitest task cancel <task_id> [--reason <text>] [--json]
```

- 行为：停止后续阶段；若已进入写阶段，执行清理账本并记录残留；写审计；状态置 `CANCELLED`。
- 响应：`{ task_id, state: "CANCELLED", cleanup: { attempted, ok, residue[] } }`。

### 6.6 `aitest task list`

```
aitest task list [--status <TaskState>] [--limit 20] [--cursor <opaque>] [--sort created_at:desc|created_at:asc]
```

- 分页：`limit` 默认 20，范围 1–200；`cursor` 为上一页末条 `(created_at, task_id)` 的 base64；响应 `{ items: [{task_id, state, goal, created_at, updated_at, autonomy}], next_cursor: string|null }`。

### 6.7 `aitest task report` / `aitest task export`

```
aitest task report <task_id> [--format markdown|json] [--json]
aitest task export <task_id> --format json|markdown|xmind|xlsx|bug|custom --out <path> [--template <path>] [--json]
```

- 固定五件套产物在任务结束时必须齐全：`01-test-plan`、`02-cases`、`03-run-results`、`04-evidence-pack`、`05-delivery-report`。
- 导出器协议：`Exporter` 接口 `{ id, formats, export(bundle: DeliveryBundle, options): Promise<{ files: string[] }> }`；`DeliveryBundle` 只读、已脱敏；导出失败不得删除内核产物。

### 6.8 `aitest brain check`

```
aitest brain check [--smoke] [--json]
```

- 无 `--smoke`：仅校验配置、凭据引用可解析、prompt 文件存在；`backend=multica-agent` 且 `agent_id` 为空时返回 `CONFIG_MISSING_INPUT/brain_config_missing`；返回 `BrainBackendInfo`（`agent_id` 可为 `null`）+ `reachable: null`。
- `--smoke`：发送最小 `understand` 请求（`context` 为空夹具），校验响应对齐 Schema；不写入项目知识；返回 `{ backend, model, agent_id, prompt_version, contract_version, instructions_generic: true, schema_check: { passed, errors[] }, reachable: boolean, latency_ms }`。
- 不得输出/打印令牌。

### 6.9 `aitest knowledge ...`

```
aitest knowledge status [--json]
aitest knowledge verify [--id <recipe_id|page_id|lesson_id>] [--base-url <url>] [--json]
aitest knowledge import-legacy [--dry-run] [--json]
```

- `status`：返回四类文件是否存在、条目数、过期/陈旧标记；`list` 语义合并于此，支持 `--limit/--cursor`。
- `verify`：核验版本与运行时可达性；返回 `{ verified[], stale[], failed[] }`。
- `import-legacy`：幂等导入 v0.6.0 `knowledge/<type>/*.json` 到 `knowledge/v1`，以源文件哈希去重；不删除旧文件；返回 `{ imported, updated, skipped, errors[] }`。

### 6.10 `aitest eval run`

```
aitest eval run --suite <dir> --variant clean|seeded|mixed [--repeat 1] [--config <aitest.yaml>]
                [--out <dir>] [--baseline <report.json>] [--json]
```

- 输入：评估套件目录遵循 P0-2 约定（`suite.json` + 夹具）；本工具只消费 `fixtures/*.yaml` 中的 `function_point` 映射（见 `design.md` §8）。
- 行为：对每个夹具执行 `task start`（可重复 N 次），汇总 `verdicts` 与人工标注 ground truth，计算 §8 指标与门禁。
- 响应（`data`）：`EvaluationReport` 路径与摘要；任一硬门禁失败 → exit 3（`BLOCKED/gate_failed`），报告仍落盘。

---

## 7. 项目工作区与目录契约（v1 增量）

```text
<project>/
├── project.yaml                     # v0.6.0 保持不动（aitest/project@1）
├── aitest.yaml                      # 新增 v1 配置（aitest/config@1），可选；缺省用默认值
├── inputs/<bundle_id>/              # InputBundle 归一产物（材料原文/抽取文本）
├── tasks/<task_id>/
│   ├── task.json                    # aitest/task@1（当前状态）
│   ├── checkpoint.json              # 断点与产物哈希
│   ├── input-bundle.yaml            # 归一后的 InputBundle
│   ├── system-model.json            # aitest/system-model@1
│   ├── test-plan.yaml               # aitest/test-plan@1
│   ├── cases/draft/*.yaml           # 生成的用例草稿
│   ├── brain/calls/                 # 每次 Brain 调用的 request/response/meta（脱敏）
│   ├── approvals/                   # plan/write 审批记录
│   ├── validation/                  # 静态校验报告
│   ├── runs/<run_id>/               # 复用 v0.6.0 运行目录结构（result.json/report.md/audit/…）
│   ├── verdicts/<case_id>.json      # aitest/verdict@1
│   ├── evidence/                    # 汇总证据（复用 evidence.pack）
│   └── delivery/                    # 固定五件套 + metrics.json
├── knowledge/v1/                    # 新增轻量知识（profile/map/recipes/lessons/index）
├── knowledge/<type>/                # v0.6.0 旧知识库保持不动
├── cases/                           # 既有用例目录；确认记录写入 cases/confirmations/
│   ├── confirmations/               # aitest/case-confirmation@1 记录；任务级确认使用 <task_id>__<case_id>.json
│   └── confirmed/                   # 确认后的用例副本；任务级确认使用 <task_id>__<case_id>.yaml
└── iterations/<YYYY-MM>/runs/       # 既有运行目录保持不动
```

任务级确认命名空间（v1 约定）：

- 任务级确认（`aitest task confirm --scope cases` 与 L2/L3 自动确认）复用既有 `confirmCase`，以 `<task_id>__<case_id>` 作为**文件名命名空间键**（不是实体 ID；`case_id` 仍为用例自身 ID，`task_id` 为任务 ID，两者格式符合 §0.2 的 ID 规则）：确认记录写入 `cases/confirmations/<task_id>__<case_id>.json`，确认副本写入 `cases/confirmed/<task_id>__<case_id>.yaml`；同一项目下跨任务同 `case_id` 互不覆盖，任务执行路径按 `task_id` 命名空间校验确认与副本。
- 该命名空间仅用于隔离文件名约定，不改变 `aitest/case-confirmation@1` 确认记录的既有结构与语义（任务级附加信息仅以可选字段加法出现，不破坏既有校验）；确认记录中的 `case_id` 仍是用例自身 ID。
- 既有 `case` 命令（`aitest case confirm` 等）默认行为不变：不传命名空间时继续使用 `cases/confirmations/<case_id>.json` 与 `cases/confirmed/<case_id>.yaml`，输出与既有确认记录不变。

`aitest.yaml`（`aitest/config@1`）：

```yaml
schema: aitest/config@1
brain:
  backend: mock                   # multica-agent | http | mock；默认 mock（离线/测试安全默认）
  agent_id: null                  # 仅 backend=multica-agent 时必填（部署方配置，例如示例中的 agent id；内核默认 null，不固化）
  base_url: null                  # 仅 backend=http 时必填，例如 http://127.0.0.1:8080
  token_ref: null                 # 仅 backend=http 时必填；只允许 env:/file: 引用
  model: null                     # 覆盖默认模型；null 用后端默认
  prompt_version: brain.v1
  timeout_ms: 120000
  max_attempts: 3
  budget:
    max_calls_per_task: 12
    max_tokens_per_task: 200000
    max_cost_usd_per_task: 5
    cost_per_1k_tokens_usd: null
orchestrator:
  autonomy_default: L1
  retry: { brain_attempts: 3, step_retries: 1, case_retries: 0 }
  budgets: { max_seconds_per_task: 3600, max_cases: 50, max_pages: 50, max_writes: 10 }
  gates:
    expected_source_coverage: 1.0
    expected_coverage: 1.0
    evidence_completeness: 0.95
knowledge:
  dir: knowledge/v1
  verify_on_use: true
  stale_after_days: 30
delivery:
  formats: [json, markdown]
  language: zh-CN
```

- `aitest.yaml` 由 `task start` 在缺失时惰性写入默认值；未知字段忽略并警告。**默认配置不包含任何具体 agent id / 地址 / 模型名**（Q19）；使用真实 Brain 时由部署方在 `aitest.yaml` 显式配置 `backend=multica-agent` + `agent_id`（或 `backend=http` + `base_url` + `token_ref`），缺失分别报 `CONFIG_MISSING_INPUT/brain_config_missing`。
- `config.schema.json` 的条件约束：`backend=multica-agent` → `agent_id` 必填且非空；`backend=http` → `base_url`、`token_ref` 必填且 `token_ref` 为 `env:`/`file:` 引用；`backend=mock` 不要求。配置中的凭据只允许 `env:`/`file:` 引用，加载时校验，明文直接拒绝（`CONFIG`）。
- 配置 Schema 见 `schemas/v1/config.schema.json`。

---

## 8. 原因码与门禁码速查（穷尽清单，单一 registry，Q4）

> 本表是 `reason_code` 的**唯一穷尽清单**；P1 在 `src/contracts/errorRegistry.ts` 落为常量表，单测断言「正文/代码引用的 reason_code ⊆ 本表」且「本表 ⊆ §2.2 code 的典型 reason_code 或判定 reason」；新增 reason_code 必须先改本表并升契约修订。`code` 集合见 §2.2；`BLOCKED` 等 code 的 `reason_code` 只能取本表值。

| 类别 | 码（`reason_code`） |
|---|---|
| 通用/参数 | `invalid_argument`、`task_not_found`、`task_locked`、`validation_failed`、`schema_invalid`、`checkpoint_mismatch`、`internal_error`、`unrecoverable_io`、`browser_unavailable` |
| 输入 | `input_missing_target`、`input_missing_goal`、`credentials_missing`、`input_missing_approval_ref`、`brain_config_missing`、`material_unreadable`、`material_unsupported`、`material_truncated`、`untrusted_material_too_large` |
| 模型 | `model_missing_required_section`、`model_missing_source`、`model_unknown_ref`、`model_duplicate_id`、`model_invalid` |
| 计划 | `plan_uncovered_acceptance_criterion`、`plan_missing_oracle`、`plan_invalid_ref`、`plan_write_out_of_phase`、`plan_incomplete` |
| 用例静态 | `case_schema_invalid`、`case_action_unsupported`、`case_expected_item_without_source`、`case_expected_item_uncovered`、`case_empty_assertion`、`case_unknown_test_point`、`case_write_not_allowed`、`case_capability_unknown`、`case_static_invalid` |
| 确认 | `confirmation_required`、`confirmation_hash_mismatch`、`write_approval_required` |
| 判定 | `all_expected_items_verified`、`assertion_failed`、`step_failed`、`expected_item_uncovered`、`expected_item_manual_missing`、`evidence_insufficient`、`capability_missing`、`blocked_environment`、`blocked_data`、`blocked_tool`、`blocked_irreversible`、`write_not_authorized`、`dual_channel_conflict`、`manual_review_required`、`human_override` |
| 写授权 | `no_write_auth`、`write_scope`、`irreversible_not_allowed`、`out_of_phase_write`、`data_missing_account` |
| Brain | `invalid_request`、`backend_unreachable`、`token_missing`、`token_rejected`、`request_timeout`、`too_many_requests`、`json_parse_failed`、`schema_violation`、`missing_source`、`unknown_ref`、`missing_binding`、`instruction_echo`、`refused`、`brain_invalid_after_retries`、`brain_calls_exceeded`、`token_budget_exceeded`、`cost_budget_exceeded` |
| 任务/编排 | `gate_failed`、`budget_exceeded`、`time_budget_exceeded`、`case_budget_exceeded`、`write_budget_exceeded`、`triage_failed`（warning，不作为错误码）、`internal_error` |
| 知识 | `knowledge_stale`、`knowledge_version_mismatch`、`recipe_invalid`、`knowledge_not_found` |
| 评估 | `suite_schema_invalid`、`gate_failed` |

> 说明：`BRAIN_REQUEST_INVALID` 的典型 `reason_code` 为 `invalid_request`（§2.2/§4.5）；`FAILED` 仅使用 `internal_error`/`unrecoverable_io`；用例断言失败属于 `Verdict.reason_code`（`assertion_failed`/`step_failed`），不是 `ErrorCode`。`Gap.code`（如 `missing_ui_design`、`missing_api_doc`）属于输入缺口词汇，不属于 `reason_code` registry，单独在 `InputBundle.gaps[].code` 中定义，不参与错误判定。

---

## 9. 兼容性矩阵

| 对象 | v0.6.0 | v1 契约 | 兼容策略 |
|---|---|---|---|
| `project.yaml` (`aitest/project@1`) | 既有读写 | 不修改 | v1 不加字段；新增配置进 `aitest.yaml` |
| `aitest/case@1` | 解析/执行/确认 | 加法扩展（可选字段） | 旧用例哈希不变；`case@2` 仍拒绝；v1 生成用例带扩展字段并进哈希 |
| `case-confirmation@1` | 哈希绑定 | 沿用 | 确认记录结构不变 |
| `RunResult`（result.json） | 既有字段 | 不改语义 | v1 仅增加新的任务层文档与 `Verdict`；既有 `case run` 输出不变 |
| `report.md` / `exportFiles` | 既有 | 复用 | v1 任务报告新增，既有命令输出不变 |
| `knowledge/<type>/` | 既有知识库 | 不动 | 只读导入到 `knowledge/v1`（幂等） |
| CLI 既有命令 | 全部 | 不变 | 仅新增子命令与 `aitest.yaml` 惰性初始化 |
| 既有 777 单测 | 全绿 | 必须全绿 | 改动仅限于加法（详见 `design.md` §6） |
| Node / 依赖 | Node ≥22；commander/yaml/playwright | 不新增运行时重依赖 | JSON Schema 校验器优先轻量自实现/现有依赖；若新增 dev/runtime 依赖须评审并保持 Windows 免安装 |
| Brain agent | 不存在 | 新增 `aitest-brain` | 指令通用；项目知识只进每次请求上下文 |

---

## 10. 契约示例

示例文件见 `examples/`，与本契约字段一一对应：

| 文件 | 内容 |
|---|---|
| `examples/brain-request-understand.json` | `BrainRequest`（understand）完整请求 |
| `examples/brain-response-understand.json` | `BrainResponse`（understand）完整响应 |
| `examples/input-bundle.example.yaml` | `InputBundle` 示例 |
| `examples/system-model.example.json` | `SystemModel` 示例（含页面身份证、导航图、字段、规则、冲突、未知） |
| `examples/test-plan.example.yaml` | `TestPlan` 示例 |
| `examples/test-case.example.yaml` | `TestCase` v1 示例（含来源、证据类型、证据计划） |
| `examples/verdict.example.json` | `Verdict` 示例（`blocked` + 证据门禁计算 + 环境归因；与 test-case 示例对齐，Q1/Q3） |
| `examples/knowledge-profile.example.yaml` | profile |
| `examples/knowledge-map.example.json` | map |
| `examples/knowledge-recipe.example.yaml` | recipe |
| `examples/knowledge-lessons.example.jsonl` | lessons |
| `examples/task-state.example.json` | `task.json` 示例 |
| `examples/config.example.yaml` | `aitest.yaml` 示例（`backend: mock` 默认 + 部署配置说明） |
| `examples/plan-approval.example.json` / `examples/write-approval.example.json` | 审批记录示例 |
| `examples/evaluation-report.example.json` | 评估报告示例 |
| `external-dependencies.md` | 外部依赖探测记录与缺口清单（附录，非规范 DTO） |

JSON Schema 位于 `schemas/v1/`（机器可读 DTO 的唯一规范实现；Q9 统一路径）：

| 文件 | Schema |
|---|---|
| `brain-request.schema.json` | `aitest/brain-request@1` |
| `brain-response.schema.json` | `aitest/brain-response@1` |
| `input-bundle.schema.json` | `aitest/input-bundle@1` |
| `system-model.schema.json` | `aitest/system-model@1` |
| `test-plan.schema.json` | `aitest/test-plan@1` |
| `test-case-v1.schema.json` | `aitest/case@1`（v1 扩展） |
| `verdict.schema.json` | `aitest/verdict@1` |
| `task-state.schema.json` | `aitest/task@1` |
| `knowledge-profile.schema.json` | `aitest/knowledge-profile@1` |
| `knowledge-map.schema.json` | `aitest/knowledge-map@1` |
| `knowledge-recipe.schema.json` | `aitest/knowledge-recipe@1` |
| `knowledge-lesson.schema.json` | `aitest/knowledge-lesson@1` |
| `evaluation-report.schema.json` | `aitest/evaluation-report@1` |
| `evaluation-fixture.schema.json` | `aitest/evaluation-fixture@1`（P0-2 评估夹具最小字段） |
| `config.schema.json` | `aitest/config@1`（`aitest.yaml`） |
| `plan-approval.schema.json` | `aitest/plan-approval@1` |
| `write-approval.schema.json` | `aitest/write-approval@1` |
| `cli-response.schema.json` | `aitest/cli-response@1` |
| `knowledge-index.schema.json` | `aitest/knowledge-index@1` |
| `knowledge-import.schema.json` | `aitest/knowledge-import@1` |

---

## 11. 契约冻结检查与变更记录

### 11.1 冻结检查清单

- [x] 端点：§1、§6、§7 全部列明，无 TBD。
- [x] DTO：§4、§5 与 `schemas/v1/*.schema.json` 一一对应，必填/默认值/枚举/单位齐全；DTO↔Schema↔示例一致性由 CI 契约测试校验（Q14）。
- [x] 错误码：§2.2 为 `code` 穷尽表，§8 为 `reason_code` 穷尽 registry，正文引用无缺失（Q4/Q5）。
- [x] 鉴权：§3、§4.5、§4.6 全部列明；写操作四点授权明确。
- [x] 兼容与回滚：§9 + `db-change.md` 给出迁移/回滚/兼容窗口。
- [x] 与父 issue R/I/A 一致：A1–A7 在 `design.md` §8 逐项落地。
- [x] G1 复审无必修项 + 拆解员记录放行（G1 复审通过；拆解员台账 D-012 记录放行并冻结为 `contract-v1`，2026-12-25）。

### 11.2 变更记录

| 版本 | 时间（UTC） | 变更 | 影响任务 | 确认 |
|---|---|---|---|---|
| contract-v1 | 2026-12-25 | 首版：完整定义分层契约、Brain 请求/响应、核心 DTO、CLI 端点、错误码、鉴权、兼容与评估接口（交付 r1） | P1–P4 全部；P0-4 按 §4.6 实现适配器 | 待评审 |
| contract-v1 评审修订 1（r3） | 2026-12-25 | 处理 G1 返工 Q1–Q22：① Q1 证据门禁唯一公式 `evidence_gate@1` + `evidence_plan.items[]` + 示例重算；② Q2 `oracle.source_refs` 统一 `string[]`；③ Q3 `Attribution` 单一形状 + triage 仅 fail/blocked；④ Q4 补 `BRAIN_REQUEST_INVALID`、§8 穷尽 registry；⑤ Q5 `FAILED` 仅内部错误 + 任务退出码/`--fail-on`；⑥ Q6 Schema 凭据引用 `secretRef`；⑦ Q7 `parseExpectedItems` 兼容修改点 + 单测；⑧ Q8 审批 Schema/字段/CLI 映射统一；⑨ Q9 Schema 路径统一 `schemas/v1/`（含 Q15/Q21 文档修订）；⑩ Q10 探测记录（r2 已含，r3 保留）；⑪ Q11 新增 design §14 P0 验证底座方案；⑫ Q12 工作区文档落位更新；⑬ Q13 示例悬空引用修复；⑭ Q14 补 7 个 Schema + BrainResponse 按 task 必填 + CI 契约测试；⑮ Q16 lessons 不得作 ExpectedItem.source；⑯ Q17 legacyAdapter 规范化；⑰ Q18 design §11.3 拆分表与 L1/L2 判据；⑱ Q19 默认配置不固化 agent id（默认 `mock`）；⑳ Q20 术语清理 + check-generic 扩展；㉑ Q21 文档小不一致；㉒ Q22 权威源 §0.5 | P1–P4 全部；P0-4 按 §4.6；P0-2 按 design §14 | G1 复审通过；拆解员 D-012 冻结 |
| contract-v1 文档修订 1（rev 6） | 2026-12-25 | Q18 文档同步：§4.1 补充可选方法 `invokeSingleAttempt(request, options?)` 说明（单次尝试、不做内部重试；调用方在统一重试预算下编排重试，默认总尝试 3 次；未实现时回退 `invoke`）；不改变 `invoke` 语义、DTO 与 `contract-v1` 冻结语义 | P1–P4（实现侧已声明该可选方法，仅文档对齐） | 待拆解员核对（RE-1001-14） |
| contract-v1 文档修订 2（rev 7） | 2026-12-25 | Q17 文档同步：§6.4 `--scope cases` 补充可选 `--accept-migration`（仅对 `migration` 草稿生效；未提供时不自动接受，自动确认转人工待确认、显式确认返回 `CONFIG/validation_failed`；显式接受记录 `migration.accepted_by`/`migration.accepted_at`）；§7 补充任务级确认命名空间约定 `<task_id>__<case_id>`（文件名命名空间键，非实体 ID；`case-confirmation@1` 结构不变；既有 `case` 命令默认行为不变）；不改变 `contract-v1` 语义与冻结状态 | T6（AE-1890）及后续消费 task 确认的 P1–P4 任务（仅文档对齐） | 待拆解员核对（RE-1001-17） |
