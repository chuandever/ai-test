# aitest v1 API 契约（contract-v2）

| 项 | 值 |
|---|---|
| 契约版本 | `contract-v2`（现行 rev 9；baseline-v7 / D-117 已发布（2026-12-27）；基于 `contract-v1` 评审修订 1 / rev 7；rev 5 冻结后按 D-088/D-089 修订为 rev 6，rev 7 按 D-096/D-097 修订，rev 8 按 D-104/D-105/D-106 修订，rev 9 按 D-114/D-115 修订，不升 `contract-v3`） |
| 状态 | 已发布（baseline-v7，D-117，2026-12-27；代码评审员 G1 独立复审 pass，RE-1001-40 验收通过）；`contract-v1`（D-012）只读留档，本版本不改变未涉及条款 |
| 文档修订 | rev 9（2026-12-27）：失败步骤证据存在判定、零账本写闭环指标口径与 `expect_rejection` 失败报告口径修订（D-114/D-115）——§5.4.2 规则 7 写用例能力步骤 `data` 存在判定改为「绑定步骤已执行（`status ∈ {passed, failed}`，非 `blocked`；`readback.skipped=true` 视为跳过）且 `readback`/`assertions` 非空非占位」，**不再要求 `status=passed`**；`expect_rejection` 步骤的 `data`/`api` 按同规则判定（`api` 判定与 `readback` 字段形状不变）；`evidence_gate@1` 计数/公式、`required` 计数与「未执行/跳过/空观测判缺失」不变；§5.4.3 `expect_rejection` 失败报告口径（不新增 ErrorCode/reason_code，仍步骤级 `EXPECTED_REJECTION_NOT_MET`）：失败时 `error.message` 与 assertion `actual` 区分失败原因（状态不在期望集合 / 状态命中但 `body_contains` 未命中 / 其他 4xx/5xx 不符），状态命中但 `body_contains` 未命中须写明「HTTP 状态符合期望、响应体未包含 `<body_contains>`」并附响应体摘要/预览，triage 上下文 `failed_steps[]` 含 `error`/assertions/`readback`（含 `expect_rejection` 判定与响应体预览）；§6.10 零账本 `write_success_rate` 成功口径改为「已执行且 `completed=true`、含 `expect_rejection` 步骤、`ledger_totals.writes === 0`、`post_cleanup_total >= 1` 且全部 `post_cleanup_readback[]` 条目已执行且有有效观测（`result ∈ {passed, failed}`、非 `blocked`、`readback.skipped !== true`、`readback`/`assertions` 非空非占位）」，回读断言 `passed`/`failed` 不单独决定零账本闭环成功；`write-closure.readback` 四字段公式与 D-057/A1 clean 判据（`post_cleanup_total >= 1` 且 `post_cleanup_passed === post_cleanup_total`）不变；不新增 ErrorCode/reason_code、无 Schema 字段变更；§0.3/§9/§11 版本、兼容与变更记录；`db-change.md` 无变更保持 rev 4。rev 8（2026-12-27）：P2-6 三轮取证口径修订（D-104/D-105/D-106）——§5.4.2 规则 3/7 澄清 `EvidenceRef` 相对路径按项目目录解析、judge 调用须传 `projectDir`（R3-3；不新增字段/错误码），规则 7 旁注指向写用例证据放置生成约束；§5.4.3 G4 与 `compileWriteCase` 统一校验边界新增两条写用例静态校验：① `evidence_plan.items[]` 不得以 `step_id` 引用位于任一 `expect_rejection` 步骤之后的主步骤（`required=true/false` 均禁止，R3-1）；② `cleanup.steps[]` 必须至少包含 1 个只读能力回读步骤（`action: seed_data` 且能力 `effect=read`，R3-2）；违反 → `case_static_invalid`（设计重试一次后 `BLOCKED/case_static_invalid`）；`evidence_gate@1` 公式、§5.4.2 规则 1/7、`write_success_rate` 与 `post_cleanup_*` 口径不变，seeded 与 clean 均须 `evidence_completeness >= 0.95`；不新增 ErrorCode/reason_code、无 Schema 字段变更；§0.3/§9/§11 版本、兼容与变更记录；`db-change.md` 无变更保持 rev 4。rev 7（2026-12-27）：P2-6 二轮取证口径修订（D-096/D-097）——§4.4.2/§4.4.3/§5.4.3 只读批次能力表达与动作字段边界（`capability`/`input`/`handle`/`expect_rejection`/`idempotency_key` 仅允许写用例能力步骤 `seed_data`/`cleanup_data`；只读动作不得携带；`http_get` 等动作必填字段由 G4 前置校验并进入既有设计重试）；§5.4.2 规则 3/7 写用例能力步骤证据门禁口径落实（`seed`/`query`/`cleanup` 的 `api`/`data` 存在判定）与 G4↔`evidenceGate` 共用动作→证据类型映射（`data` 绑定 `http_get`、`dom`/`file` 绑定能力步骤 → G4 `case_static_invalid`）；不新增 ErrorCode/reason_code；无 Schema 字段变更；§0.3/§9/§11 版本、兼容与变更记录；`db-change.md` 无变更保持 rev 4。rev 6（2026-12-27）：P2-6 取证缺陷口径修订（D-088/D-089）——§4.4.2/§4.4.3 plan/design 能力上下文明细（项目能力结构化条目、能力步骤契约注入、design 不依赖 `untrusted_materials`）与 plan/design 相位一致性不变量；§5.4.1 项目能力条目结构化字段；§5.4.3 句柄模板唯一口径 `${<handle>.result.<JSON 字段路径>}`、能力步骤 `expect` 单对象与允许键、G4 与 `compileWriteCase` 统一校验边界（拒绝 `json` 数组/`assertions`/未知键且不静默忽略、输入键/必填、模板、cleanup 引用与重复）；不新增 ErrorCode/reason_code；§0.3/§11 版本与变更记录；`db-change.md` 无变更（保持 rev 4）；G1 返工 Q60–Q62（§9 修订兼容/回滚行、§4.4.2 非写阶段归一表述、§11 同步）。rev 5（2026-12-27）：baseline-v3 / D-079 修订（§6.10 夹具 `write_approval` 扩展授权写用例确认的条件与守卫、多 repeat 覆盖/完整率门禁按轮取最差轮）；rev 4（2026-12-26）：G1 收尾复审 Q22–Q25 修订（写闭环指标成功条件排除 pending 条目、零条目要求非空清理回读、§2.3/§15.8 默认取消残留文字统一、idle 取消记录 cancellation、文档小同步）；rev 3：G1 复审 Q16–Q21 修订（默认取消 residue>0→BLOCKED、清理阶段失败继续、B1/B5 用 tag 过滤与 `cleanup.readback`、`write_success_rate` 写闭环口径、`cleanup_steps[]` 预检与未登记句柄 query skip、`task.json.cleanup` 字段统一、`--resumable` 终态拒绝）；rev 2：G1 返工 Q1–Q15 修订（cleanup 独立阶段与 always_run、expect_rejection 句柄/清理语义、cancel 默认与 `--resumable` 组合与退出码、checkpoint 写阶段检查点、写闭环指标口径、blocked:tool code、closure 计数公式、write-plans/cancel-request Schema 纳入 24 Schema、B1 无句柄回读、--all 能力并集、旧审批环境兼容、勘误与新 Schema/示例）；rev 1 为初版 P2 增量（基于 v1 rev 7 合并，v1 历史变更见 §11.2） |
| 日期 | 2026-12-27 |
| 作者 | 契约与架构设计 |
| 设计基线 | 根 AE-1877 / RE-1001 baseline-v2（D-062、D-063）；baseline-v3（D-079，2026-12-27）；rev 6 依据 D-088/D-089（2026-12-27，baseline-v4 已由 D-092 发布）；rev 7 依据 D-096/D-097（2026-12-27，baseline-v5 已由 D-100 发布）；rev 8 依据 D-104/D-105/D-106（2026-12-27，baseline-v6 已由 D-108 发布）；rev 9 依据 D-114/D-115（2026-12-27，baseline-v7 已由 D-117 发布）；rev 9 实核基线 `agent/feature/ae-1877` @ `2f023f4220a182fd45b04e94b7327a43bdafb388`（PR #25 合并，D-112；AE-1975 round4 证据包 sha256 `51184a14d4e76bd2650cfc2f067a405594f4ac941b3435b10864de11168137fe`）；rev 8 实核基线 `agent/feature/ae-1877` @ `321097e60587fdc358c76f859071895e52bf8909`（PR #24 合并，D-102；AE-1975 round3 证据包 sha256 `ddc8c648bd5699894df20416df8786e10fb67fd3f9a3084d591a6db986a2e41a`）；rev 7 实核基线 `agent/feature/ae-1877` @ `7b80f391fa726c72db34d875dd44e97819fec444`（PR #23 合并，D-094；AE-1975 round2 证据包 sha256 `c5f22ba338c559e68f2ab2df094a47669607e0c3b5315d0e0510e03364824964`）；源码基线 `github.com/chuandever/ai-test` `agent/feature/ae-1921` @ `4a2831a182ed4190935e8d8f02d302f7aa2a02cf`（PR #16）；rev 6 实核基线 `agent/feature/ae-1877` @ `d3ab500f95bcaae11ca30dc832f0a6dd0bd55f1f`（PR #22）；`contract-v1` @ rev 7 |
| 适用范围 | `aitest v1` P2 编码与验收（写用例/写阶段清理恢复/写闭环评估；rev 7 补只读批次能力表达、G4 动作/证据绑定校验与写用例证据门禁；rev 8 收紧写用例证据放置与清理回读生成边界并澄清 judge 证据路径口径；rev 9 修订失败步骤证据存在判定、零账本写闭环指标口径与 expect_rejection 失败报告口径）；P1 全部语义保持不变 |
| 配套文件 | `design.md`（contract-v2 增量 §15）、`db-change.md`（contract-v2 增量 §9）、`schemas/v1/*.schema.json`、`examples/*`、`docs/contracts/contract-v2/`（冻结后归档） |

**结论先行**

1. `aitest v1` 保持**本地 CLI + 项目工作区文件**形态，不新增常驻 HTTP 服务、不引入数据库/原生模块；对外契约由三类组成：**CLI 命令**、**项目工作区文件 Schema**、**Brain 适配器边界**。
2. Brain 对外契约冻结为 `BrainRequest` / `BrainResponse`（`aitest/brain-request@1`、`aitest/brain-response@1`）与 `BrainAdapter` 接口；`aitest-brain` agent（`d26cdc67-4caf-403b-a3fc-8b1f45957212`）的 Multica 内部调用方式由 P0-4 封装在适配器内，**不改变本契约**。
3. 判定与执行解耦：既有 `RunResult`（执行事实）不改语义；新增独立 `Verdict`（判定结论，`aitest/verdict@1`），`pass` 必须同时满足"断言通过 + 证据门禁通过 + 全部 machine 预期项已核验"，证据不足只能 `blocked` / `unverified`，不得假通过。
4. 用例格式沿用 `aitest/case@1`，v1 只做**可选字段扩展**（来源、证据类型、证据计划、清理等），不升 `case@2`，以兼容既有 777 个单测与全部存量用例。
5. 端点、DTO、错误码、鉴权四类均无 TBD；唯一外部不确定项（Multica 侧 agent 调用方式）被隔离在 `BrainTransport` 之后，不影响上述四类。
6. **P2 增量（contract-v2）**：写用例（`write: true`/`phase: 2`）通过预留动作 `seed_data`/`cleanup_data` 声明项目写能力步骤（§5.4.3），由确定性编译器一对一编译为 `WritePlan` 经 `applyRunner` 执行；生产 CLI/评估入口注入 `writePlanFor` 并管理写会话生命周期；写阶段取消采用协作式 `cancel.request.json` + `--resumable`（走既有 `BLOCKED` 可恢复状态，`CANCELLED` 仍为终态）；写清理账本与写闭环证据新增 `aitest/cleanup-ledger@1` / `aitest/write-closure@1`；**不新增 ErrorCode/reason_code**；旧用例 `case_hash` 与只读语义不变。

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
- `contract-v2` 为 P2 增量版本（写用例编译、写阶段清理/恢复、写夹具）；新建任务 `task.json.version.contract_version = "contract-v2"`，旧任务（`contract-v1`）仍被接受；`CONTRACT_VERSION` 常量在 contract-v2 冻结后置 `contract-v2`。
- `contract-v2` rev 6（D-088/D-089）属**口径澄清、能力上下文加法与校验边界收紧**：不改变 v1/v2 既有字段语义、不新增 ErrorCode/reason_code、不升 `contract-v3`；波及字段/行为变化统一列在 §11.2 与 README §2.3/§3。
- `contract-v2` rev 7（D-096/D-097）属**只读批次能力表达澄清、G4 动作/证据绑定校验与写用例证据门禁口径落实**：不新增 ErrorCode/reason_code、无 Schema 字段变更、不升 `contract-v3`、不改变 v1 只读动作语义与 `case_hash`；仅收紧非法生成/手写用例的 G4 语义校验并落实 §5.4.2 规则 7；波及行为、兼容与回滚统一列在 §9、§11.2 与 README §2.3/§3/§4。
- `contract-v2` rev 8（D-104/D-105/D-106）属**写用例证据放置与清理回读生成边界收紧、judge 证据路径口径澄清**：不升 `contract-v3`、不新增 ErrorCode/reason_code、无 Schema 字段变更；`evidence_gate@1` 公式、§5.4.2 规则 1/7、`write_success_rate` 与 `post_cleanup_*` 口径不变；仅收紧写用例生成/手写静态边界并澄清 `EvidenceRef` 相对路径按项目目录解析（judge 调用须传 `projectDir`）；兼容与回滚见 §9、§11.2 与 README §2.3/§3。
- `contract-v2` rev 9（D-114/D-115）属**失败步骤证据存在判定、零账本写闭环指标口径与 `expect_rejection` 失败报告口径修订**：不升 `contract-v3`、不新增 ErrorCode/reason_code、无 Schema 字段变更；`evidence_gate@1` 计数/公式、`required` 计数与「未执行/跳过/空观测判缺失」不放宽；D-057/A1 clean 证据全 passed 判据不变；有账本条目 `write_success_rate` 口径不变；`write-closure.readback` 四字段公式不变；兼容与回滚见 §9、§11.2 与 README §2.3/§3。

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
| 定义方 | 契约与架构设计负责 `contract-v2` 语义；需求/范围以拆解员维护的 baseline-v2（D-062/D-063）为准；实现方不得自行改契约 |
| 权威源与优先级 | **`api-contract.md` 为唯一语义权威源**；`schemas/v1/*.schema.json` 为 DTO 的机器可读规范实现，与 `api-contract.md` 字段级约束逐项对应；`examples/*` 为**非规范**测试夹具（仅用于验证理解与 CI 校验）。`design.md`、`db-change.md`、`external-dependencies.md` 为解释性文档，与 `api-contract.md`/Schema 冲突时以 `api-contract.md` 为准并修正解释文档。`api-contract.md` 与 Schema 冲突时：语义以 `api-contract.md` 为准，同时必须同步修 Schema；修改前不得擅自定义第三套口径 |
| 冻结时点 | G1 独立评审无必修项 → 需求分析拆解员在根 issue 决策台账记录放行 → `contract-v2` 冻结（`contract-v1` 已于 D-012 冻结）；冻结前修订以「评审修订 N/草案 rev N」记录在 §11.2；冻结后任何字段/语义变化升 `contract-v3` 并列出受影响任务 |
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
| `CANCELLED` | `0` | 默认取消完成且清理无残留（`residue==0`）；输出取消原因；默认取消 `residue>0` 走 `BLOCKED`（exit 3） |
| `CREATED` / `INTAKEN`（`--dry-run`） | `0` | 仅 `task start --dry-run` |

`task cancel` 响应状态退出码（`state` 为响应字段，不新增 TaskState；`CANCEL_REQUESTED` 不写入 `task.json.state`）：

| 响应 `state` | 退出码 | 说明 |
|---|---|---|
| `CANCELLED` | `0` | 默认取消完成且清理无残留（`residue==0`）；`task.json.state=CANCELLED`；默认取消 `residue>0` → `BLOCKED` + `blocked_irreversible`（exit 3） |
| `BLOCKED` | `3` | 取消收口为阻塞：`--resumable` 清理完成（`blocked:tool`）或残留阻塞；默认取消且 `residue>0`（`blocked_irreversible`）；`task.json.state=BLOCKED` |
| `CANCEL_REQUESTED` | `3` | 活动执行器持有任务锁，取消请求已写入 `cancel.request.json`，等待执行器在步骤边界收口；`task.json.state` 保持当前状态 |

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

输入 `context`：`system_model`（完整）、`task_goal`、`scope`、`acceptance_criteria`、`budgets`（上限）、`capability_table`（内置能力 + 项目能力结构化条目，项目能力条目字段见 §5.4.1）、`capability_guidance`（能力步骤契约与相位规则，见下）、`execution_guidance`（`{ execution_mode, write_allowed, rule }`）、`coverage_targets`（可选，未给由 Brain 提出）、`risk_scale`（`1..5`）。

输出 `output`：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `test_plan` | `TestPlan`（§5.3） | 是 | 完整测试计划 |
| `questions` | `QuestionV1[]` | 是 | 可为空 |
| `gaps` | `Gap[]` | 是 | 计划缺口 |

不变量：每条验收标准至少被 1 个测试点覆盖，或在 `scope.out_of_scope[]` 给出理由；每个测试点有 `method`、`priority`、`risk_score`(`1..25`)、`oracle.source_refs`（≥1）；所有引用 ID 必须存在于输入模型/验收标准；能力需求必须取自 `capability_table`；`write_sandbox` 阶段**仅**包含 `needs_write=true` 测试点，非写阶段**仅**包含 `needs_write=false` 测试点，`needs_write=true` 仅在 `execution_mode` 允许写时规划。

`planBuilder` 确定性相位归一与 `planValidator` 校验（rev 6）：Brain 将 `needs_write=false` 测试点放入 `write_sandbox` → 归一移入只读阶段（`readonly`）；`needs_write=true` 位于任一非写阶段（`readonly`/`api_data`/`visual_a11y`）且 `execution_mode` 允许写 → 归一移入 `write_sandbox`；不允许写却出现 `needs_write=true` → 不移动，由既有计划校验报错（写阶段限制既有错误码，不新增码）供 Brain 带 `metadata.validation_errors` 重试；`planValidator` 校验归一后不变量（`write_sandbox` 仅含 `needs_write=true`、非写阶段仅含 `needs_write=false`、`needs_write=true` 仅出现在执行模式允许写时）。

**能力步骤契约（plan 的 `capability_guidance`/`execution_guidance` 与 design 的 `capability_guidance`/`constraints` 必含规则；同步注入）**

- `capability_table`：项目 `capabilities/*.yaml` 派生条目必须结构化提供 `capability`、`available`、`summary`、`effect`、`reversible`、`scope`、`inputs`（字段名/类型/必填/默认/说明）、`readback` 摘要（是否声明回读及路径/期望状态/字段路径）、`cleanup`/`restore` 摘要（是否声明、动作方法/路径、是否带回读）；全部从项目能力文件派生，内核不得硬编码项目名/字段名/路径（项目能力条目字段见 §5.4.1）。
- 能力步骤规则（与 §5.4.3 一致；其中「只读能力步骤」仅指写用例能力步骤中 `effect=read` 的 `seed_data`（运行期 `query`，含 `cleanup.steps[]` 回读），**不是**只读动作 `http_get`/`expect_*` 等）：只读能力步骤 `expect` 仅允许**单个断言对象**，允许键 `status`/`path`/`request`/`json_path`/`equals`/`exists`/`contains`/`ui`/`same_as`（不支持 `json` 数组或 `assertions` 数组）；写能力步骤不得声明 `expect`；`input` 键必须属于该能力 `inputs` 且必填输入（无 `default`）齐全；句柄模板唯一规范写法 `${<handle>.result.<JSON 字段路径>}`（不支持 `${<handle>.<字段>}` 简写）；`cleanup_data` 只能引用已声明句柄（含 `expect_rejection` 条件句柄），恢复类（`restore`）先于删除类（`cleanup`）声明；`expect_rejection` 仅用于写能力步骤且 `status` 为 400–499 非空数组、`body_contains` 为非空字符串。
- 相位规则：`execution_mode=readonly` 不得规划 `needs_write=true` 测试点或 `write_sandbox` 阶段；`write_sandbox` 测试点的 `capability_requirements` 应列全该测试点写用例将使用的项目写能力（非阻塞提示；写审批 `--all` 仍取并集，§6.4）。
- **只读能力表达与字段边界（rev 7）**：项目只读能力出现在 `capability_requirements` 中时仅表示计划/能力可见性；非写批次（`readonly`/`api_data`/`visual_a11y`）的 design 仍使用只读动作表达读能力（如 `http_get` + `path`/`url` + `expect`），不得生成能力步骤（`seed_data`/`cleanup_data`），也不得给只读动作附加 `capability`/`input`/`handle`/`expect_rejection`/`idempotency_key`；能力步骤契约仅适用于写批次（`write_sandbox`）。
- 上述字段与规则为上下文加法/说明澄清：不改变 §4.4.2 既有必填字段与不变量；`planBuilder.buildPlanContext` 的 `capability_guidance` 与 `execution_guidance` 同步承载这些规则。

#### 4.4.3 `design`

输入 `context`：`system_model`、`test_plan`、`selected_test_points`（本轮设计的测试点）、`case_schema`（`aitest/case@1` + v1 扩展的 JSON Schema）、`capability_table`（同 §4.4.2；项目能力含结构化 `inputs`/`readback`/`cleanup`/`restore` 摘要）、`capability_guidance`（同 §4.4.2 的能力步骤契约 + 相位规则）、`data_plan`、`constraints`（`{ phase, read_only, write_allowed }` + 相位规则）、`action_reference`（按批次允许动作集）。`design` 请求的 `untrusted_materials` 可为空（0 项）；上述工具规则必须全部来自 `capability_table`/`capability_guidance`/`constraints`/`case_schema`，不得依赖未注入的 `untrusted_materials`。

输出 `output`：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `cases` | `TestCaseV1[]`（§5.4） | 是 | 可直接落为 YAML 的用例（`schema: aitest/case@1` + v1 可选字段） |
| `coverage_map` | `[{ test_point_id, case_ids[] }]` | 是 | 覆盖映射；必须覆盖 `selected_test_points` |
| `questions` | `QuestionV1[]` | 是 | 可为空 |
| `gaps` | `Gap[]` | 是 | 可为空 |

不变量：用例符合 §5.4；`test_point_ids` 存在；每个 `expected_items[]` 含 `source` 与 `evidence_type[]`；每个 machine 预期项被至少一个步骤的断言/回读 `covers`；每个步骤 `action` 在允许动作表中；写用例（`write: true` / `phase: 2`）只能由 `needs_write=true` 的测试点产生；无空断言；ID 全局唯一；只读阶段禁止 `write`/`phase: 2` 用例；`coverage_map` 必须覆盖本轮 `selected_test_points`。

**相位分批与 `case_schema` 口径（rev 6）**

- design 按 `strategy.phases` 分批：`write_sandbox` 批次的 `selected_test_points` **仅**包含 `needs_write=true` 测试点，非写批次**仅**包含 `needs_write=false` 测试点；`coverage_map` 必须覆盖该批次 `selected_test_points`；写批次 `case_schema` 仅放开写能力动作（`seed_data`/`cleanup_data`），只读批次保持只读动作集，不得因相位混入只读测试点而生成非法动作。
- `case_schema.steps[].input.description` 必须写明唯一句柄模板写法 `${<handle>.result.<JSON 字段路径>}`（例 `${article.result.article.slug}`），不得写成 `${<handle>.<path>}` 或 `${<handle>.<字段>}`；`expect` 描述与能力步骤契约一致（单对象、允许键集合、写步骤禁止）。
- 能力步骤契约与 §4.4.2 共用（`capability_guidance`/`constraints` 同步注入）；`design` 仅依据本次注入的 `capability_table`/`capability_guidance`/`constraints`/`case_schema` 生成用例，不假设存在 `untrusted_materials`。

**只读批次能力表达与动作字段边界（rev 7）**

- 只读批次（`readonly`/`api_data`/`visual_a11y`）表达项目读能力一律使用只读动作：如 `http_get` 必须声明 `path` 或 `url`（取 `system_model`/接口契约/需求材料中的真实路径，内核不得硬编码项目名/接口路径），并配 `expect` 断言；不得把读能力生成为能力步骤（`seed_data`/`cleanup_data`），也不得给只读动作附加 `capability`/`input`/`handle`/`expect_rejection`/`idempotency_key`（这五个字段仅允许写用例能力步骤，G4 检出即 `case_static_invalid`）。
- 计划侧（`plan`）`capability_requirements` 含读能力时，只读批次仍按只读动作生成；能力步骤契约（`capability_table`/`capability_guidance`）仅适用于写批次（`write_sandbox`），不得因读能力出现在计划中而把只读批次改写为能力步骤或给只读动作附加能力字段。
- `context.capability_guidance`/`constraints`/`action_reference` 必须同步上述字段边界、动作必填字段（至少 `http_get` 需 `path` 或 `url`）与 §5.4.2 规则 7 的动作→证据类型映射；生成的非法用例在 G4 拦截并进入既有设计重试（一次），重试耗尽 `BLOCKED/case_static_invalid`，不得拖到 auto-confirm `loadCaseFile` 才报 `validation_failed`。
- 不变量补充：每个步骤的字段集合符合上述边界；`http_get` 有 `path` 或 `url`；`evidence_plan.items[]` 的证据类型与绑定步骤动作兼容（§5.4.2 规则 7）。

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
- `source.kind="legacy_import"`：由 `design/legacyAdapter.ts` 在进入 G4 前规范化——① 若当前计划无对应测试点，追加合成测试点 `tp-legacy-<case_id>`（`kind=exploratory`、`method=scenario`、`oracle` 由原 `expected_items` 摘要生成）；② `plan_id` = 当前 `plan_id`（无计划时创建 `plan-legacy`）；`test_point_ids=["tp-legacy-<case_id>"]`；③ `source={kind:"legacy_import", source_file, source_sha256}`；④ 缺失的 `expected_items[].source` 补 `{kind:"legacy_case", ref:"legacy_case:<case_id>#<item_id>"}`；`evidence_type` 按断言推导，与 §5.4.2 规则 7 共享同一份动作→允许证据类型映射：DOM 观察/交互断言（`expect_*`、`goto`/`login`/`click*`/`fill`/`select`/`choose`/`hover`/`press`/`auth_prompt`/`interact`）→ `dom`；`assert_*` 数据断言（含 `assert_json`）→ `data`；`expect_response`/`http_get`/`http_request`/`wait_for_response` → `api`；`expect_file`/`expect_document`/`download` → `file`；`screenshot` → `screenshot`；`criterion=manual` → `manual`（D-099 选项 A：所有 `source.kind` 一致，不设 `legacy_import` 来源作用域例外）；⑤ 缺失的 `evidence_plan` 按机器预期项逐项合成 `required:true` 证据项（绑定到覆盖步骤）+ 失败截图 `required:false`。适配器输出必须通过 v1 Schema 与 G4；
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
| `evidence_plan` | `{ items: [{ evidence_id, type: dom|api|data|screenshot|file|manual, step_id, expected_item_ids?: string[], purpose, required: boolean }], min_completeness: number }` | 是 | 证据计划；`items[]` 必填；`min_completeness` 默认 `0.95`；`required=true` 恒计入、`required=false` 仅运行状态为 `failed`/`blocked` 时计入（见 §5.4.2，Q1）；`items[].type` 与绑定步骤动作的兼容性见 §5.4.2 规则 7（rev 7） |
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

**P2 写阶段动作**：写用例（`write: true`/`phase: 2`）的 `steps[]`/`cleanup.steps[]` 使用 §5.4.3 的能力步骤（`seed_data`/`cleanup_data`），不得混入上述只读动作；只读用例不得使用 `seed_data`/`cleanup_data`（G4 `case_write_not_allowed`）。

#### 5.4.1 能力注册表 v1 扩展（P2 启用）

能力表 `capability.table@v1` 在 v0.6.0 六项基础上追加；未实现或未启用能力在用例声明 `requires` 时执行前收口为 `blocked:tool / capability_missing:<code>`，不执行任何步骤：

| 能力 | 可用阶段 | 说明 | 对应新增动作 |
|---|---|---|---|
| `api_data_assert` | P2 | 接口/数据断言（JSONPath、状态码、字段/集合） | `http_request`、`assert_json`、`assert_data` |
| `data_prepare_cleanup` | P2（contract-v2 已启用） | 数据准备与清理：写用例经 `seed_data`/`cleanup_data` 调用项目 `capabilities/` 中的能力（§5.4.3）；仅写阶段可用 | `seed_data`、`cleanup_data` |
| `complex_interaction` | P2 | 复杂交互（拖拽/键盘序列/多步上下文） | `interact` |
| `visual_compare` | P2 | 视觉回归/截图对比 | `expect_visual` |
| `a11y_check` | P2 | 可访问性检查 | `expect_a11y` |
| `self_heal` | P2 | 仅修改测试资产（选择器/配方）的自愈 | 不新增动作；执行器行为 |
| `cell_series_read` / `icon_segment_read` | 已有 | 保持 | 既有 |
| `cross_source_compare` / `temporal_compare` / `trend_compare` / `export_read` | 保持 `available:false` 或按 P2 实现后置 `true` | 不得虚报可用 | 既有 |

> 能力表是唯一事实源；`design` 时 Brain 只能引用表中能力；执行前按表对账。

**项目能力并入能力表（contract-v2 / rev 6）**：`capability.table@v1` 视图 = 内置能力 + `<project>/capabilities/*.yaml` 中定义通过校验的项目能力。内置能力条目保持 `{ capability, available, summary }`；项目能力条目为结构化对象：`{ capability, available, summary, effect, reversible, scope, inputs, readback, cleanup, restore }`，其中：

| 字段 | 类型 | 必填（项目能力） | 说明 |
|---|---|---|---|
| `capability` | string | 是 | 能力 ID（不得与内置能力名冲突；冲突视为加载错误，不进入表） |
| `available` | boolean | 是 | 能力定义无问题为 `true`；表达工具是否支持/能力定义是否可执行（写授权与写审批由 §7/§6.4/执行前对账另行判定） |
| `summary` | string | 是 | `title` 与 `description` 摘要 |
| `effect` | `read` \| `write` \| `destructive` | 是 | 能力效果 |
| `reversible` | `cleanup` \| `restore` \| `none` | 是 | 可逆性 |
| `scope` | string | 是 | 能力作用域 |
| `inputs` | object | 是 | 输入声明映射（无输入为 `{}`）：`{ [name]: { type: `string`\|`number`\|`boolean`\|`object`\|`array`, required: boolean, default?: unknown, description?: string } }`；字段名即允许输入键，`required=true` 且无 `default` 为必填输入 |
| `readback` | object | 是 | 回读摘要 `{ declared: boolean, path?: string, status?: number, json_path?: string }`：`declared`=能力是否声明 `readback`；`path` 取 `readback.request.path` 或 `readback.path`；`status`/`json_path` 取回读断言对应值；缺省字段省略 |
| `cleanup` | object | 是 | 清理摘要 `{ declared: boolean, method?: string, path?: string, readback: boolean }`：`declared`=能力是否声明 `cleanup`；`method`/`path` 取 `cleanup.request`；`readback`=是否声明 `cleanup.readback` |
| `restore` | object | 是 | 恢复摘要，形状同 `cleanup`（`declared`=能力是否声明 `restore`） |

项目能力条目字段全部从项目 `capabilities/*.yaml` 派生，内核不得硬编码项目名/字段名/路径；`available=false` 的能力仍展示上述结构化字段但不得被 `test_point.capability_requirements`/`capability_claims` 作为可用能力引用。写用例在 `capability_claims`（不是 `requires`）中声明其实际调用的项目能力 ID；`requires` 保持只接受内置 6 项用例能力。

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
   - 其绑定步骤在本次运行中已执行（未被阻塞/跳过且结果含有效观测；写用例清理/回读步骤的「已声明未登记句柄 skip」（`readback.skipped=true`）视为跳过，不计 present）；
   - `type` 与绑定步骤动作兼容（动作→允许证据类型映射见第 7 条，G4 与 `evidenceGate` 共用同一映射；不兼容的只读用例在 G4 即报 `case_static_invalid`，不依赖运行时判缺失）；
   - 按 `type` 存在对应证据且可定位：`dom`→DOM 类动作的步骤读值/断言记录（`StepResult.assertions`/`readback` 非空非占位）；`api`→接口响应引用/请求状态（只读动作按 `result.json`/`network.jsonl` 响应引用；写能力步骤按第 7 条）；`data`→数据断言/回读记录（只读 `assert_*` 动作；写能力步骤按第 7 条）；`screenshot`/`file`→`EvidenceRef` 指向的文件存在且哈希匹配（若记录 `sha256`）（`EvidenceRef` 相对路径按**项目目录**解析、与 CLI 进程 cwd 无关；judge 调用须传 `projectDir`，rev 8 澄清）；`manual`→有效 `manual_evidence`；
   - 证据文件存在但被判定为空/仅占位（如 `""`、`***` 全脱敏）不计为 present；写能力步骤 `readback`/`assertions` 为空或仅占位同样不计 present。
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
7. **动作→证据类型映射与写用例能力步骤证据（contract-v2 补充，公式不变；rev 7 明确）**：

   **动作→允许证据类型（单一映射源，G4 `CaseStaticGate` 与 `evidenceGate` 共用；不新增 ErrorCode/reason_code、不改 Schema 字段）**

   | 绑定步骤动作（用例 `action` / 运行 `StepResult.action`） | 允许的证据类型 | 不允许（G4 `case_static_invalid`） |
   |---|---|---|
   | 写用例能力步骤 `seed_data`/`cleanup_data`（运行期 `seed`/`query`/`cleanup`，含 `expect_rejection` 步骤） | `data` / `api` / `screenshot` / `manual` | `dom` / `file` |
   | 只读接口动作 `http_get` / `http_request` / `expect_response` / `wait_for_response` | `api`（`screenshot` 按既有绑定规则：`action=screenshot` 或步骤 `evidence.types` 含 `screenshot`） | `data` / `dom` / `file`（如 `data` 绑定 `http_get`） |
   | 只读数据断言 `assert_*`（`assert_data` / `assert_json` / `assert_data_distinct` / `assert_series_order` / `assert_row_pattern` / `assert_rows_in_set` / `assert_row_set`） | `data`（`screenshot` 按既有绑定规则） | `dom` / `api` / `file` |
   | 只读 DOM/会话/交互动作：`expect_visible` / `expect_text` / `expect_value` / `expect_count` / `expect_url` / `expect_no_request` / `expect_visual` / `expect_a11y` 与 `goto` / `login` / `click` / `click_link` / `fill` / `select` / `choose` / `hover` / `press` / `auth_prompt` / `interact` | `dom`（`screenshot` 按既有绑定规则） | `data` / `api` / `file` |
   | 文件动作 `expect_file` / `expect_document` / `download` | `file` | `dom` / `data` / `api` |
   | 截图动作 `screenshot` 或步骤 `evidence.types` 含 `screenshot` | `screenshot` | — |
   | 任意已绑定步骤（人工确认） | `manual`（仅绑定 `criterion=manual` 预期项；生成用例不得设 `required:true`，既有规则保持） | — |

   - **只读动作口径不变**：上述只读动作分类即 v1 既有口径（`http_get`/`http_request`/`expect_response`/`wait_for_response` → `api`；`assert_*` → `data`；DOM 类动作 → `dom`；`screenshot`/`file`/`manual` 按既有）；只读动作的断言/执行语义与 `case_hash` 不变；仅新增 G4 前置兼容性校验——不兼容的生成用例由设计重试改写（例如 `data` 绑定 `http_get` 改为 `api` 或拆出 `assert_*` 步骤），不得放行到 verdict 恒缺失。`assert_json`（P2 动作）纳入本映射为 `data`，实现时同步补入 `DATA_STEP_ACTIONS`；`legacy_import` 归一输出按本映射（`assert_*` 覆盖的预期项 `evidence_type` 与合成 `evidence_plan.items[].type` 为 `data`），历史/在途 `legacy_import` 归一用例需重新导入（D-099，影响面限历史/临时任务，P2 未发布）。
   - **写用例能力步骤证据存在判定（rev 7；rev 9 修订 `data` 存在判定）**：写用例 `evidence_plan.items[]` 的 `type` 只允许 `data`/`api`/`screenshot`/`manual`，绑定步骤为 `steps[]` 或 `cleanup.steps[]` 的步骤 ID；绑定步骤 `RunResult.action` 为 `seed`/`query`/`cleanup`（含 `expect_rejection` 步骤）时：
     - `api` 存在 ⇔ 绑定步骤已执行（`status ∈ {passed, failed}`，非 `blocked`；清理/回读 `readback.skipped=true` 的未登记句柄步骤视为跳过）且 `readback` 取到请求状态：`seed`/`query` 为 `readback.request.status`（数值）；`expect_rejection` 步骤为 `readback.request.status` 或 `readback.expect_rejection.status`（数值）；`cleanup` 为 `readback.status`（清理/恢复请求 HTTP 状态，非 `null`）；缺状态字段 → 缺失（判定不变）；
     - `data` 存在 ⇔ 绑定步骤已执行（`status ∈ {passed, failed}`，非 `blocked`；`readback.skipped=true` 视为跳过 → 缺失）且步骤 `readback`/`assertions` 非空且非占位（`""`/`***` 全脱敏不计）；**不再要求 `status=passed`**（失败断言的 `readback`/`assertions` 正是失败证据）；
     - `screenshot` 存在 ⇔ `EvidenceRef`（kind=screenshot）文件存在且哈希匹配（若记录）；`manual` 按既有；`dom`/`file` 绑定能力步骤 → G4 `case_static_invalid`（运行期防御性判缺失，不放宽）；
     - 未执行/被跳过/缺 `readback.request.status`（或 `cleanup` 无 `readback.status`）/`readback` 与 `assertions` 为空时仍判缺失（不得放宽）；
     - `expect_rejection` 步骤的 `data`/`api` 按同规则判定（失败步骤若有有效观测则 `data` 存在；未执行/跳过/空观测仍缺失）；匹配语义与 `readback` 字段形状不变。
   - **G4 与 `evidenceGate` 单源**：动作→允许证据类型映射必须由同一份常量表/函数提供（G4 `staticValidate` 与 `judge/evidenceGate` 共用，禁止各写一套）；G4 对 `evidence_plan.items[]` 的 `type` × 绑定步骤 `action` 做兼容性校验，不兼容统一 `case_static_invalid`（`path`/`code`/`message` 定位），按既有设计重试语义重试一次，重试耗尽 `BLOCKED/case_static_invalid`；`manual` 按既有规则豁免动作互斥；`screenshot`/`file` 既有绑定规则保持不变。
   - **写用例证据放置生成约束（rev 8 旁注，不改变规则 7 判定；G4/编译前置校验见 §5.4.3）**：写用例 `evidence_plan.items[]` 不得以 `step_id` 引用位于任一 `expect_rejection` 步骤之后的主步骤（按 `steps[]` 声明顺序；`required=true/false` 均禁止）。原因：seeded 下 `expect_rejection` 失败后主循环 break、后续主步骤不执行（§5.4.2 第 1 条失败/阻塞时所有 items 计入分母、规则 7 要求绑定步骤已执行且有有效观测〔rev 9〕），绑定其上的证据必然缺失并压低 `evidence_completeness`。证据项应绑定到：① `expect_rejection` 步骤自身（按规则 7 判定 `api`/`data`）；② 恒执行的 `cleanup.steps[]` 中步骤（含只读 `seed_data` 回读）；③ 位于所有 `expect_rejection` 步骤之前的主步骤。违反 → G4/`compileWriteCase` `case_static_invalid`（设计重试一次后 `BLOCKED/case_static_invalid`）。不采纳「seeded 未执行下游步骤的 required 证据不计入 completeness」：`evidence_gate@1` 公式与规则 1/7 不变，seeded 与 clean 均须满足 `evidence_completeness >= 0.95`。
   - 其余计数/绑定/阈值/比较口径与 v1 完全一致（第 1–6 条不变）。

#### 5.4.3 写用例能力步骤与编译口径（P2 增量，contract-v2）

写用例（`write: true` 或 `phase: 2`，且 `read_only: false`）在 P2 通过**项目写能力步骤**表达写调用：`steps[]` 只允许 `seed_data` 能力步骤，`cleanup.steps[]` 只允许 `cleanup_data` 句柄清理步骤与 `seed_data` 只读回读步骤。写用例由确定性编译器（不调用 Brain）一对一编译为 `WritePlan`，经 `applyRunner` 执行；只读用例动作集与语义保持不变。

**启用与适用范围**

- `capability.table@v1` 中 `data_prepare_cleanup` 在 P2 置 `available: true`，`seed_data` / `cleanup_data` 动作随之可被设计/静态校验接受，但**只允许出现在写用例**：只读用例包含 `seed_data` / `cleanup_data` 时 G4 报 `case_write_not_allowed`；只读阶段（`execution_mode: readonly`）执行写用例时预检收口 `out_of_phase_write`。
- 写用例的 `steps[]` / `cleanup.steps[]` 不得包含任何只读浏览动作（`goto` / `login` / `click*` / `fill` / `expect_*` / `http_get` / `screenshot` 等）或其它扩展动作（`http_request` / `assert_json` / `assert_data` / `interact` / `expect_visual` / `expect_a11y`）；出现即 G4 `case_static_invalid`。写用例的浏览器会话由执行器在打开写驱动时统一准备（访问 `environment.base_url`、按项目 `auth` 登录），无需在用例中声明登录步骤。
- 写用例的 `capability_claims[]` 声明其使用的项目写能力（沿用 §5.4 字段）：`requires` 仍只接受内置 6 项用例能力（不变）；项目能力 ID 一律写入 `capability_claims[].capability`（不再把 `data_prepare_cleanup` 写入 `requires` 或 `capability_claims`，该能力仅作为 `seed_data`/`cleanup_data` 动作门控，写审批 `capability_ids` 因而只包含项目能力 ID）。G4 要求：每个能力步骤引用的 `capability` 都已存在于能力表；`capability_claims` 必须覆盖其中 `effect` 为 `write`/`destructive` 的能力（只读能力步骤无需 claim，若声明则同校验）；`capability_claims[].available_at_design_time` 必须等于当前能力表可用性；未登记能力报 `case_capability_unknown`，声明与能力表不一致报 `case_static_invalid`。

**能力步骤字段（`steps[]` 与 `cleanup.steps[]` 共用）**

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 步骤 ID（`steps[]` 与 `cleanup.steps[]` 合并后全局唯一） |
| `action` | `seed_data` \| `cleanup_data` | 是 | `steps[]` 仅 `seed_data`；`cleanup.steps[]` 为 `cleanup_data`（清理句柄）或 `seed_data`（只读能力回读） |
| `capability` | string | 条件 | 项目 `<project>/capabilities/*.yaml` 中声明的能力 ID（`cleanup_data` 时可选，给出则必须等于被清理句柄的能力 ID）；能力 ID 不得与内置能力名冲突 |
| `input` | object | 否 | 能力输入（键必须属于能力 `inputs`，必填输入无 `default` 时必须提供且非空，`null`/空字符串视为缺失）；**唯一合法句柄字段模板**为 `${<handle>.result.<JSON 字段路径>}`（例 `${article.result.article.slug}`、`${article.result.article.id}`）；句柄上下文根暴露 `result`（写能力响应 JSON）、`input`、`before`（如有），**不支持** `${<handle>.<字段>}` 简写（如 `${article.slug}`、`${aw_created.slug}` 非法）；其余允许变量保持 `${run.id}`、`${run.short}`、`${env.id}`、`${env.base_url}`、`${project.id}`、`${project.name}`；禁止包含 `${secret:...}`（凭据只允许写在能力文件模板中）。注：能力文件模板（`request`/`before`/`readback`/`cleanup`/`restore`）顶层作用域为 `result`/`input`/`before`（如 `${result.article.slug}`、`${input.tag}`），与用例能力步骤的句柄模板写法不同 |
| `handle` | string | 条件 | 句柄名（`^[A-Za-z_][A-Za-z0-9_]*$`，全局唯一，不得为保留字 `input`/`result`/`before`/`run`/`env`/`project`）。**所有** `effect` 为 `write`/`destructive` 的写能力步骤（含 `expect_rejection`）在 `capability.reversible != none` 时必填（与 `applyRunner.preflight` 的 `handle_required` 一致）；`reversible == none` 时可选；只读能力步骤（`query`）禁止声明 `handle`；`cleanup_data` 必填且必须引用本计划已声明句柄（可引用 `expect_rejection` 步骤声明的**条件句柄**，见「cleanup 阶段」） |
| `expect` | object | 否 | 只读能力步骤（`query`）的断言，**仅允许单个断言对象**，允许键 `status`/`path`/`request`/`json_path`/`equals`/`exists`/`contains`/`ui`/`same_as`（语义同 v0.6.0 `parseCheckSpec`）；**不支持** `json` 数组或 `assertions` 数组，未知键一律 `case_static_invalid`（**不得静默忽略**）；省略时使用能力 `readback`；两者都无的只读能力步骤不能产生断言 → G4 `case_empty_assertion`。写能力步骤不得声明 `expect`（其断言固定为能力 `readback` + `postconditions`） |
| `expect_rejection` | `{ status: integer[], body_contains?: string }` | 否 | 仅写能力步骤可用；`status` 必须为非空数组且每项为 400–499；`body_contains` 匹配语义：对响应的 UTF-8 原始响应体全文做**大小写敏感**子串匹配，不截断、不做 JSON 解析/字段定位/大小写折叠（展示用 `preview` 不影响匹配）。声明后该步骤断言“写请求被拒绝”：授权/审计照常执行（审计 `action: write.expected_rejection`，不追加 `write.actions[]`）；响应状态命中 `status` 且（若给出）`body_contains` 命中 → 步骤 `passed`，**不登记句柄、不产生清理账本条目**；响应为 2xx：按正常写流程执行能力 `readback`/`postconditions`、登记句柄（若声明）并追加 `write.actions[]`，随后步骤 `failed`（错误码 `EXPECTED_REJECTION_NOT_MET`，断言/回读记录保留）；响应为 4xx/5xx 但状态或 `body_contains` 不符 → 步骤 `failed`（`EXPECTED_REJECTION_NOT_MET`），不登记句柄；**失败报告口径（rev 9）**：失败时步骤 `error.message` 与 assertion `actual` 必须明确区分失败原因——① 响应状态不在期望集合（含 2xx 接受）；② 状态命中期望但 `body_contains` 子串未命中；③ 其他 4xx/5xx 状态不符；状态命中但 `body_contains` 不命中时，`error.message` 与 assertion `actual` 须写明「HTTP 状态符合期望（HTTP <status>）、响应体未包含 `<body_contains>`」并附响应体摘要/预览（`readback.body_preview`，不影响脱敏）；2xx 接受分支须写明实际状态；triage 上下文 `failed_steps[]` 须包含失败步骤的 `error` 消息、assertion（`expected`/`actual`/`passed`）与 `readback`/`expect_rejection` 判定结果（含响应体摘要），使 `body_contains` 不命中可被判为 `product_defect`（`src/judge/triage.ts` 上下文构造与 `applyRunner` 输出同口径，不改 `evidence_gate@1` 与 `Verdict` 判定规则；不新增 ErrorCode/reason_code，仍为步骤级 `EXPECTED_REJECTION_NOT_MET`）；匹配语义（UTF-8 原始响应体全文大小写敏感子串）与通过/失败判定、`readback.request.status`/`readback.expect_rejection.status` 证据字段形状不变 |
| `covers` | string[] | 否 | 本步骤断言覆盖的 `expected_items[].id`（沿用 §5.4 语义；`steps[]` 与 `cleanup.steps[]` 的步骤均可 `covers`） |
| `evidence` | `{ types: ("api"\|"data"\|"screenshot")[], on: "always"\|"failure" }` | 否 | 写/回读步骤证据策略；只读能力步骤默认 `{types:["data"], on:"failure"}`，写能力步骤默认 `{types:["data","api"], on:"failure"}`；`screenshot` 仅在能力声明 `evidence.screenshot: true` 或失败截图时产生 |
| `idempotency_key` | string | 否 | 模板字符串；模板变量规则同 `input`（唯一句柄写法 `${<handle>.result.<path>}` 与允许变量；不支持 `${<handle>.<字段>}` 简写），禁止包含 `${secret:...}`；非空时作为 `Idempotency-Key` 头传给写请求并写入 `write.actions[].idempotency_key` |
| `requirement_ids` / `knowledge_refs` | string[] | 否 | 沿用 §5.4 语义与校验 |

**写用例编译映射（唯一口径）**

编译输入：用例定义 + 项目 `loadCapabilities(project)` + 生效环境 + 生效 `write_policy`；输出：`WritePlan`（`read_only: false`）。**主步骤**按 `steps[]` 声明顺序映射为 `WritePlan.steps[]`；**清理阶段步骤**按 `cleanup.steps[]` 声明顺序映射为 `WritePlan.cleanup_steps[]`（独立清理阶段，见下）：

| 用例步骤 | 能力条件 | WritePlan 步骤 `action` | 说明 |
|---|---|---|---|
| `steps[].action=seed_data` | `effect=read` | `query` | `capability` + `input` + `expect`（或能力 `readback`）；`handle` 禁止 |
| `steps[].action=seed_data` | `effect=write`/`destructive`，无 `expect_rejection` | `seed` | `capability` + `input` + `handle`（`reversible != none` 时必填）+ `expect` 禁止；断言使用能力 `readback` |
| `steps[].action=seed_data` | `effect=write`/`destructive`，有 `expect_rejection` | `seed`（携带 `expect_rejection`） | `handle` 在 `reversible != none` 时必填（预期 4xx 时不登记，意外 2xx 时登记并走正常写回读/清理）；`expect` 禁止；映射到 `WritePlan.steps[]` |
| `cleanup.steps[].action=cleanup_data` | — | `cleanup` | 映射到 `WritePlan.cleanup_steps[]`；`handle` 必填并引用本计划已声明句柄（`steps[]`，含条件句柄）；可选 `capability` 必须等于该句柄能力 ID |
| `cleanup.steps[].action=seed_data` | `effect=read` | `query` | 映射到 `WritePlan.cleanup_steps[]`；清理后回读（如“不残留/已删除”断言）；`capability` + `input` + `expect`（或能力 `readback`）；`input` 只能引用 `${run.*}`/`${env.*}`/`${project.*}` 或**已登记**句柄的规范写法 `${<handle>.result.<path>}`（`expect_rejection` 预期 4xx 路径不登记句柄，回读须改用不依赖该句柄的只读能力查询，如按唯一标记过滤列表）；`expect` 形态与允许键同主步骤只读能力步骤 |
| `cleanup.steps[].action=seed_data` | `effect=write`/`destructive` | — | 编译错误 `case_static_invalid`（`cleanup` 中不得发起写） |

**`WritePlan.cleanup_steps[]` 与独立清理阶段（G1 返工 Q1）**

- 编译产物 `WritePlan` 新增可选字段 `cleanup_steps?: WritePlanStep[]`（加法；只含 `cleanup` 与 `query` 动作；`parseWritePlan`/`applyRunner` 兼容缺省）。`aitest apply run` 手写计划不声明该字段时行为不变（沿用 `steps[]` 内 `cleanup` 步骤的既有语义）。
- 执行顺序：`applyRunner` 先按顺序执行 `steps[]`（主步骤）；主循环因**任一步骤非 `passed`** 或**取消请求**而 break 后，**无条件进入清理阶段**依次执行 `cleanup_steps[]`（不被取消请求中断），最后执行既有 `teardownAll()`（清理 `cleanup_steps[]` 未覆盖的已打开句柄，如 `expect_rejection` 意外 2xx 登记的句柄或未显式清理的句柄）并 `revoke()`。预检失败（`preflight` 抛错，未发出任何写/查询）时不执行清理阶段。
- 清理阶段步骤语义：
  - `cleanup`（`cleanup_data`）：句柄已登记 → 执行能力 `cleanup`/`restore` 与回读；成功则移除打开句柄；失败 → 步骤 `blocked`、记入 `write.cleanup.records` 与清理账本残留（`residue=true`）。句柄**已声明但未登记**（`expect_rejection` 预期 4xx、或对应主步骤未执行/被取消）→ 步骤 `passed`（`readback: { handle, skipped: true, reason: "handle_not_registered" }`），不产生清理账本条目、不计 `post_cleanup_readback`。同一句柄在 `cleanup_steps[]` 中只允许出现一次 `cleanup` 步骤（重复 → 编译/预检错误）。
  - `query`（只读能力回读）：始终执行断言（`expect`/能力 `readback`）并记录到 `write-closure.cases[].post_cleanup_readback`（`step_id`、`capability`、`result`、`readback`、`assertions`）。若其 `input` 模板引用已声明但**未登记**句柄 → 与 `cleanup_data` 同口径 skip：步骤 `passed`（`readback: { skipped: true, reason: "handle_not_registered" }`），**不计入 `post_cleanup_readback` 与 `post_cleanup_total`**。断言失败 → 步骤 `failed`（若绑定 `covers` 预期项，则作为产品断言失败计入判定 → `fail`/`assertion_failed`，例如 B4「删除后仍展示」）；**不作为清理机制失败残留**（`residue` 仅由 `cleanup` 步骤失败/`teardownAll` 残留产生），但 D-057/A1 取证要求 `post_cleanup_total >= 1` 且 `post_cleanup_passed == post_cleanup_total`。
  - **清理阶段不被中断**：任一 `cleanup` 或 `query` 步骤非 `passed`（`blocked`/`failed`）后，**继续执行剩余全部清理步骤**（不 break）；全部完成后才 `teardownAll()`；最终状态按上述聚合（残留/cleanup 失败 → blocked；否则任一 failed → failed；否则 passed）。
  - 清理阶段任一 `cleanup` 步骤 `blocked` 或 `teardownAll` 残留 → `RunResult.status=blocked` + blocker `code=cleanup`（`category=irreversible`/`reason_code=blocked_irreversible`），优先于主步骤的 `failed`；否则主步骤或清理回读存在 `failed` → `RunResult.status=failed`；否则 `passed`。
  - 取消到达时主步骤停止、清理阶段仍完整执行；被中断写用例的 partial `RunResult` 记录 `status=blocked`、blocker `{ code: "blocked:tool", category: "tool", message: "写阶段取消：主步骤中止，清理阶段已执行" }`，落 `runs/<run_id>/result.json` 但不进入 `checkpoint.executed_cases` 与判定（见 §5.9.2 与 design §15.8）。

`WritePlan` 派生字段：

| 字段 | 取值 |
|---|---|
| `id` | `write-plan-<case_id>` |
| `title` | 用例 `title` |
| `read_only` | `false` |
| `environment` | 生效项目执行环境 id（解析规则见 §6.4 `--scope write` 的 `environment` 口径） |
| `scope` | 所有写能力（`steps[]` 中非只读能力）`scope` 唯一时取该值；不唯一时省略（按每步能力 `scope` 授权） |
| `approval_ref` | 项目 `write_policy.approval_ref` 非空时取该值；为空时省略（能力授权仍按项目策略与写审批执行） |
| `steps[]` | 主步骤映射结果（仅 `steps[]`） |
| `cleanup_steps[]` | 清理阶段映射结果（仅 `cleanup.steps[]`）；清理阶段总是执行 |

**编译时校验与失败语义**

- 引用不存在的 `capability`、必填 `input` 缺失、输入键未在能力 `inputs` 声明、只读能力步骤 `expect` 非单个对象或含允许键之外的键（含 `json` 数组/`assertions`/未知键，**不得静默忽略**）、`handle` 缺失/重名/`cleanup_data` 引用未声明句柄、保留字句柄、只读能力声明 `handle`、写能力声明 `expect`、**任何**写能力步骤（含 `expect_rejection`）在 `reversible != none` 时缺 `handle`、写能力缺 `readback`、`cleanup` 中写步骤、同一句柄重复 `cleanup_data`、步骤 ID 重复、模板引用未声明句柄或未知作用域、句柄模板不符合唯一写法 `${<handle>.result.<JSON 字段路径>}`（含 `${<handle>.<字段>}` 简写或无字段路径）、模板含 `${secret:...}`、写用例 `evidence_plan.items[]` 以 `step_id` 引用位于任一 `expect_rejection` 步骤之后的主步骤（`required=true/false` 均禁止）、写用例 `cleanup.steps[]` 缺少至少 1 个只读能力回读步骤（`action: seed_data` 且能力 `effect=read`） → 编译失败 `{ ok: false, errors[] }`，每个错误条目含 `path`/`code`/`message`。

**G4 与编译的统一校验边界（rev 6）**：G4 CaseStaticGate 对写用例（含只读能力回读步骤，含 `cleanup.steps[]` 中的只读能力步骤）与 `compileWriteCase` 预检必须执行同等校验：

| 校验项 | 规则 | 失败码 |
|---|---|---|
| 能力步骤输入 | `input` 键 ⊆ 能力 `inputs`；必填输入（`required=true` 且无 `default`）齐全且非空（`null`/空字符串视为缺失）；能力步骤引用的 `capability` 必须存在且能力定义有效 | `case_static_invalid`（能力未登记维持 `case_capability_unknown`） |
| 只读能力步骤 `expect` | 仅允许单个断言对象；键仅允许 `status`/`path`/`request`/`json_path`/`equals`/`exists`/`contains`/`ui`/`same_as`；`json` 数组、`assertions` 数组、未知键一律拒绝（不得静默忽略）；省略时使用能力 `readback`，两者皆无 → `case_empty_assertion` | `case_static_invalid`（无断言维持 `case_empty_assertion`） |
| 写能力步骤 `expect` | 写能力步骤（`effect=write/destructive`）声明 `expect` 拒绝 | `case_static_invalid` |
| `expect_rejection` | 仅写能力步骤；`status` 为 400–499 非空整数数组；`body_contains` 非空字符串；`cleanup.steps[]` 不得声明 | `case_static_invalid` |
| 模板引用 | 仅允许已声明句柄（含 `expect_rejection` 条件句柄）与 `${run.id}`/`${run.short}`/`${env.id}`/`${env.base_url}`/`${project.id}`/`${project.name}`；句柄字段模板必须符合 `${<handle>.result.<JSON 字段路径>}`；`input`/`expect`/`idempotency_key` 禁 `${secret:...}` | `case_static_invalid` |
| `cleanup_data` 引用 | 引用已声明句柄（含条件句柄）；同一句柄重复 `cleanup_data` 拒绝；`capability` 给出时必须等于被清理句柄能力 | `case_static_invalid` |
| 写用例证据放置（rev 8） | `evidence_plan.items[]` 不得以 `step_id` 引用位于任一 `expect_rejection` 步骤之后的主步骤（`steps[]` 声明顺序；`required=true/false` 均禁止）；允许绑定：`expect_rejection` 步骤自身、`cleanup.steps[]` 步骤（含只读 `seed_data` 回读）、位于所有 `expect_rejection` 步骤之前的主步骤 | `case_static_invalid` |
| 写用例清理回读（rev 8） | `cleanup.steps[]` 必须至少包含 1 个只读能力回读步骤：`action: seed_data` 且引用能力 `effect=read`（清理后回读/无残留断言） | `case_static_invalid` |

- 错误条目必须含 `path`/`code`/`message` 定位；能力未登记维持 `case_capability_unknown`、只读用例误用写动作维持 `case_write_not_allowed`、无断言维持 `case_empty_assertion`，其余上述新增校验统一 `case_static_invalid`；**不新增 ErrorCode/reason_code**。
- G4 失败按既有设计重试语义重试（`design` 阶段带 `metadata.validation_errors` 重试；引擎 G4 失败回 `DESIGNING` 再试一次）；重试耗尽收口 `BLOCKED/case_static_invalid`（`reason_code=case_static_invalid`；Brain 调用自身重试耗尽沿用既有 `brain_invalid_after_retries`），不新增码。
- `compileWriteCase` 预检执行同等校验，失败即 `case_static_invalid`（缺能力定义时 `capability_missing:<capability>`）且不打开写驱动、不发出任何写请求；运行期模板解析错误（如 `模板变量不存在`）保留为兜底，**不得成为首次拦截点**。
- 校验收紧仅限能力步骤/写用例，不改变其他 v1 用例对未知字段的默认语义（`additionalProperties: true`）。
- **rev 8 两条写用例校验**（证据放置、清理回读）→ `case_static_invalid`；按既有设计重试语义重试一次（`design` 阶段带 `metadata.validation_errors`；引擎 G4 失败回 `DESIGNING` 再试一次），重试耗尽收口 `BLOCKED/case_static_invalid`；`compileWriteCase` 预检同口径且不打开写驱动、不发写请求；不新增 ErrorCode/reason_code。仅收紧写用例生成/手写静态边界，不改变 `evidence_gate@1` 公式、§5.4.2 规则 1/7、`write_success_rate` 公式与 `post_cleanup_*` 口径。

**动作字段归属、动作必填与证据类型兼容（rev 7，G4 语义校验；无 Schema 字段变更）**

- **字段归属**：`capability`、`input`、`handle`、`expect_rejection`、`idempotency_key`（§5.4.3 能力步骤专属字段）**仅允许**出现在写用例能力步骤 `seed_data`/`cleanup_data`（本节及全文所称「只读能力步骤」仅指写用例中 `effect=read` 的 `seed_data` 回读步骤，不是只读动作）；其他任何动作（含 `http_get`/`http_request`/`goto`/`login`/`click*`/`fill`/`expect_*`/`assert_*`、`screenshot`/`download`/`expect_file`/`expect_document` 等只读动作）携带任一字段 → G4 `case_static_invalid`。`expect` 不属于专属字段：只读断言动作（如 `http_get`）与只读能力步骤均可声明，形态按本节与 v1 既有规则。`cleanup_data` 仍不得声明 `idempotency_key`（既有）；只读用例出现 `seed_data`/`cleanup_data` 仍按既有 `case_write_not_allowed`；`expect_rejection` 仅在写能力步骤合法（既有）。
- **动作必填字段前置校验**：G4 复用/对齐 `parseCaseDefinition`/`caseRunner` 的步骤级必填与类型校验（同一规则集），在 G4 拦截缺失必填字段的生成/手写用例；至少覆盖：

| 动作 | 必填/约束（G4 与 `parseCaseDefinition` 同口径） |
|---|---|
| `http_get` | `path` 或 `url` 至少一项非空（均空 → `case_static_invalid`） |
| `goto` | `path` 或 `url` |
| `click_link` | `text` |
| `click` | `selector` |
| `select` / `choose` | `selector`；`values` 为非空字符串数组且不得同时声明 `text`/`value`，或 `text`/`value` 至少一项 |
| `fill` | `selector`；`value` 字符串与 `value_ref` 凭据引用二选一 |
| `hover` | `selector` |
| `press` | `key`（Enter/Escape/Tab 或单个可打印字符） |
| `expect_visible` / `expect_text` / `expect_count` | `selector`；`expect_text` 需 `contains`/`equals`/`regex` 之一；`expect_count` 需 `equals`/`min`/`max` 之一 |
| `expect_value` | `selector` + `contains`/`equals`/`regex` 之一 |
| `expect_url` | `contains` 或 `equals` |
| `auth_prompt` | `username_selector`/`password_selector`/`submit_selector`/`username_ref`/`password_ref` 非空；凭据引用为 `env:`/`file:`；`expect_outcome` ∈ `success|failure|either` |
| `download` | `selector` 与 `url`/`path` 二选一；`max_bytes` ≥1（若声明） |
| `expect_file` / `expect_document` | `file_from` 或 `path`；`sha256` 为 64 位 hex（若声明）；`expect_document` 需 `contains`/`not_contains`/`json_path`/`table_selector` 之一且 `format` 合法 |
| 通用 | 步骤 `id` 非空且全局唯一、`action` 在允许动作集、`timeout_ms`≥0、`poll_interval`≥1、`option_timeout_ms`≥1（若声明） |

- **失败语义**：G4 校验失败统一 `case_static_invalid`；按既有设计重试语义进入设计重试（`design` 阶段带 `metadata.validation_errors` 重试；引擎 G4 失败回 `DESIGNING` 再试一次），重试耗尽收口 `BLOCKED/case_static_invalid`；不得拖到 auto-confirm 阶段 `loadCaseFile` 才以 `CONFIG/validation_failed` 阻塞。不新增 ErrorCode/reason_code；不改 v1 既有动作语义与 Schema 主版本（G4 语义校验为主）。
- **证据类型兼容（与 §5.4.2 规则 7 共用单源映射）**：G4 校验 `evidence_plan.items[]` 的 `type` 与绑定步骤动作兼容（映射与存在判定单一来源，G4 与 `evidenceGate` 共用，详见 §5.4.2 规则 7）；不兼容 → `case_static_invalid`（例如 `data` 绑定 `http_get`、`dom`/`file` 绑定写用例能力步骤）。设计重试应按规则改写证据绑定或拆分 `assert_*` 步骤；重试耗尽 `BLOCKED/case_static_invalid`。`compileWriteCase` 预检复用同一映射/校验函数的写用例部分，失败不打开写驱动、不发写请求。
- `WritePlan.cleanup_steps[]` 的 `parseWritePlan`/`applyRunner.preflight` 校验：动作白名单仅 `cleanup` 与 `query`；`cleanup` 必填 `handle` 且必须为 `steps[]` 已声明句柄、可选 `capability` 与之匹配、同一句柄不得重复；`query` 必填 `capability` 且 `effect=read`、须有 `expect` 或能力 `readback`、不得声明 `handle`；违反即 `CONFIG/validation_failed`（手写计划）或编译失败（生成计划）；未声明 `cleanup_steps` 的既有手写计划行为不变。
- 编译失败时执行器不打开写驱动、不发出任何写请求，写用例收口为预检阻塞 `RunResult.status=blocked`、`blocker.reason_code=case_static_invalid`（缺能力定义时 `capability_missing:<capability>`；只读阶段时 `out_of_phase_write`；无写审批时 `write_approval_required`）；判定按 §5.5 产出 `blocked`（`blocked_tool` / `capability_missing` / `write_not_authorized`），不得 `pass`。
- 编译成功的 `WritePlan` 快照落盘 `tasks/<task_id>/write-plans/<case_id>.yaml`（`applyRunner` 可直接加载的 WritePlan 结构），并在 `tasks/<task_id>/write-plans/manifest.json`（`aitest/write-plans@1`，Schema 见 §5.9.3）记录 `{ schema, task_id, plans: [{ case_id, path, sha256, compiled_at, capability_ids[], capability_hashes[] }] }`；`task.json.artifacts.write_plans_dir` 指向该目录。
- 编译是确定性纯函数：同一用例、同一能力定义、同一环境/策略产出同一 `WritePlan` 与同一 `sha256`；用例任何能力步骤字段变化都会改变 `caseDefinitionHash`（§5.4 兼容性要求），从而触发用例重新确认。

**写用例 `expected_items[]` 与 `evidence_plan` 口径**

- 写用例至少包含 1 个 `criterion=machine` 的 `expected_items[]`，且被能力步骤（`covers` 或 `step_ids`，含 `cleanup.steps[]` 中的只读回读步骤）覆盖；每个 machine 预期项至少绑定 1 个 `required=true` 证据项。
- 能力步骤绑定的证据项 `type` 只允许 `data`、`api`、`screenshot`、`manual`（`manual` 仅绑定 `criterion=manual` 预期项）；绑定 `dom`/`file` 到能力步骤 → G4 `case_static_invalid`。
- 证据放置（rev 8）：写用例 `evidence_plan.items[]` 不得以 `step_id` 引用位于任一 `expect_rejection` 步骤之后的主步骤（`required=true/false` 均禁止）；仅可绑定 `expect_rejection` 步骤自身、`cleanup.steps[]` 步骤（含只读 `seed_data` 回读）或位于所有 `expect_rejection` 步骤之前的主步骤；违反 → G4/`compileWriteCase` `case_static_invalid`（设计重试一次后 `BLOCKED/case_static_invalid`）。seeded 与 clean 均须 `evidence_completeness >= 0.95`，不设 expected-failure 例外。
- 证据存在判定（补充 §5.4.2，公式不变；rev 7 按 §5.4.2 规则 7；rev 9 修订 `data`）：`data` 当且仅当绑定步骤已执行（`status ∈ {passed, failed}`，非 `blocked`；未执行/跳过/`readback.skipped=true` 计缺失）且步骤 `readback`/`assertions` 非空非占位（不再要求 `status=passed`）；`api` 当且仅当绑定步骤已执行且 `readback` 取到请求状态（`seed`/`query` 为 `readback.request.status`；`expect_rejection` 为 `readback.request.status` 或 `readback.expect_rejection.status`；`cleanup` 为 `readback.status` 非 `null`）；`screenshot` 当且仅当 `EvidenceRef` 文件存在且哈希匹配（若记录）；`expect_rejection` 步骤的 `data`/`api` 按同规则判定。
- 写用例 `cleanup.steps[]` 必须非空且 `always_run: true`（沿用 §5.4 Schema/既有 G4），且必须至少包含 1 个只读能力回读步骤（`action: seed_data` 且能力 `effect=read`；rev 8，缺失 → G4/`compileWriteCase` `case_static_invalid`）；`cleanup.steps[]` 编译进 `WritePlan.cleanup_steps[]`，在独立清理阶段**总是执行**（主步骤失败/取消亦然）；其中只读回读步骤的断言与 `covers` 参与预期项覆盖与证据绑定；`dom`/`file` 绑定到清理回读步骤同属 `case_static_invalid`。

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
| `artifacts` | `{ input_bundle, system_model?, test_plan?, cases_dir?, verdicts_dir?, evidence_pack?, delivery_report?, metrics?, write_plans_dir?, write_closure? }` | 是 | 产物路径（contract-v2 新增可选 `write_plans_dir`/`write_closure`） |
| `blockers` | `Blocker[]` | 是 | 阻塞 |
| `checkpoint` | `{ last_safe_state, checkpoint_path, artifact_hashes: [{ path, sha256 }] }` | 否 | 断点 |
| `knowledge` | `{ hits: [], stale: [], updated: [] }` | 是 | 知识复用 |
| `cleanup` | `{ attempted: integer, ok: integer, residue: integer, pending: integer, residue_items: CleanupResidue[], readback: { entries_total: integer, entries_passed: integer, post_cleanup_total: integer, post_cleanup_passed: integer }, ledger_ref: string, at: date-time }` | 否 | contract-v2：最近一次写阶段清理/取消/恢复的聚合摘要，字段与 `write-closure.cleanup`/`readback` 及 `task cancel` 响应的 `cleanup_summary` **完全同形**（计数公式见 §5.9.2；`ledger_ref` 指向 `cleanup-ledger.json`） |
| `cancellation` | `{ requested_at: date-time, mode: "cancel"\|"resumable", reason?: string, resolved_at?: date-time, outcome?: "cancelled"\|"resumable_stop"\|"residue" }` | 否 | contract-v2：本次任务写阶段取消请求与收口结果（无取消不出现） |
| `version` | `{ tool_version, contract_version: "contract-v1"\|"contract-v2", prompt_version, model, backend }` | 是 | 版本；contract-v2 新建任务为 `contract-v2`，旧任务 `contract-v1` 仍合法 |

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

### 5.9 写清理账本、写闭环证据与写执行伴随文件（`aitest/cleanup-ledger@1` / `aitest/write-closure@1` / `aitest/write-plans@1` / `aitest/cancel-request@1`，P2 增量）

#### 5.9.1 清理账本 `tasks/<task_id>/cleanup-ledger.json`（`aitest/cleanup-ledger@1`）

任务级写清理账本快照；每次写用例结束、取消处理、恢复清理与任务结束时原子写入（临时文件 + rename）。文件根级字段：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema` | `"aitest/cleanup-ledger@1"` | 否 | P2 新增；旧文件缺省按 `aitest/cleanup-ledger@1` 解析（向后兼容） |
| `entries` | `CleanupLedgerEntry[]` | 是 | 每笔写/清理记录，见下表 |
| `residue` | `CleanupResidue[]` | 是 | 残留清单（`{ ledger_id, case_id, operation, target?, reason }`） |
| `totals` | `{ writes, cleaned, restored, applied, aborted, residue }` | 是 | 各计数为非负整数；`writes` 不含 aborted |

`CleanupLedgerEntry` 字段：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `ledger_id` | string | 是 | 账本条目 ID（任务内唯一） |
| `case_id` | string | 是 | 所属用例 ID |
| `step_id` | string | 否 | 对应写步骤 ID |
| `operation` | string | 是 | 能力 `operation` |
| `scope` | string | 否 | 能力 `scope` |
| `target` | string | 否 | 脱敏后的请求 URL |
| `before` | any | 是 | 写前原值（敏感值按 `***` 脱敏；无 `before` 时为 `null`） |
| `after` | any | 否 | 写后回读值（脱敏） |
| `readback` | `{ passed: boolean, values?: object, message?: string }` | 是 | 写后回读结果（`passed` 必须为真才可判写成功） |
| `cleanup` | `{ attempted: boolean, ok: boolean, kind: "cleanup"\|"restore", method?: string, url?: string, status?: number, message?: string, readback?: { passed: boolean, values?: object, message?: string } }` | 是 | 清理/恢复结果；`readback` 为 P2 新增（清理/恢复后的目标站回读结果） |
| `cleanup_required` | boolean | 否 | 是否需要清理/恢复（不可逆/无需清理为 `false`） |
| `status` | `"aborted"\|"applied"\|"cleaned"\|"restored"\|"residue"` | 是 | 终态 |
| `residue` | boolean | 是 | 是否残留 |
| `residue_reason` | string | 否 | 残留原因 |
| `error` | string | 否 | 写/回读错误摘要 |
| `at` | string | 是 | ISO-8601 |
| `cleanup_context` | object | 否 | 清理上下文 `{ capability, handle?, kind, input, result, before?, run? }`（用于中断后重建清理请求） |

#### 5.9.2 写闭环证据 `tasks/<task_id>/write-closure.json`（`aitest/write-closure@1`）

任务进入终态（`COMPLETED`/`CANCELLED`/`FAILED`）或可恢复写阶段停止（`BLOCKED` 且 `checkpoint.last_safe_state=EXECUTING`）时生成，供 A1 写闭环五件套与 D-057 cancel→清理→回读→resume 取证；`task.json.artifacts.write_closure` 指向该文件。写任务在执行阶段开始前写入 `checkpoint.last_safe_state=EXECUTING`（见 §6.3），因此首个写用例执行中取消后也会生成该文件。

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema` | `"aitest/write-closure@1"` | 是 | 固定 |
| `task_id` | string | 是 | 任务 ID |
| `generated_at` | string | 是 | ISO-8601 |
| `cases` | array | 是 | 每个执行过编译计划的写用例运行一项（含被取消中断的未完成运行）：`{ case_id, run_id, status: "passed"\|"failed"\|"blocked", completed: boolean, ledger_totals: { writes, cleaned, restored, applied, aborted, residue }, entries: [{ ledger_id, step_id?, operation, status, residue, cleanup: { attempted, ok, kind, method?, url?, status?, readback?: { passed, values?, message? } } }], post_cleanup_readback: [{ step_id, capability?, result: "passed"\|"failed"\|"blocked", readback?, assertions? }] }`；`completed=false` 表示该运行被取消中断（未进入 checkpoint/判定，`status="blocked"`），resume 重跑后以新 `run_id` 追加 `completed=true` 的新项，历史项保留 |
| `cleanup` | `{ attempted: integer, ok: integer, residue: integer, pending: integer }` | 是 | 全任务聚合计数（精确公式）：`attempted` = `entries[]` 中 `cleanup.attempted === true` 的条数；`ok` = `entries[]` 中 `cleanup.attempted === true && cleanup.ok === true` 的条数；`residue` = `entries[]` 中 `residue === true` 的条数（= `residue[]` 长度）；`pending` = `entries[]` 中 `cleanup_required !== false && status === "applied" && cleanup.attempted === false && residue === false` 的条数（与 `CleanupLedger.pendingEntries()` 同口径） |
| `readback` | `{ entries_total: integer, entries_passed: integer, post_cleanup_total: integer, post_cleanup_passed: integer }` | 是 | `entries_total` = `entries[]` 中 `cleanup.readback` 存在的条数；`entries_passed` = 其中 `cleanup.readback.passed === true` 的条数；`post_cleanup_total` = 全部 `cases[].post_cleanup_readback[]` 条数；`post_cleanup_passed` = 其中 `result === "passed"` 的条数 |
| `residue` | `CleanupResidue[]` | 是 | 残留清单（同 §5.9.1） |
| `cancel` | `{ requested_at: date-time, mode: "cancel"\|"resumable", reason?: string }` | 否 | 本次任务发生过写阶段取消时出现 |
| `resume` | `{ resumed_at: date-time, final_state: string, completed_before: integer, remaining_cases: string[] }` | 否 | 本次任务发生过取消后恢复时出现 |

**D-057 达标判据（证据口径）**：`cleanup.residue == 0` 且 `cleanup.pending == 0` 且 `cleanup.attempted == cleanup.ok`（`cleanup_required=false` 的无需清理条目不计入 `attempted`/`ok`）；`residue[]` 为空；`readback.entries_passed == readback.entries_total`（能力声明清理/恢复回读时 `cleanup.readback.passed=true`）；`readback.post_cleanup_total >= 1` 且 `readback.post_cleanup_passed == readback.post_cleanup_total`（目标站回读步骤全部 `result=passed`，如 `status=404` 或 `count=0`；**空数组不得视为通过**；因引用未登记句柄而 skip 的 query 不进入该数组/计数）；`restore` 的 `before` 与恢复后回读值一致；`cancel` 后存在 `completed=true` 的 resume 运行且 `resume.final_state="COMPLETED"`。

#### 5.9.3 写计划清单 `tasks/<task_id>/write-plans/manifest.json`（`aitest/write-plans@1`）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema` | `"aitest/write-plans@1"` | 是 | 固定 |
| `task_id` | string | 是 | 任务 ID |
| `plans` | array | 是 | 每个编译成功的写用例一项：`{ case_id: string, path: string, sha256: string, compiled_at: date-time, capability_ids: string[], capability_hashes: [{ capability_id: string, sha256: string }] }`；`path` 为相对项目根路径 `tasks/<task_id>/write-plans/<case_id>.yaml`；`sha256` 为编译计划 YAML 文件字节 sha256（64 位十六进制）；`capability_ids` 为该计划引用的项目能力 ID（去重排序）；`capability_hashes` 同写审批口径 |

#### 5.9.4 取消请求 `tasks/<task_id>/cancel.request.json`（`aitest/cancel-request@1`）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema` | `"aitest/cancel-request@1"` | 是 | 固定 |
| `task_id` | string | 是 | 任务 ID |
| `mode` | `"cancel"\|"resumable"` | 是 | `cancel` = 默认取消；`resumable` = `--resumable` 可恢复停止 |
| `reason` | string | 否 | 取消原因 |
| `requested_at` | string | 是 | ISO-8601；执行器消费后删除该文件，并在 `task.json.cancellation` 记录 `requested_at/resolved_at/mode/outcome` |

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
- 写阶段恢复（contract-v2）：包含写用例的任务**进入执行阶段（execute stage 开始）时即写入 `checkpoint.last_safe_state=EXECUTING`**（在首个用例开始前；不得等到首个用例完成才写，保证首个写用例执行中取消后 `last_safe_state` 仍为 `EXECUTING`）。状态 `BLOCKED` 且 `checkpoint.last_safe_state=EXECUTING`（含 `task cancel --resumable` 收口）时，恢复前复核剩余写用例的写审批/能力覆盖/`capability_hashes`/`environment`/写策略哈希（环境与能力哈希仅对含 `capability_hashes` 的 contract-v2 审批生效，旧审批 legacy 跳过，见 §6.4），并先执行 `cleanupPendingWrite` 清理待清理条目；存在残留 → 保持 `BLOCKED`（`blocked_irreversible`）不执行写；已写入 `checkpoint.executed_cases` 的用例不重跑，被取消中断的用例重新执行，其余用例按计划顺序继续；成功后照常判定/交付并刷新 `write-closure.json.resume`。`CANCELLED`/`FAILED` 仍拒绝恢复（`USAGE/invalid_argument`）。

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

- `--scope write`：记录写范围审批（`aitest/write-approval@1`，Schema 见 `schemas/v1/write-approval.schema.json`）。字段与生成规则（唯一口径，Q8；contract-v2 增量见各行括注）：
  - 必填字段：`{ schema: "aitest/write-approval@1", task_id, capability_ids[], scopes[], environment, approval_ref, approved_by, approved_at, irreversible: boolean, write_policy_hash, note? }`；可选 `capability_hashes?: [{ capability_id, sha256 }]`（contract-v2：新审批必写，覆盖 `capability_ids` 中所有项目能力；`sha256` 为 `<project>/capabilities/` 对应能力文件原始字节的 sha256，按 `capability_id` 排序去重；内置能力不列入）；
  - `capability_ids` = 本次选择涉及的写能力 ID 并集：`--case` 指定时取这些用例的 `requires ∪ capability_claims`；`--all` 时取 **`TestPlan.strategy.phases` 中 `write_sandbox` 阶段测试点的 `capability_requirements` ∪ 写用例（`write_sandbox` 阶段/计划内写用例）的 `requires ∪ capability_claims`** 的并集（contract-v2；避免计划未列全用例实际能力时审批覆盖不足）；为空 → `USAGE`；
  - `scopes` = 上述能力 `scope` 的去重集合；`environment` = 解析后的**项目执行环境 id**（contract-v2：优先与 `InputBundle.target.environments[0]` 的 `id` 或 `base_url` 在 `project.yaml.environments[]` 中唯一匹配项；无匹配且项目仅一个环境时取该环境；仍无法唯一确定 → `CONFIG/validation_failed`）；
  - `approval_ref` = `--approval-ref` 显式值；未传时取 `InputBundle.execution.write_policy.approval_ref`；两者皆空 → `CONFIG_MISSING_INPUT/input_missing_approval_ref`；
  - `irreversible` = 所选能力中存在 `irreversible=true`（仍须 `write_policy.allow_irreversible=true` 才放行）；
  - `write_policy_hash` = 生效 `write_policy` 的规范化 sha256（审批与策略绑定，策略变更后旧审批失效）；
  - 前置：`project.yaml` 的 `write_policy.status` 必须为 `approved`，否则返回 `BLOCKED/no_write_auth`（CLI 不能修改写策略）；
  - `--by` 必填，不得代填。
  - contract-v2 执行前校验：`verifyWriteApproval` 校验 `write_policy_hash` 一致、审批覆盖全部写用例能力；**仅当审批记录含 `capability_hashes`（contract-v2 新审批）时**校验 `approval.environment === 生效项目环境 id`（不一致 → `BLOCKED/write_scope`）并重算能力文件 sha256 逐项比对（不一致 → `CONFIG/confirmation_hash_mismatch`）；不含 `capability_hashes` 的 `contract-v1` 旧审批按 legacy 兼容：**跳过** `environment` 相等与能力哈希校验，仅在能力/作用域/策略/审批引用上按 v1 既有规则校验（不阻断旧任务 resume）。
- 响应（`data`）：`{ task_id, approval_type, confirmation_refs[], approval: <记录路径或内联>, state, next_action }`。
- 错误：`--by` 为空 → `USAGE`；用例哈希/计划哈希/写策略哈希/能力文件哈希（contract-v2）不匹配 → `CONFIG/confirmation_hash_mismatch`；未到确认阶段或所选非写用例 → `USAGE`；未显式接受迁移草稿 → `CONFIG/validation_failed`；写策略未 approved → `BLOCKED/no_write_auth`；缺 `approval_ref` → `CONFIG_MISSING_INPUT/input_missing_approval_ref`；环境无法唯一解析 → `CONFIG/validation_failed`。

### 6.5 `aitest task cancel`

```
aitest task cancel <task_id> [--reason <text>] [--resumable] [--json]
```

**四组合语义（唯一口径）**

| 活动执行器 | `--resumable` | 行为 | 响应 `state` | 退出码 |
|---|---|---|---|---|
| 无（可获取任务锁） | 否（默认） | 执行清理账本 `cleanupPendingWrite` 并保存；写审计；记录 `task.json.cleanup` 与 **`task.json.cancellation`（`requested_at=resolved_at=本次调用时刻`，`mode:"cancel"`，`outcome:"cancelled"\|"residue"`）**；`residue == 0` → 置 `CANCELLED`（终态）；**`residue > 0` → 置 `BLOCKED` + blocker `blocked:irreversible`（`reason_code: blocked_irreversible`），保留可 `task resume` 重试清理（符合 §3.3「清理失败必须列出残留并将任务置为 BLOCKED」）** | `CANCELLED`（无残留）或 `BLOCKED`（有残留） | `0` / `3` |
| 无 | 是 | 同样执行清理并记录 `task.json.cleanup` 与 `task.json.cancellation`（`mode:"resumable"`，`outcome:"resumable_stop"\|"residue"`）；`residue == 0` → 置 `BLOCKED`（`status_reason`「写阶段取消（可恢复）…」含清理摘要；`blockers` 加 `{ code: "blocked:tool", category: "tool", message: "写阶段已取消（可恢复）" }`，无 `reason_code`）；`residue > 0` → 置 `BLOCKED` + `blockers` 加既有 `blocked:irreversible`（`reason_code: blocked_irreversible`）；不置 `CANCELLED`，后续可 `task resume` | `BLOCKED` | `3` |
| 有（任务锁存在且未过期、任务非终态） | 否（默认） | 原子写入 `cancel.request.json`（`mode: "cancel"`）+ 审计；不改 `task.json` 状态、不执行清理；执行器在步骤边界收口（清理阶段→`teardownAll`→`cleanupPendingWrite` 兜底）：`residue == 0` → `CANCELLED`；`residue > 0` → `BLOCKED` + `blocked_irreversible`（与首行一致） | `CANCEL_REQUESTED`（服务端后续收口为 `CANCELLED` 或 `BLOCKED`） | `3` |
| 有 | 是 | 原子写入 `cancel.request.json`（`mode: "resumable"`）+ 审计；不改 `task.json` 状态；执行器收口后：`residue == 0` → `BLOCKED`（`blocked:tool` 取消 blocker，`checkpoint.last_safe_state=EXECUTING`）；`residue > 0` → `BLOCKED` + `blocked_irreversible`；被中断用例不记入 `checkpoint.executed_cases`，已完成用例保留 | `CANCEL_REQUESTED`（服务端后续收口为 `BLOCKED`） | `3` |

- `--resumable` 前置：任务非终态（`COMPLETED`/`FAILED`/`CANCELLED` 对 `--resumable` **一律拒绝** `USAGE/invalid_argument`；`CANCELLED` 重复默认取消保持幂等返回 `{state: CANCELLED, cleanup: 当前残留}`，`COMPLETED`/`FAILED` 取消沿用 v1 `USAGE`）、含至少 1 个写用例（`write:true`/`phase:2`/`read_only:false`）**且**已进入执行阶段（execute stage 已开始：`stages.execute.status ∈ {running, done, blocked}` 或 `task.json.state=EXECUTING`；仅只读用例或未进入执行阶段 → `USAGE/invalid_argument`）。写任务在执行阶段开始时即写 `checkpoint.last_safe_state=EXECUTING`（§6.3）。即使 execute stage 已完成（`status=done`）但任务仍非终态（如 `JUDGING`/`DELIVERING`），`--resumable` 也可用；终态任务不得被改写。
- 活动执行器判定：`task.lock` 存在且未过期且 `task.json.state` 非终态；`cancel.request.json` 由执行器在「写计划每步开始前、用例边界」观察，消费后删除。**所有取消路径（无/有活动执行器、默认/`--resumable`）均写 `task.json.cancellation`** `{ requested_at, mode: "cancel"|"resumable", reason?, resolved_at, outcome: "cancelled"|"resumable_stop"|"residue" }`；无活动执行器时 `requested_at=resolved_at=调用时刻`，活动执行器时 `requested_at` 取 `cancel.request.json` 写入时刻、`resolved_at` 取收口时刻；无取消不出现该字段。
- 取消请求在步骤边界生效，不打断单步写入；主步骤停止后**清理阶段 `cleanup_steps` 仍完整执行**（§5.4.3），再 `teardownAll` 与 `settlePendingWrites` 兜底清理；被中断写用例的 partial `RunResult`（`status=blocked`、blocker `blocked:tool`）落 `runs/<run_id>/result.json` 但不记入 checkpoint 与判定，`write-closure.cases[]` 以 `completed=false` 保留该运行，resume 重跑后追加 `completed=true` 项（§5.9.2）。
- `CANCEL_REQUESTED` 是命令响应字段值，**不是 `TaskState` 枚举值**，不写入 `task.json.state`；退出码见 §2.3。
- 响应（`data`）：`{ task_id, state: "CANCELLED"|"BLOCKED"|"CANCEL_REQUESTED", cleanup: { attempted: boolean, ok: boolean, residue: CleanupResidue[] }, cancellation?: { requested: boolean, mode: "cancel"|"resumable", request_ref?: string }, cleanup_summary?: { attempted: integer, ok: integer, residue: integer, pending: integer, residue_items: CleanupResidue[], readback: { entries_total: integer, entries_passed: integer, post_cleanup_total: integer, post_cleanup_passed: integer }, ledger_ref: string, at: date-time } }`（`cleanup.attempted/ok` 为本次调用是否执行清理的布尔值沿用 v1；聚合计数在 `cleanup_summary` 与 `write-closure.json.cleanup/readback`）。
- 写阶段取消的账本终态、目标站回读与 resume 证据见 §5.9.2 与 `design.md` §15.8。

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
- 写夹具（contract-v2）：`eval run` 与 `task start/resume` 使用同一套生产写执行依赖（`writePlanFor` 写用例编译+写会话、`cleanupPendingWrite` 清理执行器）；夹具 `execution_mode` 可为 `readonly_then_write|full`，`execution` 可声明 `write_policy`/`capabilities_available`（实际授权仍以项目 `write_policy` 为准）；夹具可声明可选 `write_approval: { approved_by: string, approval_ref?: string }`：当 `task start` 停在 `AWAITING_CONFIRMATION` 且 `pending_approvals` 含 `write` 时，runner 以 `approved_by`（必填）调用 `task confirm --scope write --all`（`--approval-ref` 取 `approval_ref`，缺省取 `bundle.execution.write_policy.approval_ref`）；若确认后仍处于 `AWAITING_CONFIRMATION`，**仅当同时满足以下全部条件**时，runner 以同一 `approved_by` 仅对剩余写用例执行 `task confirm --scope cases --case <剩余写用例 id...>`（**不得使用 `--all`**），随后 `task resume`：① 夹具输入 `task.autonomy_level === "L3"`；② 当前 `pending_approvals` 不含 `plan` 与 `design`；③ 剩余待确认项均为写用例（`write:true`/`phase:2`/`read_only:false`）且非迁移草稿。不满足任一条件（如 L1/L2、存在 `plan`/`design` 待确认、存在非写用例或迁移草稿待确认）时不自动确认用例，保持 `AWAITING_CONFIRMATION`，该行按 `blocked` 计入报告（不假通过）。未声明 `write_approval` 的写夹具保持 `AWAITING_CONFIRMATION`，该行按 `blocked` 计入报告（不假通过）。评估指标/门禁沿用 §8（有写闭环时启用 `write_success_rate == 1` 与 `residue_count == 0` 门禁）；`write_success_rate` 按**写闭环健康**而非「用例判定 pass」计算（详见 `design.md` §15.10/15.11）：(a) 有账本条目：全部条目 `residue=false`，且每条满足 (`cleanup_required === false && cleanup.attempted === false && status === "applied"`) 或 (`cleanup.attempted === true && cleanup.ok === true`)，且 `cleanup.readback` 存在时 `passed=true`，**且该用例 `cleanup.pending === 0`**（`pending` 条目为待清理状态，不得计成功；写阶段 `readback.passed` 不参与闭环健康判定，产品缺陷导致的写回读不一致仍计闭环成功）；(b) 零账本条目：该写用例已执行且 `completed=true`（`write-closure.cases[]` 存在项）、编译计划含 `expect_rejection` 步骤、`ledger_totals.writes === 0`（无被接受的写请求）、`readback.post_cleanup_total >= 1` 且全部 `post_cleanup_readback[]` 条目**已执行且有有效观测**（`result ∈ {passed, failed}`、非 `blocked`、`readback.skipped !== true`、`readback`/`assertions` 非空非占位；skipped 项不计、空集合不得判成功）即计成功；**回读断言 `passed`/`failed` 不再单独决定零账本闭环成功**（与有账本条目写阶段 `readback.passed` 不参与一致），与 clean/seeded 的 verdict 无关；空集合、`post_cleanup_total=0`、skipped/blocked、无有效观测、`ledger_totals.writes > 0` 仍不得计成功；其他零条目情形计失败。`write-closure.readback` 四字段公式不变（`post_cleanup_passed` 仍统计 `result === "passed"`）；D-057/A1 证据验收判据仍要求 `post_cleanup_total >= 1` 且 `post_cleanup_passed === post_cleanup_total`（clean 任务回读全通过）不变，本次仅修改 `write_success_rate` 零账本成功口径。夹具自动确认使用 `--all` 能力并集（§6.4）；自动确认写用例仅限剩余写用例且不得使用 `--all`，不改变 `task confirm` 命令语义。多 `--repeat` 评估时，覆盖/完整率类门禁（`acceptance_criteria_coverage`、`test_point_coverage`、`expected_source_coverage`、`evidence_completeness`）按每次夹具运行（每轮）分别判定并取最差轮（各轮均达阈值才通过），不跨轮求和 `covered/total`；计数/比率类指标按 `design.md` §8.2 与 §15.10 口径聚合。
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
│   ├── write-plans/<case_id>.yaml   # contract-v2：编译后的 WritePlan 快照
│   ├── write-plans/manifest.json    # contract-v2：aitest/write-plans@1（case_id/path/sha256/能力哈希）
│   ├── cleanup-ledger.json          # contract-v2：aitest/cleanup-ledger@1（写清理账本）
│   ├── write-closure.json           # contract-v2：aitest/write-closure@1（写闭环证据）
│   ├── cancel.request.json          # contract-v2：aitest/cancel-request@1（瞬时；取消处理完成后删除）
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

contract-v2 任务目录增量（P2）：

- `write-plans/<case_id>.yaml`：写用例确定性编译产物（`applyRunner` 可加载的 `WritePlan` 结构；`id: write-plan-<case_id>`；可含 `cleanup_steps[]`）；`write-plans/manifest.json`（`aitest/write-plans@1`，§5.9.3，Schema `schemas/v1/write-plans.schema.json`）记录 `{ schema, task_id, plans: [{ case_id, path, sha256, compiled_at, capability_ids[], capability_hashes[] }] }`。
- `cleanup-ledger.json`：`aitest/cleanup-ledger@1`（§5.9.1）；写步骤进度、写用例结束、取消/恢复清理、任务结束原子写；根 `schema` 旧文件可缺省。
- `write-closure.json`：`aitest/write-closure@1`（§5.9.2）；任务进入终态或可恢复写阶段停止时生成，`task.json.artifacts.write_closure` 指向它。
- `cancel.request.json`：`aitest/cancel-request@1`（§5.9.4，Schema `schemas/v1/cancel-request.schema.json`，`{ schema, task_id, mode: "cancel"|"resumable", reason?, requested_at }`）；仅活动执行器持有任务锁时由 `task cancel`（默认或 `--resumable`）写入，执行器消费后删除。
- 写用例浏览器会话由执行器（`writePlanRuntime`）在打开写驱动时统一准备（访问 `environment.base_url`、按项目 `auth` 登录），不复用只读用例的任务级登录态基线；写会话结束释放。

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

> contract-v2 说明：P2 写用例/写阶段/取消恢复**不新增** ErrorCode 与 reason_code；新增场景的映射见 `design.md` §15.11（编译失败复用 `case_static_invalid`/`missing_capability` 等、审批复用 `write_approval_required`/`no_write_auth`/`write_scope`、残留复用 `blocked_irreversible`、期望拒绝失败归 `assertion_failed`/`step_failed`）；rev 7 只读动作字段归属、动作必填字段与证据类型兼容校验同样统一复用 `case_static_invalid`（零新增）；rev 9 失败步骤 `data` 证据存在判定、零账本写闭环指标口径与 `expect_rejection` 失败报告口径同样零新增（`EXPECTED_REJECTION_NOT_MET` 为既有步骤级 error code，不入 registry）。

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
| `aitest/case@1` 写能力步骤（contract-v2） | 旧解析器拒绝（`seed_data`/`cleanup_data` 不在 `CASE_ACTIONS`） | 新增可选能力步骤字段 + 写用例校验 | 旧只读用例与 `case_hash` 不变；仅新写用例使用；旧版本安全失败 |
| `aitest/write-approval@1` `capability_hashes`（contract-v2） | 旧 schema 拒绝未知字段 | 可选字段，新审批必写 | 旧审批缺省仍有效（legacy：跳过 `environment` 相等与能力哈希校验，不阻断旧任务 resume）；回滚前归档新审批 |
| `aitest/task@1` `cleanup`/`cancellation`/`artifacts.write_*`（contract-v2） | 忽略（根 `additionalProperties:true`） | 可选字段加法；`version.contract_version` 接受 `contract-v1`/`contract-v2` | 旧任务文件仍合法；新建任务写 `contract-v2` |
| `aitest/cleanup-ledger@1` / `aitest/write-closure@1` / `aitest/write-plans@1` / `aitest/cancel-request@1`（contract-v2） | 忽略/按旧账本读取（缺省 `schema`） | 新增 4 个文件与对应 Schema（`schemas/v1/` 共 24 个），DTO↔Schema 一一对应 | 旧账本可读；新文件供取证 |
| `WritePlan` `expect_rejection`（contract-v2） | 旧 `applyRunner` 不识别（按普通写执行 → 不可用新计划） | 可选步骤字段；仅新编译器生成 | 旧 `apply run` 现有计划不变；回滚时勿复用新编译计划 |
| `aitest task cancel`（contract-v2） | **无活动执行器默认 cancel**：`residue==0` 保持 v1 `CANCELLED`（exit 0）；**`residue>0` 由 v1 的 `CANCELLED` 改为 `BLOCKED` + `blocked_irreversible`（exit 3，可 `task resume` 重试清理，符合 §3.3）**；**活动执行器持锁**：默认由 v1 `BLOCKED/task_locked` 改为写 `cancel.request.json` 返回 `CANCEL_REQUESTED`（exit 3），收口 `CANCELLED`（无残留）或 `BLOCKED`（有残留） | 新可选 `--resumable`（非终态写任务执行阶段）走 `BLOCKED` 可恢复；`CANCELLED` 仍终态；终态任务 `--resumable` 拒绝 `USAGE/invalid_argument`；响应新增 `cancellation`/`cleanup_summary`（含 `pending`/`readback`） | v1→v2 行为变更（默认取消残留阻塞、活动执行器协作取消）在此登记 |
| 评估夹具 `write_approval`/`execution_mode`/`execution`（contract-v2） | 旧 eval 不识别 `write_approval`；旧 `entrySucceeded` 受写 `readback.passed` 影响 | 可选字段；写夹具需声明以自动确认写审批（`--all` 取测试点能力 ∪ 写用例 claim 并集）；`write_success_rate` 改按写闭环健康口径（`residue=false`、清理/清理回读成功；零条目预期拒绝按计划/回读判定；写 `readback.passed` 不参与） | 只读夹具行为不变；写闭环指标语义变更已登记 |
| `checkpoint.last_safe_state`（contract-v2） | 第一个用例完成前可能为 `READY_TO_EXECUTE` | 含写用例任务进入执行阶段时即写 `EXECUTING` | 旧任务 resume 路径不变；取消/恢复/闭环生成条件一致 |
| rev 6 写用例校验收紧（D-089） | 旧实现接受 `${<handle>.<字段>}` 简写，`expect` 的 `json` 数组/`assertions`/未知键被静默忽略 | 写用例须使用 `${<handle>.result.<path>}` 与 §5.4.3 允许键；G4/编译同口径 | 旧写用例含简写、`expect` 的 `json` 数组/`assertions`/未知键 → rev 6 后 G4/编译统一报 `case_static_invalid`，需改写；只读 v1 用例语义与 `case_hash` 不变；无 Schema/数据迁移；回滚为代码与文档同退（P2 未发布，影响面仅 `work/` 评估夹具与历史/临时任务） |
| rev 7 只读动作字段与证据映射收紧（D-096/D-097） | 旧生成/手写只读用例在只读动作上携带 `capability`/`input`/`handle`/`expect_rejection`/`idempotency_key`、`http_get` 缺 `path`/`url`，或 `evidence_plan` 证据类型与绑定动作不兼容（如 `data` 绑定 `http_get`、`dom`/`file` 绑定能力步骤） | rev 7 后 G4 统一报 `case_static_invalid` 并进入既有设计重试（一次）；重试耗尽 `BLOCKED/case_static_invalid`（不延迟到 auto-confirm `validation_failed`）；写用例能力步骤 `seed`/`query`/`cleanup` 证据按 §5.4.2 规则 7 判定 | 只读 v1 动作语义/`case_hash`/Schema 不变；无数据迁移；不兼容证据绑定需改写（设计重试改为 `api` 或拆出 `assert_*` 步骤）；回滚为代码与文档同退；P2 未发布，影响面限 `work/` 评估夹具与历史/临时任务 |
| rev 8 写用例证据放置与清理回读校验（D-104/D-105/D-106） | 旧生成/手写写用例可在 `expect_rejection` 之后主步骤上绑定 `evidence_plan.items[]`（`required=true/false`），或 `cleanup.steps[]` 不含只读能力回读 | rev 8 后 G4/`compileWriteCase` 统一报 `case_static_invalid` 并进入既有设计重试（一次）；重试耗尽 `BLOCKED/case_static_invalid` | 仅收紧写用例生成/手写静态边界；`evidence_gate@1` 公式、§5.4.2 规则 1/7、`write_success_rate`/`post_cleanup_*`、只读用例语义/`case_hash`/Schema 不变；旧「仅试/手工」用例若触发新规则需按新口径调整（影响面限 `work/` 评估夹具与历史/临时任务）；无数据迁移；回滚为代码与文档同退；R3-3 证据路径口径为澄清（不改字段/错误码），修复与 UT 归 RE-1001-38 |
| rev 9 失败步骤证据、零账本写闭环与 expect_rejection 失败报告（D-114/D-115） | 旧实现 `evidenceGate` 要求 `data` 绑定步骤 `status=passed`（失败步骤即使有有效观测也判缺失）；零账本 `write_success_rate` 要求清理回读全部 `result="passed"`；`expect_rejection` 状态命中但 `body_contains` 未命中时 message/actual 笼统、triage 上下文缺 `readback` | rev 9 后：写用例能力步骤 `data` 存在 ⇔ 绑定步骤已执行（`status ∈ {passed, failed}`，非 `blocked`；`readback.skipped=true` 视为跳过）且 `readback`/`assertions` 非空非占位（不再要求 `passed`）；零账本条目成功 ⇔ 已执行且 `completed=true`、含 `expect_rejection`、`ledger_totals.writes === 0`、`post_cleanup_total >= 1` 且全部条目已执行并有有效观测（`result ∈ {passed, failed}`、非 `blocked`、`readback.skipped !== true`、非空非占位），回读 `passed`/`failed` 不单独决定成功；`expect_rejection` 失败 message/assertion actual 区分原因并附响应体摘要/预览，triage `failed_steps[]` 含 `error`/assertions/`readback`（含 `expect_rejection` 判定与响应体预览） | 旧 `write-closure` / `evidence_gate` 证据按新口径可重算（失败步骤有有效观测的 `data` 由缺失变存在；零账本回读失败不再使 wsr 失败）；`evidence_gate@1` 计数/公式、`required` 计数、「未执行/跳过/空观测判缺失」不放宽；`write-closure.readback` 四字段公式、D-057/A1 clean 证据全 passed 判据、有账本条目 wsr 口径、`Verdict` 判定规则不变；不新增 ErrorCode/reason_code、无 Schema 字段变更、无数据迁移；回滚为代码与文档同退（影响面限 `work/` 评估夹具与历史/临时任务） |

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
| `examples/write-case.example.yaml` | contract-v2 写用例示例（能力步骤/`expect_rejection`/cleanup 回读） |
| `examples/cleanup-ledger.example.json` | contract-v2 `aitest/cleanup-ledger@1` 示例 |
| `examples/write-closure.example.json` | contract-v2 `aitest/write-closure@1` 示例 |
| `examples/evaluation-fixture-write.example.yaml` | contract-v2 写评估夹具示例（`write_approval`/`execution_mode`） |
| `examples/write-plans.example.json` | contract-v2 `aitest/write-plans@1` 示例 |
| `examples/cancel-request.example.json` | contract-v2 `aitest/cancel-request@1` 示例 |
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
| `cleanup-ledger.schema.json`（contract-v2 新增） | `aitest/cleanup-ledger@1` |
| `write-closure.schema.json`（contract-v2 新增） | `aitest/write-closure@1` |
| `write-plans.schema.json`（contract-v2 新增） | `aitest/write-plans@1` |
| `cancel-request.schema.json`（contract-v2 新增） | `aitest/cancel-request@1` |

---

## 11. 契约冻结检查与变更记录

### 11.1 冻结检查清单

- [x] 端点：§1、§6、§7 全部列明，无 TBD。
- [x] DTO：§4、§5 与 `schemas/v1/*.schema.json` 一一对应，必填/默认值/枚举/单位齐全；DTO↔Schema↔示例一致性由 CI 契约测试校验（Q14）。
- [x] 错误码：§2.2 为 `code` 穷尽表，§8 为 `reason_code` 穷尽 registry，正文引用无缺失（Q4/Q5）。
- [x] 鉴权：§3、§4.5、§4.6 全部列明；写操作四点授权明确。
- [x] 兼容与回滚：§9 + `db-change.md` 给出迁移/回滚/兼容窗口。
- [x] 与父 issue R/I/A 一致：A1–A7 在 `design.md` §8 逐项落地。
- [x] G1 复审无必修项 + 拆解员记录放行（`contract-v1`：G1 复审通过；拆解员台账 D-012 记录放行并冻结，2026-12-25；`contract-v2`：G1 评审通过并冻结，D-066，2026-12-26；rev 5 按 baseline-v3 / D-079 修订）。
- [x] `contract-v2` rev 6（RE-1001-33 / D-088/D-089）：已按裁决 1–4 修订三份文档与变更清单；G1 返工 Q60–Q62 已收敛；G1 复审通过、D-092 发布 baseline-v4；RE-1001-34 按 rev 6 实现并合并（PR #23 / `7b80f391`）。
- [x] `contract-v2` rev 7（RE-1001-35 / D-096/D-097）：已按二轮取证口径修订三份文档（api-contract / design / README）与变更清单——只读批次能力表达、G4 动作字段归属/必填字段/证据类型兼容、写用例能力步骤证据门禁（§5.4.2 规则 7）；无未处置 TBD；不新增 ErrorCode/reason_code；无 Schema 字段变更、不升 `contract-v3`；`db-change.md` 无变更保持 rev 4；G1 复审通过、D-100 发布 baseline-v5；RE-1001-36 按 rev 7 实现并合并（PR #24 / `321097e6`，D-101/D-102）。
- [x] `contract-v2` rev 8（RE-1001-37 / D-104/D-105/D-106）：已按三轮取证口径修订三份文档（api-contract / design / README）与变更清单——R3-1 写用例证据放置生成约束（不得绑定任一 `expect_rejection` 之后主步骤；绑定 `expect_rejection` 自身/`cleanup.steps[]`/之前主步骤）、R3-2 `cleanup.steps[]` 至少 1 条只读能力回读、R3-3 `EvidenceRef` 相对路径按项目目录解析澄清（judge 调用须传 `projectDir`）、R3-4 登记 backlog RE-1001-39；无未处置 TBD；不新增 ErrorCode/reason_code；无 Schema 字段变更、不升 `contract-v3`；`db-change.md` 无变更保持 rev 4；G1 复审通过、D-108 发布 baseline-v6；RE-1001-38 按 rev 8 实现并同步归档 `docs/contracts/contract-v2/`、合并（PR #25 / `2f023f42`，D-112）。
- [x] `contract-v2` rev 9（RE-1001-40 / D-114/D-115）：已按第四轮取证口径修订三份文档（api-contract / design / README）与变更清单——写用例能力步骤 `data` 证据存在改为「已执行（`status ∈ {passed, failed}`）且 `readback`/`assertions` 非空非占位」、`expect_rejection` 失败报告口径与 triage 上下文、零账本 `write_success_rate` 成功口径（执行+有效观测，回读 passed/failed 不单独决定）；`evidence_gate@1` 计数/公式与「未执行/跳过/空观测判缺失」不放宽，D-057/A1 clean 判据不变；无未处置 TBD；不新增 ErrorCode/reason_code；无 Schema 字段变更、不升 `contract-v3`；`db-change.md` 无变更保持 rev 4；G1 独立复审 pass、D-117 发布 baseline-v7，RE-1001-41 已按 rev 9 实现并同步归档 `docs/contracts/contract-v2/`（PR #26 / `7a9f46f9`，D-120/D-121）。

### 11.2 变更记录

| 版本 | 时间（UTC） | 变更 | 影响任务 | 确认 |
|---|---|---|---|---|
| contract-v2 草案 rev 9（RE-1001-40） | 2026-12-27 | 第四轮取证口径修订（D-114/D-115；不升 contract-v3、不新增 ErrorCode/reason_code、无 Schema 字段变更）：① 写用例能力步骤 `data` 证据存在判定改为「绑定步骤已执行（`status ∈ {passed, failed}`，非 `blocked`；`readback.skipped=true` 视为跳过）且 `readback`/`assertions` 非空非占位」，不再要求 `status=passed`；`expect_rejection` 的 `data`/`api` 按同规则判定，`api` 判定与 `readback` 字段形状不变；`evidence_gate@1` 计数/公式、`required` 计数、「未执行/跳过/空观测判缺失」不放宽；§5.4.2 规则 7 与 §5.4.3 证据存在补充同步；② 零账本 `write_success_rate` 成功口径（design §15.10 / §6.10 同源）：已执行且 `completed=true`、编译计划含 `expect_rejection` 步骤、`ledger_totals.writes === 0`、`post_cleanup_total >= 1` 且全部 `post_cleanup_readback[]` 条目已执行且有有效观测（`result ∈ {passed, failed}`、非 `blocked`、`readback.skipped !== true`、`readback`/`assertions` 非空非占位）；回读断言 `passed`/`failed` 不单独决定零账本闭环成功；`write-closure.readback` 四字段公式与 D-057/A1 clean 判据（`post_cleanup_total >= 1` 且 `post_cleanup_passed === post_cleanup_total`）不变；③ `expect_rejection` 失败报告口径：`error.message` 与 assertion `actual` 区分失败原因（状态不在期望集合 / 状态命中但 `body_contains` 未命中 / 其他 4xx/5xx 不符），状态命中但 `body_contains` 未命中须写明「HTTP 状态符合期望、响应体未包含 `<body_contains>`」并附响应体摘要/预览，triage 上下文 `failed_steps[]` 含 `error`/assertions/`readback`（含 `expect_rejection` 判定与响应体预览）；不改匹配语义、`readback.request.status`/`readback.expect_rejection.status` 字段形状与 `Verdict`/`evidence_gate@1` 规则（结构 `src/judge/triage.ts` 与 `applyRunner` 输出口径）；④ §0.3/§9/§11.2 与 README §2.3/§3/§4/§5/§7/§9.4 同步；`db-change.md` 无变更保持 rev 4；夹具材料与 clean/前轮证据保持（共享任务级 tag 属可接受探索性测试点；夹具按变体裁剪/用例级唯一 tag 列非阻塞后续优化建议）；归档 rev 9 同步归 RE-1001-41 | RE-1001-41（后端修复：按 rev 9 实现 + 契约归档 rev 9 同步 + UT）；AE-1975（P2-6 第五轮仅补跑 seeded B4/B5；B1/B2 seeded、clean 4/4、A1、D-057 已通过证据保留不重做）；AE-1976（P2-7 文档同步）；AE-1994（R3-4）/AE-1982 保持 backlog 不并入 | 已由 D-117 发布 baseline-v7（G1 独立复审 pass；RE-1001-40 验收通过） |
| contract-v2 草案 rev 8（RE-1001-37） | 2026-12-27 | P2-6 三轮取证口径修订（D-104/D-105/D-106；不升 contract-v3、不新增 ErrorCode/reason_code、无 Schema 字段变更）：① R3-1 写用例证据放置生成约束——`evidence_plan.items[]` 不得以 `step_id` 引用位于任一 `expect_rejection` 步骤之后的主步骤（`required=true/false` 均禁止）；证据项仅可绑定 `expect_rejection` 步骤自身（按 §5.4.2 规则 7 判 `api`/`data`）、恒执行 `cleanup.steps[]` 步骤（含只读 `seed_data` 回读）或位于所有 `expect_rejection` 步骤之前的主步骤；违反 → G4/`compileWriteCase` `case_static_invalid`（设计重试一次后 `BLOCKED/case_static_invalid`）；不放宽 `evidence_gate@1` 公式与 §5.4.2 规则 1/7，seeded 与 clean 均须 `evidence_completeness >= 0.95`；② R3-2 `cleanup.steps[]` 必须至少包含 1 个只读能力回读步骤（`action: seed_data` 且能力 `effect=read`），缺失 → G4/`compileWriteCase` `case_static_invalid`；不改变 `write_success_rate` 公式、`post_cleanup_*` 口径与清理阶段继续语义；③ R3-3 澄清 `EvidenceRef` 相对路径按项目目录解析、与 CLI cwd 无关，`judgeCase`/`judgeCaseWithTriage` 调用须传 `projectDir`（不新增字段/错误码；修复与 UT 归 RE-1001-38）；④ R3-4 项目级登录态缓存跨任务/任务内污染本轮不修，登记 backlog RE-1001-39（后端研发，unstaged），第四轮 seeded 补跑沿用既有隔离夹具并在证据披露；R3-5 非缺陷不立项；⑤ §5.4.2 规则 3/7、§5.4.3 G4/编译校验边界、§9 兼容矩阵与 §11 同步；README §2.3/§3/§4/§5/§7/§9.3 同步；`db-change.md` 无变更保持 rev 4；`examples/write-case.example.yaml` 与契约示例已满足 rev 8 规则，无需变更；归档 rev 8 同步归 RE-1001-38 | RE-1001-38（后端修复：按 rev 8 实现 R3-1/R3-2/R3-3 + 契约归档 rev 8 同步 + UT）；AE-1975（P2-6 第四轮仅补跑 seeded B1/B2/B4/B5；clean 4/4、A1、D-057 已 pass 保留不重做）；AE-1976（P2-7 文档同步）；RE-1001-39（R3-4 backlog）；AE-1982 保持 backlog 不并入 | 待代码评审员 G1 独立复审（RE-1001-37） |
| contract-v2 草案 rev 7（RE-1001-35） | 2026-12-27 | P2-6 二轮取证口径修订（D-096/D-097；不升 contract-v3、不新增 ErrorCode/reason_code、无 Schema 字段变更）：① 只读批次能力表达与动作字段边界：`capability`/`input`/`handle`/`expect_rejection`/`idempotency_key` 仅允许写用例能力步骤 `seed_data`/`cleanup_data`，只读动作携带任一 → G4 `case_static_invalid`；只读批次用只读动作表达读能力（如 `http_get` + `path`/`url` + `expect`），plan `capability_requirements` 含读能力不改写只读批次；内核不硬编码项目名/接口路径；② G4 动作必填字段前置校验（至少 `http_get` 需 `path` 或 `url`，其余动作与 `parseCaseDefinition` 同口径），G4 拦截并进入既有设计重试一次，仍失败 `BLOCKED/case_static_invalid`，不延迟到 auto-confirm `loadCaseFile` 的 `validation_failed`；③ 写用例能力步骤证据门禁落实 §5.4.2 规则 7：`seed`/`query`/`cleanup`（含 `expect_rejection`）的 `api`（`readback.request.status`/`readback.expect_rejection.status`/`cleanup` `readback.status`）与 `data`（步骤 `passed` 且 `readback`/`assertions` 非空非占位）存在判定，未执行/跳过/缺状态/回读空仍判缺失；④ G4 增加 `evidence_plan` 项×绑定步骤动作证据类型兼容校验，与 `evidenceGate` 共用单源映射（写能力步骤允许 `data`/`api`/`screenshot`/`manual`；只读动作保持 v1 口径：接口动作→`api`、`assert_*`→`data`、DOM 类→`dom`、`screenshot`/`file`/`manual` 按既有；`data` 绑定 `http_get`、`dom`/`file` 绑定能力步骤 → G4 `case_static_invalid`）；⑤ 影响任务与变更记录写入 README §2.3/§3/§4；`db-change.md` 无变更保持 rev 4；⑥ G1 返工 Q63/Q64（D-099 选项 A）：维持 `assert_*` → `data` 单源映射与 `dom` 绑定 `assert_*` → G4 `case_static_invalid`（所有 `source.kind` 一致，不设 `legacy_import` 来源作用域例外）；授权 RE-1001-36 更新 `tests/unit/design/legacyAdapter.test.ts:314` 期望 `dom`→`data`（保留 `:318` G4 通过作为替代保护，补断言 `data` 绑定 `assert_*` 通过、`dom` 绑定 `assert_*` 报 `case_static_invalid`；PR 描述按工作区 §一.6 登记）；`legacy_import` 归一输出中 `assert_*` 预期项 `evidence_type` 与合成 `evidence_plan.items[].type` 由 `dom` 变 `data`，历史/在途用例需重新导入；`assert_json` 纳入映射并同步补入 `DATA_STEP_ACTIONS`；Q64 状态路径统一为 `readback.request.status`/`readback.expect_rejection.status`（`cleanup` 为 `readback.status`） | RE-1001-36（AE-1985 后续后端修复：按 rev 7 实现 + 契约归档 rev 7 同步 + UT）；AE-1975（P2-6 第三轮重跑：B1–B5 clean/seeded、A1 verdict、D-057 verdict 复核）；AE-1976（P2-7 文档同步）；AE-1982 保持 backlog 不并入 | 待代码评审员 G1 独立复审（RE-1001-35） |
| contract-v1 | 2026-12-25 | 首版：完整定义分层契约、Brain 请求/响应、核心 DTO、CLI 端点、错误码、鉴权、兼容与评估接口（交付 r1） | P1–P4 全部；P0-4 按 §4.6 实现适配器 | 待评审 |
| contract-v1 评审修订 1（r3） | 2026-12-25 | 处理 G1 返工 Q1–Q22：① Q1 证据门禁唯一公式 `evidence_gate@1` + `evidence_plan.items[]` + 示例重算；② Q2 `oracle.source_refs` 统一 `string[]`；③ Q3 `Attribution` 单一形状 + triage 仅 fail/blocked；④ Q4 补 `BRAIN_REQUEST_INVALID`、§8 穷尽 registry；⑤ Q5 `FAILED` 仅内部错误 + 任务退出码/`--fail-on`；⑥ Q6 Schema 凭据引用 `secretRef`；⑦ Q7 `parseExpectedItems` 兼容修改点 + 单测；⑧ Q8 审批 Schema/字段/CLI 映射统一；⑨ Q9 Schema 路径统一 `schemas/v1/`（含 Q15/Q21 文档修订）；⑩ Q10 探测记录（r2 已含，r3 保留）；⑪ Q11 新增 design §14 P0 验证底座方案；⑫ Q12 工作区文档落位更新；⑬ Q13 示例悬空引用修复；⑭ Q14 补 7 个 Schema + BrainResponse 按 task 必填 + CI 契约测试；⑮ Q16 lessons 不得作 ExpectedItem.source；⑯ Q17 legacyAdapter 规范化；⑰ Q18 design §11.3 拆分表与 L1/L2 判据；⑱ Q19 默认配置不固化 agent id（默认 `mock`）；⑳ Q20 术语清理 + check-generic 扩展；㉑ Q21 文档小不一致；㉒ Q22 权威源 §0.5 | P1–P4 全部；P0-4 按 §4.6；P0-2 按 design §14 | G1 复审通过；拆解员 D-012 冻结 |
| contract-v1 文档修订 1（rev 6） | 2026-12-25 | Q18 文档同步：§4.1 补充可选方法 `invokeSingleAttempt(request, options?)` 说明（单次尝试、不做内部重试；调用方在统一重试预算下编排重试，默认总尝试 3 次；未实现时回退 `invoke`）；不改变 `invoke` 语义、DTO 与 `contract-v1` 冻结语义 | P1–P4（实现侧已声明该可选方法，仅文档对齐） | 待拆解员核对（RE-1001-14） |
| contract-v1 文档修订 2（rev 7） | 2026-12-25 | Q17 文档同步：§6.4 `--scope cases` 补充可选 `--accept-migration`（仅对 `migration` 草稿生效；未提供时不自动接受，自动确认转人工待确认、显式确认返回 `CONFIG/validation_failed`；显式接受记录 `migration.accepted_by`/`migration.accepted_at`）；§7 补充任务级确认命名空间约定 `<task_id>__<case_id>`（文件名命名空间键，非实体 ID；`case-confirmation@1` 结构不变；既有 `case` 命令默认行为不变）；不改变 `contract-v1` 语义与冻结状态 | T6（AE-1890）及后续消费 task 确认的 P1–P4 任务（仅文档对齐） | 待拆解员核对（RE-1001-17） |
| contract-v2 草案 rev 6（RE-1001-33） | 2026-12-27 | P2-6 取证缺陷口径修订（D-088/D-089；不升 contract-v3、不新增 ErrorCode/reason_code）：① 句柄模板唯一口径 `${<handle>.result.<JSON 字段路径>}`（句柄上下文根暴露 `result`/`input`/`before`；不支持 `${<handle>.<字段>}` 简写；允许变量与禁 secret 不变；能力文件模板作用域区别写明），§5.4.3/§5.4.1；② plan/design 能力上下文：`capability_table` 项目能力结构化（capability/available/summary/effect/reversible/scope/inputs/readback/cleanup/restore，全部从项目 capabilities/*.yaml 派生），能力步骤契约与相位规则同步注入 `capability_guidance`/`constraints`，design 不依赖 `untrusted_materials`，`caseSchemaForDesign.input` 描述改 `${<handle>.result.<path>}`，§4.4.2/§4.4.3/§5.4.1；③ G4 与 `compileWriteCase` 统一校验边界：输入键/必填、只读 `expect` 单对象与允许键（`json` 数组/`assertions`/未知键一律 `case_static_invalid`，不静默忽略）、写步骤禁 `expect`、非法 `expect_rejection`、未声明/非法模板、`cleanup_data` 引用与重复，重试耗尽 `BLOCKED/case_static_invalid`，编译预检不发写请求，§5.4.3；④ plan/design 相位一致性：`write_sandbox` 仅 `needs_write=true`、非写阶段仅 `needs_write=false`、`needs_write=true` 仅在允许写时规划；`planBuilder` 确定性归一 + `planValidator` 校验；design 按 phase 取批且 `coverage_map` 覆盖选中，§4.4.2/§4.4.3；⑤ 影响任务与变更记录写入 README §2.3/§3；`db-change.md` 无变更保持 rev 4；⑥ G1 返工 Q60–Q62：仓库 `examples/write-case.example.yaml` 旧句柄简写改写与 `contract-archive.test.ts` 冻结 SHA 同步归 RE-1001-34；§9 增加 rev 6 校验收紧兼容/回滚行；相位归一明确覆盖任一非写阶段（`readonly`/`api_data`/`visual_a11y`） | RE-1001-34（AE-1984 后端修复 + 归档 rev 6 同步 + 夹具材料补 G2）；AE-1975（P2-6 重跑依据 baseline-v4/rev 6）；AE-1976（P2-7 文档同步）；AE-1982 保持 backlog 不并入 | 待代码评审员 G1 独立复审（RE-1001-33） |
| contract-v2 草案 rev 4 | 2026-12-26 | G1 收尾复审 Q22–Q25：① `write_success_rate` 有账本条目成功条件收紧为每条 (`cleanup_required=false && attempted=false && status=applied`) 或 (`attempted=true && ok=true`)，且该用例 `cleanup.pending==0`（pending 条目不得计成功），写阶段 `readback.passed` 仍不参与；② 零账本条目成功要求 `readback.post_cleanup_total>=1` 且全 passed（空集合不得判成功）；③ §2.3 TaskState/响应状态表 `CANCELLED` 行与 design §15.8 状态图统一为默认取消 `residue==0→CANCELLED`、`residue>0→BLOCKED+blocked_irreversible`，全文清除默认取消残留仍判 CANCELLED 的旧表述；④ 所有取消路径（idle/活动执行器）均写 `task.json.cancellation`（idle 取调用时刻，`outcome` cancelled/resumable_stop/residue）；⑤ README Q5 历史行标注由 Q19 取代、自检标题更新 rev 4 | P2 全部实现任务；S5 独立验证 | 草案待 G1 复审 |
| contract-v2 草案 rev 3 | 2026-12-26 | G1 复审 Q16–Q21：① 默认取消（无/有活动执行器）`residue>0` 置 `BLOCKED` + `blocked_irreversible`（仅 `residue==0` 置 `CANCELLED`），登记 v1→v2 行为变更，§3.3 与失败路径一致；② 清理阶段任一 `cleanup`/`query` 非 passed 后继续执行剩余清理步骤（不中断），B2 cleanup 顺序改为先 restore `article-edit` 再 delete `article`；③ B1/B5 清理回读统一用 RealWorld 支持的 `tag` 过滤（`rw.articles.list` query `tag=${input.tag}`；create 输入携带唯一 `tags: ["e2e-${run.short}"]`），删除 title/body 过滤表述；create 能力 `readback` 改为 `article.slug exists:true`；④ `write_success_rate` 改为写闭环健康口径（不要求 verdict pass；写阶段 `readback.passed` 不参与；零条目 `expect_rejection`、`completed=true`、回读全 passed 即成功；意外 2xx 条目按清理成功/residue=0 计成功）；⑤ `cleanup_steps[]` 预检/解析规则（动作白名单/能力/句柄/重复 cleanup）、`query` 引用未登记句柄 skip 且不计 `post_cleanup_total`；⑥ `task.json.cleanup` 与 `cleanup_summary` 统一字段（含 `pending`/`readback`）；⑦ `--resumable` 对终态任务拒绝；⑧ design §15.3 `writePlan.ts`/`types.ts` 与 db §9 摘要文档同步 | P2 全部实现任务；S5 独立验证 | 草案待 G1 复审 |
| contract-v2 草案 rev 2 | 2026-12-26 | G1 返工 Q1–Q15：① cleanup.steps 编译为 `WritePlan.cleanup_steps[]` 独立清理阶段，主步骤失败/取消仍总是执行（先清理阶段后 teardownAll），`cleanup_data` 未登记句柄 skip，回读失败语义与 `post_cleanup_readback` 定义；② `expect_rejection` 句柄统一规则（`reversible!=none` 必填）、预期 4xx 不登记句柄/不产生账本条目、意外 2xx 走正常写回读并登记清理；③ `task cancel` 四组合语义/退出码/`CANCEL_REQUESTED` 与默认 idle 兼容声明；④ 写任务执行阶段开始即写 `checkpoint.last_safe_state=EXECUTING`；⑤ `write_success_rate` 零条目预期拒绝用例口径与意外 2xx 账本回读；⑥ 恢复取消 blocker 改 `blocked:tool`；⑦ closure `cleanup.ok`/`pending`/`readback` 精确公式；⑧ 新增 `write-plans@1`/`cancel-request@1` Schema（共 24 Schema）；⑨ B1 无句柄回读（list 过滤）与 `cleanup.readback`；⑩ `--all` 能力取测试点∪写用例 claim 并集；⑪ 旧审批（无 `capability_hashes`）跳过 `environment` 相等/能力哈希校验；⑫ 修正勘误（`generated`/24 Schema/baseline-v2/§11.1）；⑬ `body_contains` 匹配语义；⑭ `--resumable` 前置收紧为含写用例且执行阶段已开始；⑮ 被中断 partial RunResult 与 `write-closure.cases[].status/completed` 归属 | P2 全部实现任务；S5 独立验证 | 草案待 G1 复审 |
| contract-v2 草案 rev 1 | 2026-12-26 | P2 增量：§5.4.1 启用 `data_prepare_cleanup` + 项目能力并入能力表；§5.4.2 写步骤证据存在规则；§5.4.3 写用例能力步骤与编译映射；§5.6 `task.json` `cleanup`/`cancellation`/`artifacts` 可选字段；§5.9 `cleanup-ledger@1`/`write-closure@1`；§6.3 写阶段恢复复核；§6.4 写审批 `environment` 解析与可选 `capability_hashes`；§6.5 `task cancel --resumable` + `cancel.request.json` + 响应扩展；§6.10 eval 写夹具 `write_approval`；§7 写计划/账本/闭环/取消请求文件；§9 兼容矩阵；§10 示例与 Schema 清单；不新增 ErrorCode/reason_code；旧用例 `case_hash` 与只读语义不变 | P2 全部实现任务（P2-1～P2-7）；S5 独立验证；根任务收口 | 草案待 G1 评审（G1 通过并归档后生效） |
