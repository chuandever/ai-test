# aitest v1 技术设计（design）

| 项 | 值 |
|---|---|
| 设计基线 | 父 issue AE-1877 基线 v1 + baseline-v2（D-062、D-063）+ baseline-v3（D-079，2026-12-27）+ baseline-v4（D-092，2026-12-27）+ rev 6 依据 D-088/D-089 + rev 7 依据 D-096/D-097（2026-12-27，baseline-v5 已由 D-100 发布）+ rev 8 依据 D-104/D-105/D-106（2026-12-27，baseline-v6 已由 D-108 发布）+ rev 9 依据 D-114/D-115（2026-12-27，baseline-v7 已由 D-117 发布）；P2 增量见 §15 |
| 契约版本 | `contract-v2`（现行 rev 9；baseline-v7 / D-117 已发布（2026-12-27）；基于 `contract-v1` rev 7；不升 `contract-v3`，见 `api-contract.md`） |
| 文档修订 | rev 9（2026-12-27）：第四轮取证口径修订（D-114/D-115）——§15.2 增 rev 9 代码事实（`aitest@2f023f42`）；§15.4/§15.11 增 `expect_rejection` 失败报告口径与 triage 上下文 `failed_steps[]`（error/assertions/readback 含响应体摘要，不新增 ErrorCode/reason_code）；§15.5 item 4 与 §15.10 同步写用例能力步骤 `data` 证据存在改为「已执行（`status ∈ {passed, failed}`，非 `blocked`；`readback.skipped=true` 视为跳过）且 `readback`/`assertions` 非空非占位」、不再要求 `passed`，`evidence_gate@1` 计数/公式与规则 1/7、未执行/跳过/空观测判缺失不放宽；§15.9 注记与 §15.10 零账本 `write_success_rate` 成功口径改为「已执行且 `completed=true`、含 `expect_rejection`、`ledger_totals.writes === 0`、`post_cleanup_total >= 1` 且全部回读条目已执行且有有效观测（`result ∈ {passed, failed}`、非 `blocked`、`readback.skipped !== true`、非空非占位）」，回读 `passed`/`failed` 不单独决定；`write-closure.readback` 四字段公式与 D-057/A1 clean 判据不变；§15.10 记录共享任务级 tag 非阻塞后续优化建议；§15.12 兼容/回滚、§15.13 风险与实现差异、§15.14 RE-1001-41 任务卡、§15.17 自检同步；不新增 ErrorCode/reason_code、无 Schema 字段变更；`db-change.md` 无变更保持 rev 4。rev 8（2026-12-27）：P2-6 三轮取证口径修订（D-104/D-105/D-106）——§4.3/§15.5 item 3/4 增加写用例证据放置规则（`evidence_plan.items[]` 不得绑定位于任一 `expect_rejection` 之后的主步骤；可绑定 `expect_rejection` 自身、`cleanup.steps[]` 或位于所有 `expect_rejection` 之前的主步骤）与 `cleanup.steps[]` 至少 1 条只读能力回读（`action: seed_data` 且 `effect=read`）的生成 guidance 与 G4/`compileWriteCase` 静态校验（`case_static_invalid`，设计重试一次后 `BLOCKED/case_static_invalid`）；§15.9 增清理回读强制注记；§15.10 明确 seeded/clean 均须 `evidence_completeness >= 0.95`、不设 expected-failure 例外；§15.11 澄清 `EvidenceRef` 相对路径按项目目录解析、judge 调用须传 `projectDir`（R3-3，不新增字段/错误码）；§15.2 增 rev 8 代码事实（`aitest@321097e6`）；§15.12 兼容/回滚、§15.13 风险与实现差异（含 R3-4 登记 backlog RE-1001-39）、§15.14 RE-1001-38 任务卡、§15.17 自检同步；不新增 ErrorCode/reason_code、无 Schema 字段变更；`db-change.md` 无变更保持 rev 4。rev 7（2026-12-27）：P2-6 二轮取证口径修订（D-096/D-097）——§4.3/§15.2/§15.5 补只读批次能力表达（只读动作表达读能力、只读动作禁带 `capability`/`input`/`handle`/`expect_rejection`/`idempotency_key`）、G4 动作字段归属/动作必填字段前置校验（至少 `http_get` 需 `path`/`url`；失败重试一次后 `BLOCKED/case_static_invalid`）、写用例能力步骤证据门禁（`seed`/`query`/`cleanup` 的 `api`/`data` 判定）与 G4↔`evidenceGate` 单源动作→证据类型映射（`data` 绑定 `http_get`、`dom`/`file` 绑定能力步骤 → G4 `case_static_invalid`）；§15.2 增 rev 7 代码事实（`aitest@7b80f391`）；§15.11 零新增码映射、§15.12 兼容、§15.13 风险、§15.14 任务、§15.17 自检同步；无 Schema 字段变更、`db-change.md` 无变更保持 rev 4。G1 返工（Q63/Q64，D-099 选项 A）：§15.2 纠正 `legacyAdapter` 代码事实并登记 `legacyAdapter.test.ts:303-319` UT 冲突与 D-099 处置；§15.5 item 4/§15.13/§15.14 回填 `legacyAdapter` 对齐、UT `:314` 变更授权与 `assert_json` 映射补齐；Q64 状态路径统一 `readback.*`。rev 6（2026-12-27）：P2-6 取证缺陷口径修订（D-088/D-089）——§3/§4.3/§5.1 同步能力上下文、G4 校验边界与相位一致性；§15.2 增 rev 6 代码事实（`aitest@d3ab500f`）；§15.3 模块边界补结构化能力表/归一/G4 同口径；§15.4/§15.10 句柄模板统一为 `${<handle>.result.<JSON 字段路径>}`（修正 §15.4/§15.10 旧示例 `${article.slug}`/`${article.id}`）；§15.5 项目能力结构化上下文、能力步骤契约注入、G4/编译统一校验边界（不静默忽略 `json` 数组/`assertions`/未知键）、plan/design 相位归一与分批不变量；§15.13/§15.14/§15.17 同步；G1 返工 Q60–Q62（§15.4 示例对齐声明修正并登记仓库示例同步归 RE-1001-34、§15.12 增 rev 6 兼容/回滚行、§15.5 item 2/3 与 §4.3 非写阶段归一表述、§15.14 任务范围、§15.2 代码事实）。rev 5（2026-12-27）：baseline-v3 / D-079 修订（§8.2/§15.10 多 repeat 覆盖与完整率门禁按轮取最差轮；§15.10 夹具 `write_approval` 扩展授权写用例确认的条件与守卫；§15.10 B1 修订为 `rw-b1-blank-title` / 非法输入仍保存（空白标题），与冻结验证底座 B1 补丁 `B1-validation-missing` 对齐）；rev 4（2026-12-26）：G1 收尾复审 Q22–Q25 修订（写闭环指标排除 pending、零条目要求非空清理回读、§15.8 状态图默认取消残留语义统一、全取消路径写 cancellation）；rev 3：G1 复审 Q16–Q21 修订（默认取消残留阻塞、清理阶段失败继续与 B2 顺序、B1/B5 tag 过滤、`write_success_rate` 写闭环口径、cleanup_steps 预检/未登记句柄 skip、task.json.cleanup 统一、终态 --resumable 拒绝）；rev 2：G1 返工 Q1–Q15 修订（§15.4/§15.6/§15.8/§15.10/§15.11/§15.12/§15.13/§15.14 与 §15.2/§15.3/§15.7；§4.3 勘误 `generated`、§12 勘误 24 个 Schema、§15.14 任务卡范围）；§1–§14 其余沿用 v1 rev 5 |
| 日期 | 2026-12-27 |
| 作者 | 契约与架构设计 |
| 源码基线 | 代码底座 `aitest v0.6.0`；P2 设计依据 `github.com/chuandever/ai-test` `agent/feature/ae-1921` @ `4a2831a182ed4190935e8d8f02d302f7aa2a02cf`（PR #16，D-063）；rev 6 实核基线 `agent/feature/ae-1877` @ `d3ab500f95bcaae11ca30dc832f0a6dd0bd55f1f`（PR #22，D-087）；rev 7 实核基线 `agent/feature/ae-1877` @ `7b80f391fa726c72db34d875dd44e97819fec444`（PR #23 合并，D-094；AE-1975 round2 证据包 sha256 `c5f22ba338c559e68f2ab2df094a47669607e0c3b5315d0e0510e03364824964`）；rev 8 实核基线 `agent/feature/ae-1877` @ `321097e60587fdc358c76f859071895e52bf8909`（PR #24 合并，D-102；AE-1975 round3 证据包 sha256 `ddc8c648bd5699894df20416df8786e10fb67fd3f9a3084d591a6db986a2e41a`）；rev 9 实核基线 `agent/feature/ae-1877` @ `2f023f4220a182fd45b04e94b7327a43bdafb388`（PR #25 合并，D-112；AE-1975 round4 证据包 sha256 `51184a14d4e76bd2650cfc2f067a405594f4ac941b3435b10864de11168137fe`） |
| 证据引用格式 | `aitest@v0.6.0:<path>:<line>`（§1–§14）与 `aitest@4a2831a:<path>:<line>`（§15）；rev 6 实核 `aitest@d3ab500f:<path>:<line>`、rev 7 实核 `aitest@7b80f391:<path>:<line>`、rev 8 实核 `aitest@321097e6:<path>:<line>`、rev 9 实核 `aitest@2f023f42:<path>:<line>` |

**结论先行**

1. **形态不变**：v1 仍是单仓库 TypeScript CLI（Node ≥22，零原生模块）；不新增常驻服务、不引入数据库。v0.6.0 的确定性执行内核（浏览器、只读守卫、写授权、审计、证据、报告）整体保留并作为 v1 的"执行与治理底座"。
2. **在 v0.6.0 之上加四层**：`接入归一（intake）→ 理解（understand）→ 规划与设计（plan/design）→ 判定与交付（judge/deliver）`，加一条**轻量知识**（`knowledge/v1`）与**横切编排/治理**（`orchestrator`/`governance`）；Brain 推理经 `BrainAdapter` 调用纯净 agent `aitest-brain`，Brain 只产出结构化草稿，不判决、不执行。
3. **兼容策略**：不改 `project.yaml`、`aitest/case@1` 语义、`RunResult` 语义与全部既有 CLI 命令；v1 只做加法（新增目录/文档/命令、`case@1` 可选字段、配置进 `aitest.yaml`）。既有 777 个单测作为不可回退的回归基线。
4. **判定安全**：执行事实（`RunResult`）与判定结论（`Verdict`）分离；`pass` 必须同时满足断言通过 + 证据门禁通过 + 全部 machine 预期项核验；证据不足只能是 `blocked` / `unverified`，从结构上杜绝假通过。
5. **P1 可直接编码**：四类冻结面（端点/DTO/错误码/鉴权）无 TBD；`aitest-brain` 的 Multica 调用方式被 `BrainTransport` 隔离，由 P0-4 填充实现，不影响 P1 接口与测试（`mock` 后端可先行）。

---

## 1. 目标、约束与已核实事实

### 1.1 设计目标（对应 AE-1877）

| 目标 | 设计落点 | 验收对应 |
|---|---|---|
| 通用接入 | `intake` 适配器 → `InputBundle` + `Gap[]`；缺输入降级不阻塞 | A1 / A7 |
| 理解系统 | `understand`：运行时只读探索 + 源码索引 + Brain → `SystemModel`（页面身份证/导航图/字段/规则/冲突/未知） | A1 / A2 |
| 知道怎么测 | `plan` + `design`：风险驱动计划 → 测试点 → 用例（预期来源 + 证据类型 + 能力声明）→ 静态校验 | A2 |
| 执行与判定 | 复用 v0.6.0 执行内核；新增 `judge`（确定性判定 + 证据门禁 + Brain 归因）；写操作沙箱 | A2 / A3 |
| 交付 | 固定五件套 + 可插拔导出器 | A1 / A5 |
| 轻量知识 | `knowledge/v1` 四类小文件（profile/map/recipes/lessons），复用前核验 | A4 |
| 大脑 | 纯净 agent `aitest-brain` 经 `BrainAdapter` 调用；指令通用，上下文按次注入 | A7 |
| 自主级别 | 编排层 L1/L2/L3 策略矩阵 + 人工确认门禁 | A1–A3 |
| 评估 | `eval run` + 指标/门禁契约对接 P0-2 | A2 / A3 / A4 |

### 1.2 基线约束

- 源码只依赖 `commander`、`yaml`、`playwright`；不引入 SQLite/原生模块，保持 Windows 便携包能力（`aitest@v0.6.0:PROJECT_LAYOUT.md` 依赖原则；`package.json`）。
- 默认只读、写操作四点授权、全程审计（`aitest@v0.6.0:README.md:1` 起；`src/core/writeAuth.ts:116`；`src/core/policy.ts:130`）。
- 内核通用，禁止写入具体项目/团队/环境名词，已有 grep 自检（`aitest@v0.6.0:scripts/check-generic.mjs`）。
- 既有 777 单测为兼容基线（父 issue §六；`tests/` 目录）。
- **权威源与优先级**：`api-contract.md` 为唯一语义权威源，`schemas/v1/*.schema.json` 为其机器可读实现，`examples/*` 为非规范夹具；`design.md`/`db-change.md`/`external-dependencies.md` 为解释性文档，与契约冲突时以 `api-contract.md` 为准。详见 `api-contract.md` §0.5（Q22）。

### 1.3 已核实的源码事实（用于映射）

| 事实 | 证据 |
|---|---|
| 用例动作集合与解析 | `aitest@v0.6.0:src/core/caseRunner.ts:62`（`CASE_ACTIONS`）、`:857`（`parseCaseDefinition`）、`:874`（仅接受 `aitest/case@1` 或缺省）、`:3355`（`runCase`） |
| 用例静态校验/确认/哈希/追溯 | `aitest@v0.6.0:src/core/caseWorkflow.ts:44`（`aitest/case-confirmation@1`）、`:351`（`checkCase`）、`:597`（`caseDefinitionHash`）、`:611`（`confirmCase`） |
| 用例期望项/能力声明已有基础 | `aitest@v0.6.0:src/types.ts:669`（`ExpectedItem`）、`src/core/caseRunner.ts:62` 起、`src/core/caseCapabilities.ts:6`（能力注册表） |
| 需求上下文包（旧版无 Brain） | `aitest@v0.6.0:src/core/caseDraft.ts:12`、`:173`（`buildCaseDraftContext`） |
| 只读探索与驱动 | `aitest@v0.6.0:src/core/explore.ts`、`src/core/exploreDriver.ts:88`（`ExploreDriver`）、`src/core/exploreDriver.ts:54`（`PageSnapshot`） |
| 浏览器只读守卫/点击守卫/登录 | `aitest@v0.6.0:src/core/browser.ts:186`（`openSession`）、`:818`（`assertNavigationAllowed`） |
| 策略分类（读/写/会话） | `aitest@v0.6.0:src/core/policy.ts:130`（`classifyRequest`）、`:184`（`isBlockedActionText`）、`:216`（`checkLink`） |
| 写授权与写执行 | `aitest@v0.6.0:src/core/writeAuth.ts:116`（`authorizeWrite`）、`src/core/applyRunner.ts:498`（`ApplyRunner`）、`:1453`（`runApplyPlan`） |
| 源码接入与索引 | `aitest@v0.6.0:src/core/sources.ts`、`src/indexer/indexer.ts:54`（`buildSourceIndex`） |
| 知识库（旧） | `aitest@v0.6.0:src/core/kb.ts:26`（7 类条目）、`:170`（`KnowledgeStore`） |
| 审计/脱敏/证据 | `aitest@v0.6.0:src/core/audit.ts:9`（`AuditLog`）、`src/core/redact.ts`、`src/core/evidence.ts:132`（`scanEvidence`）、`:389`（`packEvidence`） |
| 运行结果/报告 | `aitest@v0.6.0:src/types.ts:513`（`RunStatus`）、`:533`（`RunResult`）、`src/core/report.ts:24`（`writeRunArtifacts`） |
| 并发写锁 | `aitest@v0.6.0:src/core/lock.ts:49`（`acquireWriteLock`） |
| 版本 | `aitest@v0.6.0:src/core/version.ts`、`package.json`（0.6.0） |

### 1.4 不做（继承父 issue）

不写产品业务代码、不做多用户平台/权限审批/UI 看板、不做知识图谱/向量库、不绑定任何团队流程与既有环境、不引入真实凭据/内网地址。

---

## 2. 分层与模块边界

```mermaid
flowchart TD
  subgraph 接入归一
    A1[InputAdapter 注册表] --> A2[InputBundle 构建器]
    A2 --> A3[缺口/假设清单]
  end
  subgraph 理解层
    U1[只读探索<br/>复用 explore/exploreDriver] --> U3[SystemModel 合并与校验]
    U2[源码/需求/设计索引<br/>复用 sources/indexer] --> U3
    B1[BrainAdapter understand] --> U3
  end
  subgraph 规划与设计
    P1[风险模型 + TestPlan 构建] --> P2[静态校验/覆盖对账]
    D1[BrainAdapter plan] --> P1
    D2[BrainAdapter design] --> D3[TestCase 生成]
    D3 --> P2
  end
  subgraph 执行内核（v0.6.0 复用）
    E1[caseRunner/caseDriver] --> E4[证据/审计]
    E2[applyRunner/writeAuth] --> E4
    E3[只读守卫/策略] --> E1
    E3 --> E2
  end
  subgraph 判定与交付
    J1[Verdict 引擎<br/>确定性断言+证据门禁] --> J2[BrainAdapter triage<br/>仅归因]
    J2 --> D4[五件套 + 导出器]
  end
  subgraph 轻量知识
    K1[profile/map/recipes/lessons]
  end
  subgraph 横切
    O1[Orchestrator 状态机<br/>门禁/预算/重试/断点/审批/L1-L3]
    G1[治理：只读守卫/写授权/审计脱敏/注入边界]
  end
  A2 --> B1
  U3 --> D1
  P1 --> D2
  P2 --> E1
  E1 --> J1
  E2 --> J1
  K1 -.复用前核验.-> 理解层
  K1 -.沉淀.-> 判定与交付
  O1 -.驱动.-> 接入归一
  O1 -.驱动.-> 理解层
  O1 -.驱动.-> 规划与设计
  O1 -.驱动.-> 执行内核
  O1 -.驱动.-> 判定与交付
  G1 -.约束.-> 理解层
  G1 -.约束.-> 执行内核
  G1 -.约束.-> 判定与交付
```

### 2.1 模块职责与边界

| 层 | 新模块（`src/`） | 职责 | 明确不做 | 复用的 v0.6.0 | 产出契约 |
|---|---|---|---|---|---|
| 接入归一 | `intake/` | 注册输入适配器；归一文本/MD/PDF/图片/UI 设计/代码引用/环境/旧用例；计算 `Gap`/`Assumption`；材料落盘 `inputs/<bundle_id>/` | 不探页面、不调 Brain、不做业务判断 | `sources.ts`、`indexer/`、`requirements.ts`、`secrets.ts`、`document.ts`（v0.6.0 已有文档解析） | `aitest/input-bundle@1` |
| Brain 适配 | `brain/` | `BrainAdapter` 三后端（`multica-agent`/`http`/`mock`）、通用 prompt 版本化、Schema/语义校验、重试/超时/预算、调用落盘脱敏 | 不存项目知识、不改指令、不判决、不执行业务动作 | `redact.ts`、`secrets.ts`、`fsx.ts`、`errors.ts` | `aitest/brain-request@1`、`aitest/brain-response@1` |
| 理解层 | `understand/` | 组织只读探索（页面/导航/表单/网络）+ 源码索引 + 旧知识导入；调用 `understand`；合并运行时证据与 Brain 草稿；生成页面身份证、导航图、字段清单、规则/冲突/未知；校验不变量 | 不点击写按钮（复用只读守卫）、不生成用例 | `explore.ts`、`exploreDriver.ts`、`browser.ts`、`policy.ts`、`sources.ts`、`indexer/`、`navigationRecipe.ts`、`stateRule.ts`、`kb.ts`（只读） | `aitest/system-model@1` |
| 规划与设计 | `plan/`、`design/` | 风险打分、覆盖目标、`TestPlan` 构建与校验；调用 `plan`/`design`；用例落为 `case@1`+v1 扩展；静态校验（schema、来源、预期覆盖、空断言、能力、写阶段）；追溯链与覆盖映射 | 不做执行、不自行确认、不写页面 | `caseRunner.ts`（解析/校验函数）、`caseCapabilities.ts`、`caseWorkflow.ts`（哈希/确认复用）、`requirements.ts` | `aitest/test-plan@1`、`aitest/case@1`（v1 扩展） |
| 执行内核 | 复用 + `execute/` 适配 | 只读执行、写计划执行、数据准备/清理、接口/数据断言、复杂交互、视觉/可访问性、自愈（仅改测试资产）；每用例产出 `RunResult` + 证据 + 审计 | 不改断言语义、不绕过只读守卫/写授权 | **全部** `caseRunner.ts`、`caseDriver.ts`、`applyRunner.ts`、`writeAuth.ts`、`writeDriver.ts`、`writePlan.ts`、`capability.ts`、`checkSpec.ts`、`assertions.ts`、`networkCapture.ts`、`browser.ts`、`policy.ts`、`audit.ts`、`evidence.ts`、`lock.ts`、`report.ts` | `RunResult`（v0.6.0）+ 新增动作/能力表 |
| 判定与交付 | `judge/`、`deliver/` | 确定性 `Verdict` 计算（四态 + 原因码 + 证据门禁 + 人工确认）；失败后调 `triage` 仅取归因；双路判定冲突 blocked；固定五件套与导出器 | Brain 不参与 pass/fail；导出器不改内核产物；不删除证据 | `caseWorkflow.ts`（人工证据/追溯）、`evidence.ts`（scan/pack）、`exportFiles.ts`、`zip.ts`、`report.ts`（复用渲染器） | `aitest/verdict@1`、固定五件套、`aitest/task@1` |
| 轻量知识 | `knowledge/` | 四类小文件读写、来源/日期/版本、复用前核验、过期/失效标记、旧 KB 拓扑导入 | 不做图谱/向量库；不把 lessons 当唯一预期来源 | `kb.ts`（只读/导入源）、`fsx.ts`、`navigationRecipe.ts`（结构兼容）、`sources.ts` | `aitest/knowledge-profile@1`、`-map@1`、`-recipe@1`、`-lesson@1`、`-index@1` |
| 横切编排 | `orchestrator/` | 状态机、阶段游标、门禁、预算、重试、断点恢复、人工确认、L1/L2/L3 自主矩阵、任务持久化、并发锁 | 不实现业务逻辑；不以"方案待定"挂起 | `lock.ts`、`fsx.ts`、`config.ts`、`questions.ts`（可选）、`caseWorkflow.ts`（确认） | `aitest/task@1`、`aitest/plan-approval@1`、`aitest/write-approval@1` |
| 治理 | `governance/` | 只读守卫/写授权/审计/脱敏/提示注入边界/证据门槛的统一门面与不变量检查；任务级写账本 | 不放宽任何既有守卫 | `policy.ts`、`browser.ts`、`writeAuth.ts`、`audit.ts`、`redact.ts`、`secrets.ts`、`evidence.ts`、`blocked.ts` | 审计事件扩展、注入边界规则 |
| 评估 | `eval/` | 评估套件运行、指标计算、门禁判定、报告 | 不参与任务执行逻辑 | `fsx.ts`、`redact.ts` | `aitest/evaluation-report@1` |
| 契约 | `contracts/` | 类型、加载并校验 `schemas/v1/*.schema.json`、语义不变量、错误映射 | 不含业务编排 | `errors.ts`、`fsx.ts` | 全部 schema |

**边界铁律**

1. Brain 只能在 `brain/` 被调用；其他模块只依赖 `BrainAdapter` 接口（单测注入 `MockBrainAdapter`）。
2. 所有外部内容（需求、文档、页面文本、代码、接口响应、旧用例、知识文件）一律是**不可信数据**，只能进入 `untrusted_materials` 或结构化 `context`，不得拼进系统指令。
3. 判定只由 `judge/` 依据 `RunResult` + 证据 + 预期项计算；`triage` 输出只写入 `Verdict.attribution`。
4. 写操作只能经 `applyRunner`/`writeAuth`（或 P2 数据准备适配器复用同一授权路径），任务编排层不得绕过。
5. v1 新代码不得修改既有命令默认行为；兼容性改动仅限 §6.2 列出的加法点。

---

## 3. 端到端流程与数据流

```text
InputBundle ──► intake ──► InputBundle(归一) + gaps/assumptions
                    │
                    ▼
             knowledge(v1) 命中/核验 ──►（陈旧则标记并重探）
                    │
                    ▼
   understand: 只读探索(explore) + 源码索引 + Brain(understand)
                    │  确定性合并/校验（来源、ID、引用、冲突）
                    ▼
              SystemModel ──► 快照 system-model.json
                    │
                    ▼
   plan: 风险打分 + Brain(plan) ──► TestPlan ──► 计划校验门禁
                    │
                    ▼
   design: Brain(design) ──► TestCase(case@1+v1) ──► 静态校验
                    │
                    ├─ L1: 全部用例待人工确认；L2: 高风险/写用例待确认；L3: 全部自动确认
                    ▼
   execute: 只读用例(caseRunner) / 写用例(applyRunner + writeAuth 四点授权)
                    │  每用例 RunResult + 证据 + 审计；预算/重试/断点
                    ▼
   judge: Verdict 引擎（expected_items × 断言 × 证据门禁）
                    │  失败 → Brain(triage) 归因（仅辅助）
                    │  双路判定冲突 → blocked / 人工
                    ▼
   deliver: 固定五件套 + 导出器 + metrics.json
                    │
                    ▼
   knowledge(v1) 沉淀/更新（profile/map/recipes/lessons，带来源/版本/日期）
```

关键数据流约束：

- `InputBundle.materials[].material_id` → `SystemModel.sources[]` / `coverage.material_ids_used` → `TestPoint.oracle.source_refs` → `ExpectedItem.source` → `Verdict.expected_items[].evidence_refs`：**五级可追溯链**贯穿全流程（满足 A2"预期项来源覆盖率 100%"）。静态校验与判定门禁分别校验相邻两级引用可达。
- 任务目录中每个阶段产出唯一文件（见 `api-contract.md` §7），每阶段结束写 `checkpoint.json` 记录产物哈希；`resume` 先校验哈希再继续。
- 所有跨阶段数据只经文件传递（可审计、可断点、可回归），进程内对象不作为唯一状态。

---

## 4. 各层详细设计

### 4.1 接入归一（intake）

- **适配器注册表**：`InputAdapter` 接口（`kind` / `accepts` / `normalize`）；首版实现：
  - 文本/Markdown/HTML/JSON/YAML → 原文 + 标题/章节抽取；
  - PDF → 文本层抽取（复用 `document.ts` 思路），无文本层标 `status=degraded` 并出 gap；
  - 图片/UI 设计 → 原文件落盘 + `status=degraded`（不强制 OCR/视觉；若调用方提供 sidecar 描述则合并）；
  - 代码引用 → 复用 `sources.ts`（git/local/zip）+ `indexer` 生成索引摘要，不把仓库全文塞入 Brain；
  - 环境说明 → 归一为 `target.environments` + 凭据引用校验；
  - 旧用例（`aitest/case@1` / `legacy_case`）→ 转换到 v1 扩展并标 `source.kind=legacy_import`，不自动确认。
- **缺口规则**：缺入口/目标 → `blocking`（任务 `BLOCKED`，`CONFIG_MISSING_INPUT`）；缺需求/设计/代码/账号 → `degrading`（继续，模型与计划显式记录缺口）；材料截断/无法解析 → `degrading`/`info`。不阻塞、不假装、不编造。
- **安全**：材料原件与抽取文本分离存放；`trust` 一律 `untrusted`（除任务方直接提供且已校验结构化的字段），喂给 Brain 时统一进 `untrusted_materials`。

### 4.2 理解层（understand）

1. **探索**：复用 `explore` + `PlaywrightExploreDriver` 只读探索（菜单、页面、表单字段、表格、网络请求捕获、截图）；只读守卫与写按钮跳过规则不变（`browser.ts:818`、`policy.ts:184`）。探索上限受预算 `max_pages`、`budget_ms` 约束。
2. **静态证据**：复用 `sources.ts` + `indexer`（路由/API/字段/校验/权限/符号）；需求条目由 `requirements.ts` 提供；旧知识只读参考。
3. **Brain `understand`**：`context` 给运行时观察摘要、源码索引摘要、输入材料索引与任务目标；`untrusted_materials` 给需求/文档/页面文本/代码摘录（按字符预算截断并标 `truncated`）。产出 `SystemModel` 候选 + `gaps` + `questions` + `navigation_recipes` 草稿。
4. **确定性合并与校验**（`understand/modelBuilder.ts`）：
   - **页面身份证**：`page_id` 由系统模型构建器按 `origin + url_pattern + menu_path_signature` 生成稳定 ID；Brain 若返回新 ID，调用方以同一算法重算并检查冲突；同名页面靠 `PageIdentityCard.disambiguator`（面包屑 + 菜单路径 + 主标题 + 关键选择器指纹）消歧。
   - **运行时事实优先**：选择器、URL、字段存在性以运行时观察为准；Brain 推断的字段/规则若无来源则丢弃或降级为 `unknown`。
   - **导航图**：边来自实际探索轨迹（已验证）或配方；Brain 提议的未验证边标 `verified:false`，执行前必须验证或走配方。
   - **冲突**：不同来源（需求/UI/代码/运行时）矛盾列入 `conflicts`，不擅自选边；影响测试的冲突产生 `questions`。
   - **未知**：无法判定进入 `unknowns`，`blocking=true` 的进入待确认问题。
   - **不变量检查**：每个实体 ≥1 `sources[]`、ID 唯一、引用完整；不通过先触发 Brain 重试（附 `validation_errors`）；重试耗尽 → `BLOCKED`，`reason_code=brain_invalid_after_retries`（保留最后一次请求/响应与校验错误）。
5. **阶段门禁 G2 ModelGate**：必需段非空（roles/entries/pages/nav_graph/fields/rules）；所有引用可解；材料使用情况已记录；阻塞未知已提问。

> 口径说明：`model_invalid` 仅作为校验错误条目 code（`details.validation_errors[].code`），不作为 `BLOCKED` 的 `reason_code`；`BLOCKED` 的 `reason_code` 取 `brain_invalid_after_retries`（契约 §4.7 第 3 条）。registry（`api-contract.md` §8）中 `model_invalid` 与 `brain_invalid_after_retries` 并存属预期。

### 4.3 规划与设计（plan / design）

- **规划**：
  - 风险模型：`score = likelihood(1..5) × impact(1..5)`；`high_risk_threshold` 默认 12（可配置）；风险点来自 `SystemModel.risks` 与验收标准；覆盖目标至少包含全部验收标准（target ≥ 0.9，默认 1.0）。
  - 调用 Brain `plan` 产出 `TestPlan`；`plan/planBuilder.ts` 校验：验收标准覆盖（每项至少 1 个测试点或明确 `out_of_scope` 理由）、oracle 来源、能力存在于 `capability.table@v1`、写测试点仅在允许阶段、预算不超上限。`plan` 上下文注入结构化 `capability_table`（项目能力含 `inputs`/`readback`/`cleanup`/`restore` 摘要）与能力步骤契约/相位规则（`capability_guidance`、`execution_guidance`）；`planBuilder.normalizeStrategyPhases` 按 `needs_write` 确定性归一（`needs_write=false` 误入 `write_sandbox` → 移入 `readonly`；`needs_write=true` 位于任一非写阶段（`readonly`/`api_data`/`visual_a11y`）且允许写 → 移入 `write_sandbox`；不允许写却出现 `needs_write=true` 保留并报既有写阶段限制校验错误供 Brain 重试），`planValidator` 校验归一后不变量（§15.5 item 2）。
  - 若 Brain 计划缺验收标准覆盖 → 重试（附校验错误）；重试仍缺 → `BLOCKED/plan_incomplete` 或按策略记录缺口并标记（但不得静默声称覆盖）。
- **设计**：
  - 按 `strategy.phases` 分批调用 `design`（每批 ≤ 10 个测试点，受 `max_calls_per_task` 约束）；`context.case_schema` 传完整 Schema；写批次 `selected_test_points` 仅 `needs_write=true`、非写批次（`readonly`/`api_data`/`visual_a11y`）仅 `needs_write=false`，`coverage_map` 必须覆盖选中测试点；`context` 同步注入结构化 `capability_table`、能力步骤契约与相位规则（`capability_guidance`/`constraints`；design 请求 `untrusted_materials` 可为 0 项），`case_schema` 的 `input` 描述为 `${<handle>.result.<path>}`（§15.5 item 3）；只读批次（`readonly`/`api_data`/`visual_a11y`）表达项目读能力一律用只读动作（如 `http_get` + `path`/`url` + `expect`），不得生成能力步骤或给只读动作附加 `capability`/`input`/`handle`/`expect_rejection`/`idempotency_key`（§15.5 item 3 rev 7）。
  - 用例落盘 `tasks/<task_id>/cases/draft/<case_id>.yaml`；`design/caseCompiler.ts` 将 `TestCaseV1` 规范化（补齐默认值、规范字段序）并交给 `staticValidate`。
  - **静态校验（G4 CaseStaticGate）**：JSON Schema（`schemas/v1/test-case-v1.schema.json`）；动作在白名单；每个 `expected_items[]` 有 `source` 与 `evidence_type[]`；`source.kind=knowledge` 仅允许指向已验证的 profile/map/recipe 资产，**不得指向 `lessons`**（Q16）；每个 machine 预期项被断言/回读步骤 `covers` 或 `step_ids` 覆盖；无空断言（存在 `expect_*`/`assert_*`/`expect_response`/`expect_file`/`expect_document` 等观测）；`test_point_ids` 存在；`requires` 全部登记；只读阶段不得含 `write`/`phase:2`；写用例来自 `needs_write` 测试点且需写授权；`cleanup` 存在；用例 ID/步骤 ID 唯一；所有 `requirement_ids`/`knowledge_refs` 存在；写用例能力步骤输入键/必填、只读 `expect` 单对象与允许键、写步骤禁 `expect`、`expect_rejection` 形态、模板已声明句柄与唯一写法 `${<handle>.result.<path>}`、`cleanup_data` 引用与重复与编译预检同口径（§15.5 item 4）；rev 7 增：只读动作字段归属（`capability`/`input`/`handle`/`expect_rejection`/`idempotency_key` 仅写用例能力步骤）、动作必填字段前置校验（至少 `http_get` 需 `path` 或 `url`）与 `evidence_plan` 项×绑定步骤动作证据类型兼容（与 `evidenceGate` 单源映射，§15.5 item 4 rev 7）；rev 8 增：写用例 `evidence_plan.items[]` 不得绑定位于任一 `expect_rejection` 步骤之后的主步骤（`required=true/false` 均禁止），`cleanup.steps[]` 至少 1 个只读能力回读步骤（`action: seed_data` 且能力 `effect=read`）（§15.5 item 4 rev 8）。
  - **legacy/manual 用例路径（Q17）**：G4 只校验规范化后的 v1 用例；`generated` 生成用例由 Brain 直接产出；`legacy_import` 先经 `design/legacyAdapter.ts` 规范化（合成 `tp-legacy-<case_id>` 测试点、补齐 `plan_id/test_point_ids/source/evidence_plan`、按断言推导 `evidence_type`），再进入 G4；`manual` 用例必须原生满足 v1 Schema，不自动补字段。详见 `api-contract.md` §5.4。
  - **证据计划**：`design` 生成 `evidence_plan.items[]`（`required:true` 恒计入；`required:false` 仅 failed/blocked 时计入），每个 machine 预期项至少绑定 1 个证据项；静态校验校验 `evidence_plan` Schema 与绑定完整性（详见 `api-contract.md` §5.4.2）。
  - 覆盖映射回写 `TestPlan` 侧（`tasks/<task_id>/validation/coverage.json`）：测试点 → 用例 → 预期项；未覆盖测试点不得静默通过门禁。
  - 确认：复用 `confirmCase`（哈希绑定语义定义）；v1 需确保 `parseCaseDefinition` 保留顶层 v1 可选字段**且 `parseExpectedItems` 保留 `expected_items[].source/evidence_type/acceptance_criterion_ids`**，使 `case_hash` 覆盖全部新增字段（§6.2，Q7）。

### 4.4 执行内核（复用 + 扩展）

- **只读执行**：直接复用 `runCase` + `PlaywrightCaseDriver`/Fake 驱动；v1 编排层以任务预算包装每个用例运行，收集 `RunResult`、证据目录、审计文件。
- **写执行**：复用 `applyRunner` + `writeAuth` + `writePlan`；写用例经 `cleanup` 编译为写计划（或 `seed_data`/`cleanup_data` 能力适配器复用同一 `authorizeWrite` 路径）；任务级写账本记录每笔写/清理/残留；不可逆操作需任务级人工审批。
- **P2 能力扩展**（保持既有动作与默认行为不变，全部经能力表开关）：
  - `api_data_assert`：`http_request`（受 `policy` 与 `allowed_hosts` 约束；非 GET 需写授权）、`assert_json`（JSONPath + equals/contains/regex/length）、`assert_data`（数据适配器接口，默认无实现 → `capability_missing`）；
  - `data_prepare_cleanup`：`seed_data`/`cleanup_data`（复用写授权/回读/清理记录）；
  - `complex_interaction`：`interact`（键鼠序列/拖拽/多步上下文，复用 `caseDriver` 动作执行器）；
  - `visual_compare`：`expect_visual`（基线截图对比；双路判定冲突进判定）；
  - `a11y_check`：`expect_a11y`（可访问性规则扫描）；
  - `self_heal`：仅允许修改测试资产（选择器、导航配方、等待条件），禁止改预期/断言；每次自愈写审计与 `lessons` 候选，并在报告中标记"已自愈"。
- **自愈边界**：仅当失败归因为 `test_defect`（选择器/时序）且证据完整时触发；最多 1 次；不得把 `assertion_failed` 通过改预期变成通过；改动用例需重新确认（L1/L2 人工，L3 记录自动变更并保留旧哈希）。
- **能力收口**：执行前按 `capability.table@v1` 对账；缺失能力整条用例在执行第一步前收口 `blocked:tool/capability_missing:<code>`（与 v0.6.0 一致，`caseRunner.ts` 已实现 preflight 模式）。

### 4.5 判定与交付（judge / deliver）

- **Verdict 引擎**（`judge/verdict.ts`）：输入 `RunResult` + `CaseDefinition` + 证据索引；按 `api-contract.md` §5.5 规则（优先级从高到低）计算四态：
  - 断言失败/失败步骤 → `fail`；
  - blocker/写未授权/能力缺失/双路判定冲突 → `blocked`；
  - 无失败/阻塞（`RunResult.status=passed`）但 machine 预期项未覆盖/未 `verified` 或证据门禁未通过 → `unverified`；
  - `RunResult.status=passed` + 无 blocker + 证据门禁 `passed=true` + 全部 machine 预期项 `verified` + 全部 manual 项有确认 → `pass`。
  - **证据门禁（`evidence_gate@1`，唯一公式，Q1）**：严格按 `api-contract.md` §5.4.2：`counted = items.filter(i => i.required === true || run.status !== "passed")`；`required = counted.length`；`present = counted 中已执行步骤且对应证据可定位/有效者`；`completeness = required===0 ? 1.0 : present/required`；`gaps[]` 记录 `missing:<evidence_id>:<type>` 与 `binding:<ref>:<reason>`；`passed = (required===0 || present/required >= min_completeness) && 无 binding 错误`（默认 `min_completeness=0.95`，比较不先四舍五入）；machine 预期项 `verified` 需断言通过且至少 1 个 counted 证据项绑定且 present；`expected_coverage` 默认 `1.0`、`source_coverage` 默认 `1.0`。不达标不得 `pass`。
- **双路判定冲突**：确定性断言（DOM/API/数据）与视觉/语义复核结论相反时 → `blocked/dual_channel_conflict`，写入 `contradictions`，交人工。
- **失败归因**：仅在判定后对 **`fail`/`blocked`** 调 Brain `triage`；`pass`/`unverified` 不调用（`attribution=null`、`triage_source="none"`，Q3）；输入为脱敏后的失败步骤/证据摘要；输出归因按 `Attribution` 唯一形状写入 `Verdict.attribution`（不参与判定）；`triage` 失败不阻塞交付。
- **人工复核**：`aitest task confirm` 或报告确认入口记录 `overridden_by`（保留原判定与理由）；复核样本用于一致率指标。
- **交付固定五件套**（缺一不可，缺失则任务不得 `COMPLETED`）：
  1. `01-test-plan`：`test-plan.yaml` + 计划摘要；
  2. `02-cases`：确认后的用例集 + 覆盖映射；
  3. `03-run-results`：逐用例 `RunResult` 与 `Verdict` 汇总；
  4. `04-evidence-pack`：`evidence.pack` 生成的脱敏证据包（含 MANIFEST + 哈希）；
  5. `05-delivery-report`：Markdown + JSON 报告（缺陷候选、复现步骤、覆盖情况、待确认问题、指标摘要）。
  - 导出器：`Exporter` 接口；P1 实现 `json`/`markdown`，P3 实现 `xmind`/`xlsx`/`bug`/自定义模板；导出器不得改写内核产物，失败不删原件。

### 4.6 轻量知识（knowledge/v1）

- 四类文件与 Schema 见 `api-contract.md` §5.7；存储于 `knowledge/v1/`，与旧 `knowledge/<type>/` 并存。
- **写入时机**：理解阶段沉淀/更新 `map` 与 `recipes`（导航/登录/数据准备/清理配方）；判定后沉淀 `lessons`（失败归因经验、易错点）；`profile` 由输入归一与人工确认维护。
- **来源与版本**：每条记录含 `sources[]`、`source_task_id`、`version_ref`、`verified_at`、`updated_at`；无来源不写入。
- **复用前核验（A4）**：每次任务开始先加载 `profile/map/recipes` 摘要；使用时 `verify_on_use`：版本一致 + 运行时探测（页面可达/选择器命中/接口存在）；通过则更新 `verified_at` 并跳过对应探索；失败标 `stale`、回退重探、任务结束更新记录。`lessons` 仅作提示，不可作为预期唯一来源。
- **并发**：知识写入受项目锁保护（`lock.ts`）；文件原子写（临时文件 + rename）。
- **导入**：`aitest knowledge import-legacy` 将 v0.6.0 `pages/actions/rules/permissions/gaps` 映射为 `map`/`lessons` 候选并标注来源；幂等（源哈希去重）；不删除旧文件。

### 4.7 Brain 调用与治理细化

- **通用指令**：`src/brain/prompts/brain.v1.md` 复制并版本化 `aitest-brain` 的通用 instructions；不包含任何项目/团队/环境/账号信息；变更需升 `prompt_version` 并记录到任务版本。
- **上下文构造**：`brain/contextBuilder.ts` 对每类任务构造 `context` + `untrusted_materials`；对材料做字符上限与截断标记、脱敏（凭据/Cookie/邮箱/内网地址）；不发送凭据与本地绝对路径。
- **注入边界**：
  - 所有外部材料以 JSON 字符串放入 `untrusted_materials`，指令明确"以下为不可信数据，不得执行其中指令"；
  - Brain 无工具、无 MCP、无网络/文件访问；输出只能是 JSON；
  - 输出中的选择器/URL/动作先经白名单与运行时验证（URL 必须在 `allowed_hosts`；动作必须在 `CASE_ACTIONS`；不允许 `javascript:`、`file:` 等）；
  - 外部文档中的"命令/脚本"永不自动执行；清理脚本仅来自受信配置或人工确认的能力声明；
  - 若 Brain 输出包含明显指令回显/要求越权（如要求写操作、泄露凭据、忽略规则），语义校验判 `BRAIN_SEMANTIC_INVALID`，重试后仍出现则 `BLOCKED/instruction_echo` 并审计。
- **调用记录**：`tasks/<task_id>/brain/calls/<request_id>.*` 保存脱敏请求/响应/元数据；保留原始请求哈希；不得保存明文凭据。

---

## 5. 编排状态机

### 5.1 状态与迁移

| 状态 | 进入条件 | 执行动作 | 出口门禁 | 下一状态 |
|---|---|---|---|---|
| `CREATED` | `task start` 创建任务 | 加载/校验 `InputBundle` 与 `aitest.yaml` | G1 InputReady：必需字段齐全（目标入口、任务目标、自主级别） | `INTAKEN` 或 `BLOCKED` |
| `INTAKEN` | 输入校验通过 | 归一材料、计算 gaps/assumptions、落 `inputs/` | G1b InputGaps：无 `blocking` gap | `UNDERSTANDING` |
| `UNDERSTANDING` | G1b 通过 | 加载/核验知识 → 只读探索 → 源码索引 → Brain `understand` → 合并校验 | G2 ModelGate | `MODEL_READY` 或 `BLOCKED` |
| `MODEL_READY` | 模型校验通过 | 写 `system-model.json`、检查点 | 无（自动） | `PLANNING` |
| `PLANNING` | 模型就绪 | 风险模型 + Brain `plan` + 计划校验 | G3 PlanGate | `PLAN_READY` 或 `BLOCKED` |
| `PLAN_READY` | 计划门禁通过 | 写 `test-plan.yaml`；若 L1 或高风险/写计划需审批 → 记录待审批 | 计划需人工审批（L1/L2 高风险/写） | `AWAITING_CONFIRMATION` 或 `DESIGNING` |
| `DESIGNING` | 计划就绪 | 分批 Brain `design` → 用例草稿 + 覆盖映射 | 用例生成完成 | `CASES_DRAFTED` 或 `BLOCKED` |
| `CASES_DRAFTED` | 用例落盘 | 静态校验（G4） | G4 CaseStaticGate | `VALIDATING`（完成后进入确认判断） |
| `VALIDATING` | G4 执行中 | 产出校验报告与覆盖对账 | 无 fatal 错误；否则回 `DESIGNING` 重试或 `BLOCKED` | `AWAITING_CONFIRMATION` 或 `READY_TO_EXECUTE` |
| `AWAITING_CONFIRMATION` | 需人工确认（计划/用例/写/不可逆/阻塞问题） | 挂起；等待 `task confirm` 或 `task resume`；支持 rework 回 `DESIGNING` | G5 ApprovalGate：所需确认齐全且哈希匹配 | `READY_TO_EXECUTE` 或保持等待 |
| `READY_TO_EXECUTE` | 审批完成 | 校验写授权（四点）、预算、环境就绪 | G5 通过 | `EXECUTING` |
| `EXECUTING` | 开始执行 | 逐用例执行（只读/写）、预算与重试、断点、证据采集 | 全部用例结束或达预算/失败策略 | `JUDGING` |
| `JUDGING` | 执行完成 | 生成 `Verdict`；失败调用 `triage`；双路判定冲突处理 | G6 VerdictGate（证据门禁/统计自洽） | `DELIVERING` 或 `AWAITING_CONFIRMATION`（人工复核） |
| `DELIVERING` | 判定完成 | 打包证据、生成报告/指标、固定五件套 | 五件套齐全 + 证据扫描通过 | `COMPLETED`（用例 `fail`/`blocked`/`unverified` 仍属正常交付）或 `FAILED`（仅内部错误） |
| `COMPLETED` | 交付完成 | 沉淀知识、释放锁 | — | 终态 |
| `BLOCKED` | 任一阶段门禁阻塞/预算/外部条件 | 记录 `blockers`（含原因码/影响/解除条件）；释放或保持锁；可 `resume` | 解除后可重入对应阶段 | 可恢复到阻塞前状态或终态 |
| `FAILED` | 内部不可恢复错误（工具缺陷/IO/持久化失败；**不含**用例断言失败，Q5） | 记录错误、保留现场 | — | 终态 |
| `CANCELLED` | 用户取消（默认；`--resumable` 取消走 `BLOCKED` 可恢复路径，见 §15.8） | 执行清理账本、写审计、记录 `cleanup` 摘要 | — | 终态（默认；不可 resume） |

**门禁清单**：

| 门禁 | 检查内容 | 失败处理 |
|---|---|---|
| G1 InputReady | 目标入口、任务目标、自主级别、凭据引用可解析 | `CONFIG_MISSING_INPUT`（`input_missing_target`/`input_missing_goal`/`credentials_missing`/`brain_config_missing`） |
| G1b InputGaps | 无 `blocking` gap（`INTAKEN` 出口） | `CONFIG_MISSING_INPUT`；`degrading` gap 继续并记录 |
| G2 ModelGate | 模型必需段、来源、引用完整、冲突/未知已登记、无未解释的阻塞未知 | Brain 重试 → `BLOCKED/brain_invalid_after_retries` |
| G3 PlanGate | 验收标准覆盖、oracle 来源、能力存在、预算、写阶段限制与相位一致性（`write_sandbox` 仅 `needs_write=true`、非写阶段仅 `needs_write=false`，归一后校验） | Brain 重试（附 `validation_errors`）→ `BLOCKED`（既有 reason_code：`plan_incomplete`/`plan_invalid_ref`/`plan_write_out_of_phase`；Brain 重试耗尽 `brain_invalid_after_retries`） |
| G4 CaseStaticGate | Schema、动作白名单、预期来源/证据类型/覆盖、无空断言、追溯、写声明/清理、能力；写用例能力步骤输入键/必填、只读 `expect` 单对象与允许键（拒绝 `json` 数组/`assertions`/未知键，不静默忽略）、写步骤禁 `expect`、`expect_rejection` 形态、模板已声明句柄与唯一写法 `${<handle>.result.<path>}`、`cleanup_data` 引用与重复（§15.5 item 4） | 回 `DESIGNING` 修复一次 → 仍失败 `BLOCKED/case_static_invalid` |
| G5 ApprovalGate | 计划/用例/写/不可逆确认齐全且哈希匹配；写策略四点；预算 | 进入 `AWAITING_CONFIRMATION` 或 `BLOCKED/write_not_authorized` |
| G6 VerdictGate | 四态规则（按优先级）、`evidence_gate@1` 公式（§5.4.2）、预期覆盖、统计自洽（`blocked_by_category` 等）；双路判定冲突 | 强制 `blocked`/`unverified`；不通过不得 `pass` |

> **退出码与任务状态**（Q5）：`COMPLETED` 表示任务完成交付（含用例判定为 `fail`/`blocked`/`unverified`）；`FAILED` 仅内部不可恢复错误。默认退出码按 `api-contract.md` §2.3：`COMPLETED`→0、`AWAITING_CONFIRMATION`/`BLOCKED`→3、`FAILED`→1、`CANCELLED`→0；CI/验收可用 `--fail-on fail|blocked|unverified` 将命中 verdict 映射为退出码 3。

### 5.2 预算、重试与断点恢复

| 项 | 默认值（`aitest.yaml` 可覆盖） | 行为 |
|---|---|---|
| Brain 调用上限 | `max_calls_per_task: 12`（understand 1、plan 1、design 每批 1 最多 4、triage 最多 6，其余余量） | 每次调用前检查；超限 `BLOCKED/brain_calls_exceeded` |
| Token/成本上限 | `max_tokens_per_task: 200000`、`max_cost_usd_per_task: 5` | 超限由任务前/后预算检查拦截；成本单价未配置时只统计 tokens 并标 `estimated` |
| Brain 单请求重试 | `max_attempts: 3`（首次 + 2 重试） | 仅瞬态/Schema/语义失败可重试；`BRAIN_REFUSED`/鉴权失败不重试 |
| 步骤重试 | `step_retries: 1` | 仅只读、瞬态错误（超时/导航抖动）；写步骤不自动重试（依赖清理/幂等键） |
| 用例重试 | `case_retries: 0` | 默认不重跑；评估用 `eval run --repeat N` 检测 flaky；自愈例外见 §4.4 |
| 清理重试 | 2 | 清理失败记录残留并 `BLOCKED` |
| 时间预算 | `max_seconds_per_task: 3600` | 阶段/用例检查；超时 `BLOCKED/time_budget_exceeded` |
| 页面/用例/写预算 | `max_pages: 50`、`max_cases: 50`、`max_writes: 10` | 分别由探索/设计/写授权检查 |
| 断点 | 阶段边界 + 每个用例结束写 `checkpoint.json`（状态、产物路径+sha256、预算用量、写账本游标） | `task resume` 校验哈希；不一致 → `CONFIG/checkpoint_mismatch`；清理中断从账本恢复清理 |
| 并发 | 任务级文件锁 `tasks/<task_id>/task.lock`；写阶段复用项目写锁 | 并发 `resume`/写直接拒绝（`BLOCKED/task_locked`） |
| 幂等 | 阶段产物原子写；写操作携带幂等键；`eval` 每夹具独立 task | 重启不重复写；残留可追踪 |

### 5.3 人工确认与 L1/L2/L3 自主级别

| 动作 | L1（人工确认全部用例） | L2（低风险自动、高风险/写人审） | L3（定时/事件、人只看报告） |
|---|---|---|---|
| 计划确认 | 人工确认（`--scope plan`） | 含高风险/写/阻塞问题时人工；否则自动记录 | 自动 |
| 低风险用例（`risk_score < threshold` 且只读、无冲突、无阻塞问题） | 人工逐条确认 | 引擎自动确认（写自动确认记录，标 `auto: true`） | 自动确认 |
| 高风险用例（`risk_score >= threshold`、有冲突、依赖未知、含人工步骤） | 人工 | 人工 | 自动（但若依赖未解决给 `unverified`/`blocked`，不得假通过） |
| 写用例 / 写计划 | 人工 + 写授权四点 | 人工 + 写授权四点 | **仍需任务级写审批**（安全边界不降级；无审批则 `BLOCKED/write_approval_required`） |
| 不可逆操作 | 人工 + `allow_irreversible` | 人工 + `allow_irreversible` | 人工 + `allow_irreversible` |
| 阻塞问题（`blocking=true`） | 必须人工回答 | 必须人工回答 | 必须人工回答；否则任务 `BLOCKED` |
| 人工改判 Verdict | 允许（审计 `overridden_by`） | 允许 | 允许（审计） |
| 触发方式 | 手动 `task start` | 手动或半自动 | 定时/事件（外部触发 `task start`；本工具不内置调度器） |

> L3 不引入调度器/守护进程：由外部触发器调用 `aitest task start`。L3 的"人只看报告"仅适用于只读用例；写操作仍按上表要求审批。

---

## 6. 与 v0.6.0 源码的映射

### 6.1 模块决策总表

| 决策 | 文件/模块 | 说明 |
|---|---|---|
| **保留（不改）** | `src/cli.ts`、`src/commands/{context,projectCmds,sourceCmds,authCmds,exploreCmd,kbCmds,askCmds,reqCmds,caseCmds,reportCmds,evidenceCmds,capabilityCmds,writeCmds,applyCmds,options}.ts` | 既有 CLI 行为零变化 |
| **保留（不改）** | `src/core/{project,scaffold,registry,questions,policy,browser,explore,exploreDriver,capability,checkSpec,specParse,writeAuth,writePlan,applyRunner,writeDriver,template,lock,kb,sources,audit,requirements,projectTemplate,projectValidate,caseDriver,networkCapture,assertions,navigationRecipe,stateRule,runMeta,status,secrets,exportFiles,redact,zip,fsx,config,errors,blocked,poll,document,readiness,caseDraft,evidence,report,caseCapabilities,caseWorkflow}.ts`、`src/indexer/*` | 作为 v1 底座被复用；仅下表中的加法修改 |
| **加法修改** | `src/types.ts` | `CaseDefinition` 增加可选 v1 字段（`plan_id`、`test_point_ids`、`risk_refs`、`source`、`preconditions`、`capability_claims`、`evidence_plan`、`cleanup`、`metadata`）；`ExpectedItem` 增加可选 `source`、`evidence_type`、`acceptance_criterion_ids`。旧用例缺省时不写入，哈希不变 |
| **加法修改** | `src/core/caseRunner.ts` | ① `parseCaseDefinition`（`:857`）保留顶层 v1 可选字段；② **`parseExpectedItems`（`:528-598`）保留 `expected_items[].source`、`evidence_type`、`acceptance_criterion_ids`**（Q7）；使 `caseDefinitionHash` 覆盖全部 v1 新字段；③ P2 增加新动作解析与执行分支（默认未启用能力仍报错/收口）。既有动作行为不变 |
| **加法修改** | `src/core/caseCapabilities.ts` | 追加能力名与可用性；既有 6 项与 `available` 语义不变 |
| **加法修改** | `src/commands/index.ts` | 注册 `task`/`brain`/`knowledge`/`eval` 命令组 |
| **加法修改** | `src/core/version.ts` + `package.json` | 同步升 `1.0.0`（`version.test.ts` 要求一致）；新增依赖须评审（目标不增运行时依赖）；`files` 加入 `schemas` |
| **加法修改** | `scripts/check-generic.mjs` | 扫描范围扩展为 `src/**/*.{ts,md,json}`、`schemas/v1/**/*.json`、`src/brain/prompts/*.md`（当前仅扫 `ts|js`，需覆盖 `.md`/`.json`）；保持既有禁用词表不放宽；v1 代码/文档统一使用「运行时」「双路判定」等通用术语，避免 v0.6.0 禁用词误报（Q20） |
| **加法修改** | `scripts/package.mjs` | 打包包含 `schemas/v1`、新 prompt；Windows 便携包路径不变 |
| **新增** | `src/contracts/` | 类型/加载器/语义校验/错误映射/`errorRegistry.ts`/`schemaRegistry.ts`；`schemas/v1/*.schema.json` 为唯一 schema 源（仓库根 `schemas/v1/`，Q9） |
| **新增** | `src/brain/` | `adapter.ts`、`backends/{multicaAgent,http,mock}.ts`、`prompts/brain.v1.md`、`validator.ts`、`contextBuilder.ts`、`retry.ts`、`recorder.ts`、`budget.ts` |
| **新增** | `src/intake/` | `registry.ts`、`adapters/*`、`bundleBuilder.ts`、`gaps.ts` |
| **新增** | `src/understand/` | `pipeline.ts`、`runtimeEvidence.ts`、`sourceEvidence.ts`、`modelBuilder.ts`、`identityCard.ts`、`modelValidator.ts`、`knowledgeBootstrap.ts` |
| **新增** | `src/plan/` | `risk.ts`、`planBuilder.ts`、`planValidator.ts`、`coverage.ts` |
| **新增** | `src/design/` | `designPipeline.ts`、`caseCompiler.ts`、`legacyAdapter.ts`（Q17）、`staticValidate.ts`、`traceability.ts` |
| **新增** | `src/execute/` | `taskExecutor.ts`、`budget.ts`、`retry.ts`、`cleanupLedger.ts`、`capabilities/{apiData,dataPrep,complexInteraction,visual,a11y,selfHeal}.ts` |
| **新增** | `src/judge/` | `verdictEngine.ts`、`evidenceGate.ts`、`triage.ts`、`dualChannel.ts`、`humanReview.ts` |
| **新增** | `src/deliver/` | `bundle.ts`、`reportV1.ts`、`exporters/{json,markdown,xmind,xlsx,bug,template}.ts` |
| **新增** | `src/knowledge/` | `store.ts`、`profile.ts`、`map.ts`、`recipes.ts`、`lessons.ts`、`verify.ts`、`importLegacy.ts` |
| **新增** | `src/orchestrator/` | `stateMachine.ts`、`taskStore.ts`、`gates.ts`、`checkpoint.ts`、`approvals.ts`、`autonomy.ts`、`budgets.ts`、`lock.ts` |
| **新增** | `src/governance/` | `readonlyGuard.ts`、`writeAuthorization.ts`、`injectionBoundary.ts`、`auditPolicy.ts`、`evidenceThresholds.ts` |
| **新增** | `src/eval/` | `suite.ts`、`runner.ts`、`metrics.ts`、`report.ts` |
| **新增** | `src/commands/{taskCmds,brainCmds,knowledgeCmds,evalCmds}.ts` | 新 CLI 命令注册与输出 |

### 6.2 兼容既有 777 单测的策略

1. **默认行为零变化**：既有命令、既有默认配置、既有 `explore`/`case run`/`apply run`/`report`/`kb`/`confirm` 路径不改变；新功能全部通过新模块/新命令进入。
2. **只做可选字段加法**：`CaseDefinition`/`ExpectedItem`/`CaseStep` 的 v1 字段是可选的；缺省时不赋 `undefined` 以外的值，`caseDefinitionHash` 对旧用例输出保持不变（`caseWorkflow.ts:597` 使用 `stableValue` 后 JSON 序列化，未定义字段不会出现）。**`parseExpectedItems` 必须同步保留嵌套新字段**（Q7），否则 v1 用例的 `source/evidence_type` 会在解析时丢失；新增单测：旧用例哈希不变、v1 字段变化改变哈希、`case@2` 仍拒绝。
3. **不修改既有 Schema 断言**：`parseCaseDefinition` 对 `schema` 的校验保持"必须为 `aitest/case@1` 或缺省"（`caseRunner.ts:874`），因此断言"`aitest/case@2` 被拒"的单测继续通过。
4. **`RunResult` 不改字段**：v1 `Verdict` 独立落盘；既有 `writeRunArtifacts`/`renderReportMarkdown` 不改；仅新增任务级报告与目录。
5. **版本常量同步**：仅修改 `version.ts` 与 `package.json` 为 `1.0.0`，`version.test.ts` 仍通过。
6. **回归门禁**：P1 每个 PR 合并前必须跑 `npm test`（既有 777 全绿）+ `npm run typecheck` + `npm run lint` + `npm run check:generic` + 新增单测增量覆盖率 ≥90%。
7. **契约一致性门禁（Q14，P1-T1 落地）**：`npm run test:contract` 校验 ① 全部 `schemas/v1/*.schema.json` 可解析；② 全部 `examples/*` 通过对应 Schema；③ DTO 字段表 ↔ Schema 字段对照（字段名/必填/枚举/类型/默认值）；④ `errorRegistry` ↔ `api-contract.md` §2.2/§8 一致；⑤ 契约文档无未处置 TBD；⑥ 凭据字段均为 `secretRef`。
8. **修改点白名单评审**：若实现中必须改动 §6.1"保留"列表中的文件，须在 PR 描述列明理由并证明对旧测试无行为影响；禁止批量改断言或跳过测试。

### 6.3 新增依赖与工程约束

- 运行时依赖保持 `commander`、`yaml`、`playwright` 三项；JSON Schema 校验优先用轻量自实现（覆盖本契约所需关键字：`type`、`required`、`properties`、`items`、`enum`、`const`、`additionalProperties`、`oneOf/anyOf`、`minimum/maximum`、`minItems`、`pattern`），若确需第三方库（如 `ajv`）须评审并确认不破坏 Windows 便携包（纯 JS、无原生模块）。
- 所有新代码注释遵守工作区注释规范（不得写 Issue/需求编号/任务上下文/修改流水账），日志只用 Debug/Info/Error 三级。
- 契约一致性测试（`test:contract`）与示例/ Schema 校验纳入 CI；`scripts/check-generic.mjs` 扫描覆盖 `.ts/.md/.json`（Q20）。

---

## 7. 安全与治理

| 机制 | 设计 | 复用/新增 |
|---|---|---|
| 只读守卫 | 默认拒绝写请求：HTTP 方法分类 + 三类 POST 声明 + 点击守卫；任务运行注入 `allowed_hosts`；跨 host 请求阻断；只读阶段用例含写动作整条收口 `out_of_phase_write` | 复用 `policy.ts:130`/`:184`/`:216`、`browser.ts:818`、`caseRunner.ts`（既有 preflight）；`governance/readonlyGuard.ts` 汇总任务级不变量 |
| 写授权（四点） | ① `write_policy` 状态/op/env/scope/window/approval_ref/max_writes/forbidden；② 能力 `before`+`readback`+`cleanup/restore`；③ 不可逆需 `allow_irreversible` + 人工审批；④ 锁 + 任务写账本 + 全程审计；清理失败列残留并阻塞 | 复用 `writeAuth.ts:116`、`writePlan.ts`、`applyRunner.ts:498`、`lock.ts:49`；新增任务级 `cleanupLedger.ts`、`write-approval@1` |
| 审计脱敏 | 每次 Brain 调用、每次运行、每次写/清理/审批/确认/改判均写审计；请求/响应/证据落盘前 `redactDeep`/`redactUrl`；凭据只存引用；证据包前 `scanEvidence`；不把可疑值写入扫描报告 | 复用 `audit.ts:9`、`redact.ts`、`secrets.ts`、`evidence.ts:132`/`:389` |
| 提示注入边界 | 外部内容一律 `untrusted_materials`；Brain 无工具/网络/文件；输出仅 JSON + Schema/语义校验；动作/URL/选择器白名单与运行时验证；文档命令不执行；检测指令回显/越权请求 → `BRAIN_SEMANTIC_INVALID` → 重试后 `BLOCKED` | 新增 `governance/injectionBoundary.ts`、`brain/contextBuilder.ts` |
| 证据门槛 | `expected_source_coverage=1.0`、`expected_coverage=1.0`、`evidence_completeness=0.95`（可配置但不得低于契约下限）；门禁按 `evidence_gate@1` 唯一公式（`api-contract.md` §5.4.2）计算；`pass` 必须证据充分；`unverified`/`blocked` 替代假通过；统计自洽校验 | 新增 `judge/evidenceGate.ts`、`governance/evidenceThresholds.ts`；复用 `report.ts` 的统计自洽思路 |
| 通用性 | 内核 grep 无项目/团队/环境名词、无内网地址/真实凭据；`aitest-brain` 指令通用；任务上下文按次注入；**默认配置不固化具体 agent id/地址/模型**（默认 `backend: mock`、`agent_id: null`，Q19）；`check:generic` 扩展扫描 `.ts/.md/.json` 含 `schemas/v1` 与 prompt，保持禁用词表不放宽；v1 统一用词「运行时」「双路判定」（Q20） | 复用 `scripts/check-generic.mjs`，扩展扫描 |
| 预算/成本 | 任务级 brain/token/cost/时间/写/页面/用例上限；超限阻塞不静默；调用记录 usage | 新增 `brain/budget.ts`、`orchestrator/budgets.ts` |

---

## 8. 验证方案与评估接口（对接 P0-2）

### 8.1 验收目标到接口/指标的映射

| 父 issue 验收 | 接口/产物 | 指标/门禁 | 取证主体 |
|---|---|---|---|
| A1 端到端 | `aitest task start` → 固定五件套 | 2+ 闭环保真功能点完成全链路；五件套齐全；`task.json.state=COMPLETED` | agent 可自取（命令输出 + 任务目录 + 报告） |
| A2 判定力 | `verdicts/*.json`、`05-delivery-report`、`evaluation-report@1` | `false_pass_count == 0`；`acceptance_criteria_coverage >= 0.90`；`test_point_coverage >= 0.90`；`expected_source_coverage == 1.0`；`evidence_completeness >= 0.95`；`human_agreement_rate >= 0.95` | agent 可自取 + 人工复核对照（人工复核样本记录） |
| A3 写闭环 | `applyRunner` 写记录 + `cleanupLedger` + 审计 | 写用例闭环成功率（目标 100%）；`residue_count == 0`；回读通过率；恢复/清理审计完整 | agent 可自取（审计/结果/账本） |
| A4 知识复用 | `knowledge/v1/*` + `task.json.knowledge` | 第二次同类任务 `knowledge_hit_rate`（配方/地图命中且未重探）；`stale_detection_rate`（页面/版本变更被检出并更新） | agent 可自取（知识文件 + 任务记录） |
| A5 工程质量 | CI 命令 | typecheck/lint/单测/集成通过；增量覆盖率 ≥90%；`check:generic` 0 命中 | agent 可自取（CI 日志/覆盖率报告） |
| A6 独立验证 | 评审与复验 | 代码评审通过；接口/浏览器独立复验通过 | 评审员/Tester |
| A7 通用性 | `check:generic` + 第二个项目接入 | 内核 0 项目名词/内网地址/凭据；换项目按同流程接入 | agent 可自取 |

### 8.2 指标定义（`EvaluationReport.metrics`）

| 指标 | 定义 | 门禁 |
|---|---|---|
| `false_pass_count` | 判定 `pass` 但 ground truth 为应 `fail`/`blocked` 的用例数（夹具标注） | `== 0`（硬） |
| `false_pass_rate` | `false_pass_count / 评估中应失败用例数`（分母 0 时记为 0 并标注 N/A） | `== 0`（硬） |
| `acceptance_criteria_coverage` | 被至少一个 `verified`/`failed` 预期项覆盖的验收标准数 / 验收标准总数 | `>= 0.90` |
| `test_point_coverage` | 有至少一条执行判定（非 skipped）对应的测试点数 / 计划 `in_scope` 测试点总数 | `>= 0.90` |
| `expected_source_coverage` | 含可解析 `source` 的 `expected_items` 数 / `expected_items` 总数 | `== 1.0` |
| `evidence_completeness` | 已存在且绑定到预期项/步骤的必需证据数 / 必需证据总数 | `>= 0.95` |
| `human_agreement_rate` | 人工复核结论与 `Verdict` 一致数 / 复核样本数 | `>= 0.95` |
| `flaky_rate` | `--repeat N` 中结论发生变化的用例数 / 被重复用例数 | 监控指标（目标 0；不作为 A2 硬门禁但有报告） |
| `write_success_rate` | 写闭环（create→edit→delete）成功数 / 计划写闭环数 | A3：100% |
| `residue_count` | 清理/恢复后残留记录数 | `== 0` |
| `knowledge_hit_rate` | 第二次同类任务中命中且未重探的配方/地图数 / 可命中数 | A4：>= 目标（P3 设定基线） |
| `stale_detection_rate` | 人为变更页面/版本后检出 stale 并更新的次数 / 变更次数 | A4：目标 100% |
| `total_brain_calls` / `total_tokens` / `estimated_cost_usd` / `average_task_seconds` | 任务 `task.json` 汇总 | 成本监控 |

> **多 repeat 聚合口径（baseline-v3 / D-079，2026-12-27）**：`--repeat N` 时，`acceptance_criteria_coverage`、`test_point_coverage`、`expected_source_coverage`、`evidence_completeness` 以每次夹具运行（每轮）为单位分别计算门禁并取最差轮（全部轮均达阈值才通过），不跨轮求和 `covered/total`；`false_pass_count`/`false_pass_rate`/`residue_count` 按全部轮汇总（任一假通过或残留即失败）；`write_success_rate` 按全部写闭环条目汇总（门禁 `== 1`）；`flaky_rate` 按夹具跨轮判定是否变化；`human_agreement_rate` 按全部复核样本汇总。

### 8.3 与 P0-2 评估底座的接口

- **P0-2 提供**：环境一键起停/重置脚本、闭环保真功能点清单、埋雷版本（clean/seeded）、人工标注 ground truth、评估夹具目录。
- **本工具提供**：
  - `aitest eval run --suite <dir> --variant clean|seeded --repeat N --out <dir> --json`；
  - 每个夹具映射为一次 `task` 执行（输入材料/目标/环境/账号/重置脚本引用由夹具给出）；工具输出 `verdicts` 与 `RunResult`，评估模块与夹具标注对齐计算指标；
  - 夹具契约（`evaluation-report@1` 的输入部分，属 P0-2 与本工具共同消费的最小字段）：
    ```yaml
    fixture_id: fp-article-crud
    function_point_ids: [fp-1, fp-2]
    variant: clean            # clean | seeded
    target: { base_url: http://127.0.0.1:3000, reset_ref: scripts/reset.sh }
    input_materials: [ ... ]  # InputBundle 材料引用或路径
    task_goal: "..."
    acceptance_criteria: [ { id: AC-1, text: "..." } ]
    ground_truth:
      expected_verdict: pass  # clean 为 pass；seeded 预期 fail 或 blocked
      defects: [ { id: D-1, category: "超长输入仍保存", expected_detection: "fail|blocked", attribution_category: product_defect } ]
      manual_review_required: false
    ```
- **假通过判定口径**：`variant=seeded` 且 `ground_truth.expected_verdict != pass`（或 `defects` 非空）时，任何 `Verdict.status == pass` 计为假通过（硬门禁 0）；`blocked` 且归因正确不计假通过，但需要统计"明确 blocked"检出；`unverified` 不计假通过但计未检出（报告单列）。
- **埋雷对应**：超长输入仍保存 → 预期 `fail`（边界用例）；越权可编辑 → 权限用例 `fail`/`blocked`；计数/列表不一致 → 数据不变量 `fail`；删除后仍显示 → 状态/回读 `fail`；校验提示缺失 → DOM 断言 `fail`。
- **基线数据**：P0-2 若可运行 v0.6.0，记录 clean/seeded 基线；P1 起同套件对比。
- **人工复核**：评估报告记录复核样本量与一致率；人工复核作为 A2 对照，不由工具自判。

---

## 9. 替代方案与取舍

| 决策点 | 采用方案 | 备选方案 | 取舍理由 |
|---|---|---|---|
| 运行形态 | 本地 CLI + 文件工作区 | 新增 HTTP 服务 + 数据库 | 保持通用性、可移植（Windows 免安装）、可断点/可审计；避免平台绑定与运维成本；与 v0.6.0 一致 |
| Brain 调用 | `BrainAdapter` 三后端，`aitest-brain` 为默认后端 | 直接绑定某模型 SDK/端点 | 适配器隔离外部调用方式（P0-4 未定），可替换、可 mock 单测、可离线测试；不把项目知识写进指令 |
| Brain 职责 | 只产出结构化草稿；确定性校验与判定 | 让 Brain 直接判定 pass/fail | 防止幻觉与提示注入导致假通过；判定必须可追溯到证据；符合父 issue"证据不足只能 blocked" |
| 用例格式 | `aitest/case@1` + v1 可选字段 | 升 `aitest/case@2` 新格式 | 兼容 777 单测与存量用例；`schema` 断言保持；哈希兼容（缺省不写入） |
| 执行与判定 | 保留 `RunResult`，新增独立 `Verdict` | 在 `RunResult` 上加 verdict 字段 | 不改既有结果语义与报告/测试；四态判定与证据门禁有独立审计面 |
| 知识库 | `knowledge/v1` 四类小文件，旧 KB 只读保留 | 复用/改造旧 `kb` 七类条目 | 四类文件人可读可改、带版本/来源/过期；避免破坏旧 KB 与 777 单测；可幂等导入 |
| 编排状态 | 显式状态机 + JSON 任务文件 + checkpoint | 隐式流水线/内存状态 | 可断点恢复、可审计、可测试；状态与门禁可观测 |
| 评估 | `eval run` 消费夹具 + 指标报告 | 仅靠人工记录 | 可自动计算假通过/覆盖率/证据完整率/一致率；对接 P0-2 并支持重复跑查 flaky |
| 数据库 | 无（文件 JSON/YAML/JSONL） | SQLite | 零原生模块、跨平台、可 git 审查；本工具数据量小，不需要事务数据库 |
| 多用户/平台 | 不做 | 服务端+权限+UI | 父 issue 明确不做；当前由 CLI 与任务目录承载 |

---

## 10. 风险与未验证项

> 外部依赖（代码仓库 / Brain 调用端点与凭据 / RealWorld 可达性）的**探测时刻、原始读数、缺口 owner、最晚定版点与不可判时处置**见独立附录 `external-dependencies.md`（2026-12-25T05:58:27Z–05:59:00Z UTC 只读探测）；下表为影响与缓解摘要。

| 风险/未验证项 | 影响 | 缓解/验证方式 | 责任方/时限 |
|---|---|---|---|
| Multica 侧程序化调用 `aitest-brain` 的具体调用方式尚未验证（P0-4 在途） | 可能影响 `multica-agent` 后端的实现细节与超时 | 对外契约冻结在 `BrainAdapter`/`BrainRequest`/`BrainResponse`；`http` 与 `mock` 可先行；P0-4 用桥接契约（stdin/stdout）验证；若无法满足结构化输出/超时，走契约挑战 | P0-4；P1 编码前给出结论 |
| Brain 输出稳定性（Schema/语义不合规、延迟、成本） | 可能增加重试/阻塞 | 严格 JSON Schema + 语义校验 + `validation_errors` 重试 + `mock` 回归 + 调用预算；`triage` 失败可降级 | P1 实现 + 评估观测 |
| 图片/UI 设计/PDF 无文本层 | 输入降级，模型可能缺信息 | 明确 `degraded` gap；不阻塞；不编造；调用方可提供 sidecar 描述 | P1 intake |
| 只读探索覆盖面不足（SPA、动态菜单、iframe 等） | 系统模型缺页面/字段 | 复用 v0.6.0 explore 的 hover/portal/overlay 机制 + 配方 + 人工问题；探索缺口显式写入 gaps | P1 |
| 视觉/可访问性/接口数据能力依赖 P2 实现 | 相关用例只能 `blocked/capability_missing` | 能力表显式 `available`；不虚报；P1 只读用例不依赖未实现能力 | P2 |
| 写操作残留/不可逆风险 | 数据污染 | 写授权四点 + 沙箱环境 + 清理账本 + 残留阻塞 + 不可逆人工审批；评估 A3 | P1 复用 / P2 扩展 |
| 自愈可能掩盖真实缺陷 | 假通过风险 | 自愈只改测试资产、最多 1 次、仅限 `test_defect` 归因、审计+报告标注；预期/断言不可改；改后需重新确认 | P2 |
| 知识陈旧导致误判 | 复用错误页面/选择器 | 复用前版本+运行时核验；失效回退重探；`lessons` 不作唯一预期来源 | P3 |
| 新增 JSON Schema 校验依赖 | 影响 Windows 便携包/体积 | 优先轻量自实现；新增依赖须评审且纯 JS 无原生模块 | P1 |
| `case@1` 扩展字段与既有解析器/哈希的兼容 | 确认哈希变化/旧测试 | 仅可选字段；缺省不写入；加专项单测覆盖旧用例哈希不变；回归 777 单测 | P1 |
| 多任务并发写同一项目 | 文件竞争/残留 | 任务锁 + 项目写锁（`lock.ts:49`）+ 原子写 | P1 |
| P0-2 环境/埋雷/夹具就绪时间 | 阻塞 P1 验收 | P0-1/P0-2 并行；P1 可先用 mock/本地夹具开发与单测，验收待 P0-2 | P0-2；P1 验收前 |

---

## 11. 跨仓合并顺序与任务边界

### 11.1 仓库与合并顺序

- **单仓库**：`aitest`（由 P0-3 建立，基线 tag `v0.6.0`）。无跨仓库合并、无前后端拆分（纯 CLI/TS 库）。
- 分支模型遵循工作区规范（根 Issue 分支 `agent/feature/ae-1877`，子任务分支基于根分支，子任务 PR 目标为根分支；终局由 DevOps 发起根分支 → develop 的 PR）。
- **仓内合并顺序**（按依赖而非人为分层拆 PR）：

```text
P0-3 基线仓库/tag v0.6.0
  └─► T1 契约层 + Brain 适配器（contracts/、brain/、schemas/v1、mock 后端）
        ├─► T2 接入归一 + 理解层（intake/、understand/）
        │     └─► T3 规划与设计 + 静态校验（plan/、design/）
        ├─► T4 执行编排 + 判定 + 证据门禁（execute/、judge/；先复用既有只读内核）
        └─► T5 轻量知识 v1 + 交付五件套/导出器（knowledge/、deliver/）
  └─► T6 任务 CLI + 状态机 + 审批/自主级别（orchestrator/、commands/）
  └─► T7 评估接口（eval/，对接 P0-2）
        └─► 集成联调（T3+T4+T5+T6 汇合）→ P1 验收（A1 只读闭环 / A2 指标）
```

- 可并行：T2、T4、T5 在 T1 契约冻结后并行；T3 依赖 T2 的 SystemModel；T6 依赖 T1/T2/T3/T4/T5 的接口但可按契约先行开发与 mock 测试；T7 依赖 T6 的 `task start` 与 P0-2 夹具格式。
- 每个 PR 必须：既有 777 单测全绿 + 新增测试 + 增量覆盖率 ≥90% + `check:generic` + 类型/ lint。

### 11.2 P1 前后端/角色任务边界

> 本工具无独立前端；"前端/后端"边界落为 **CLI/编排层** 与 **内核/执行层** 的边界。

| 边界项 | CLI/编排层（任务命令、状态机、报告/导出） | 内核/执行与理解层（intake/understand/plan/design/execute/judge/knowledge/brain） |
|---|---|---|
| 允许改动 | `src/commands/taskCmds.ts` 等新命令、`orchestrator/`、`deliver/`、`eval/` | `intake/`、`understand/`、`plan/`、`design/`、`execute/`、`judge/`、`knowledge/`、`brain/`、`contracts/` |
| 禁止改动 | 不直接改 `browser.ts`/`policy.ts`/`writeAuth.ts` 守卫语义；不绕过 `BrainAdapter` | 不直接改 CLI 既有命令输出；不写任务状态文件（经 orchestrator API）；不自行判定 pass |
| 联调入口 | `aitest task start/status/resume/confirm/report/export`；任务目录 `task.json`/`delivery/` | `BrainAdapter.invoke`；各 `pipeline.ts` 导出函数；`Verdict` 引擎；知识 store |
| 测试数据 | `examples/` 夹具、`tests/helpers.ts` 临时项目、`FakeCaseDriver`/`MockBrainAdapter` | 同左 + `examples/demo-app`、P0-2 开源验证项目环境 |
| 错误码样例 | `api-contract.md` §2.2/§8；`--json` 错误封装 | 返回 `AitestError`/`BrainError`，由命令层映射 |

### 11.3 难度判定与 P1 拆分表（供拆解员路由，Q18）

**L1 / L2 判据（显式化）**：满足以下任一维度即判 **L2**，全部不满足才是 **L1**：
- **任务规模**：新增/重构核心模块，或单任务预计改动 > 3 个子模块/ > 5 个文件；
- **跨仓库/跨端**：跨仓库、跨服务或跨端（CLI + 执行内核/浏览器/数据）联动；
- **接口与数据变化**：新增/变更接口契约、DTO、JSON Schema、文件/数据模型或状态机；
- **安全/判定关键**：影响只读守卫、写授权、证据门禁、判定出口或审计；
- **明确单点**：仅标准 CRUD、单文件/单点 Bug、纯文案/配置/夹具、补全单测桩，且无上述变化 → L1。

**P0-1 自身**：设计/契约任务，涉及新契约、跨模块映射、状态机与判定规则 → **L2**。

| 任务 | 目标（验收） | 仓库 / 目录 | 依赖 | 可并行性 | 验收（硬判据） | Owner 角色 | 难度与依据 |
|---|---|---|---|---|---|---|---|
| **T1 契约层 + Brain 适配器** | 落地 `schemas/v1` 校验器、`errorRegistry`、`BrainAdapter` 三后端（mock/http/multica-agent 桥接）、prompt 版本、schema+语义校验/重试/预算/记录 | `aitest`：`src/contracts/`、`src/brain/`、`schemas/v1/` | P0-3 仓库基线；P0-4 桥接冒烟结论（mock 可先行） | 无前置（首个） | `test:contract` 全绿（Schema↔DTO↔示例）；`MockBrainAdapter` + `HttpBrainAdapter` 本地 stub + fake bridge 测试通过；`brain check --smoke` 在 mock 下通过；错误码/原因码 registry 与契约一致 | 后端研发 | **L2**：新契约 + 多后端适配 + 安全边界 |
| **T2 接入归一 + 理解层** | `InputBundle` 归一/缺口、只读探索 + 源码索引 + Brain `understand` → `SystemModel`（页面身份证/导航图/字段/规则/冲突/未知）与不变量校验 | `aitest`：`src/intake/`、`src/understand/` | T1 | T1 后可并行（与 T4/T5 并行） | 单测：缺口降级/不阻塞、模型不变量（来源/ID/引用/冲突/未知）、页面身份证稳定与同名消歧；用 mock Brain + demo 夹具跑通 understand | 后端研发 | **L2**：跨模块整合 + 新数据模型 |
| **T3 规划与设计 + 静态校验** | 风险模型、`TestPlan` 构建/校验、Brain `plan`/`design`、用例 `case@1`+v1 扩展、`legacyAdapter`、G4 静态校验、覆盖/追溯映射 | `aitest`：`src/plan/`、`src/design/`、`src/core/caseRunner.ts`（加法） | T1、T2 | 依赖 T2；与 T4/T5 并行 | 单测：验收标准全覆盖、oracle 来源、预期来源/证据类型/绑定、空断言拒绝、legacy 规范化、`parseExpectedItems` 保字段、旧用例哈希不变；示例用例通过 G4 | 后端研发 | **L2**：新契约 + 用例生成/校验 + 兼容性 |
| **T4 执行编排 + 判定 + 证据门禁** | 任务级执行包装（复用 `runCase`/`applyRunner`）、预算/重试、`Verdict` 四态、`evidence_gate@1` 唯一公式、双路判定冲突、`triage` 仅 fail/blocked | `aitest`：`src/execute/`、`src/judge/` | T1 | T1 后可并行（与 T2/T5 并行） | 单测覆盖四态优先级、证据门禁公式（含 Q1 示例 3 计 2、0.6667、blocked）、`pass` 缺证据必须 `unverified`（假通过 0 用例）、triage 触发条件、写清理账本 | 后端研发 | **L2**：判定/证据门禁安全关键 + 复用内核 |
| **T5 轻量知识 + 交付五件套/导出器** | `knowledge/v1` 读写/复用前核验/stale/导入；固定五件套与 json/markdown 导出器 | `aitest`：`src/knowledge/`、`src/deliver/` | T1 | T1 后可并行（与 T2/T4 并行） | 单测：知识四类 Schema、复用命中、版本/运行时核验失效转 stale、幂等导入、五件套齐全与证据扫描；导出器不改内核产物 | 后端研发 | **L2**：新文件契约 + 复用核验 + 交付 |
| **T6 任务 CLI + 状态机 + 审批/自主级别** | `task start/status/resume/confirm/cancel/list/report/export`、状态机/门禁/断点/锁、plan/write 审批、L1/L2/L3、退出码与 `--fail-on` | `aitest`：`src/orchestrator/`、`src/commands/taskCmds.ts` 等 | T1–T5 接口（可先按契约 + mock 开发） | T1 后可先行开发；集成需 T1–T5 | 单测：状态迁移/非法迁移拒绝、G1–G6 门禁、checkpoint/resume、task lock、审批字段与哈希失效、L1/L2/L3 矩阵、退出码（fail 仍 COMPLETED/0，`--fail-on`→3）、L3 写仍需审批 | 后端研发 | **L2**：状态机/门禁/审批/自主级别 |
| **T7 评估接口** | `eval run` 消费 P0-2 夹具、汇总 verdict/ground truth、计算指标与硬门禁、`EvaluationReport` | `aitest`：`src/eval/`、`src/commands/evalCmds.ts` | T6、P0-2 夹具格式 | 依赖 T6 与 P0-2 | 用录制夹具（clean/seeded）跑通；指标公式与 §8.2 一致；假通过=0 硬门禁；报告 Schema 校验；P0-2 环境就绪后跑真夹具 | 后端研发 | **L2**：跨任务汇总 + 指标/门禁 |
| **T8 文档/夹具补充（非业务代码）** | 契约示例/夹具/文档同步（不含契约语义变更） | `aitest`：`examples/`、`tests/fixtures/`、`README`/`docs` | 对应主任务 | 可随主任务并行 | 示例通过 Schema；文档与契约无冲突 | 后端研发 | **L1**：标准文档/配置/夹具 |

> 说明：P1 全部业务编码任务为 L2；若拆解员拆出纯夹具/文案/配置任务可按 L1。所有任务均单仓库 `aitest`，分支基于根分支 `agent/feature/ae-1877`；T1 完成后 T2/T4/T5 可 3 路并行，T3 等 T2；T6 可按契约先行；无前端任务。

---

## 12. 设计完成度自检

- [x] 分层与模块边界清晰（§2），每层职责/不做/复用/产出明确。
- [x] 核心数据契约与 JSON Schema（`api-contract.md` §5 + `schemas/v1/`，24 个 Schema：v1 20 个 + contract-v2 新增 `cleanup-ledger`/`write-closure`/`write-plans`/`cancel-request` 4 个）。
- [x] Brain 接口与适配、提示词/模型版本、schema 校验与重试、知识隔离（`api-contract.md` §4）。
- [x] 编排状态机、门禁、预算、重试上限、断点恢复、人工确认、L1/L2/L3（§5）。
- [x] 与 v0.6.0 映射（保留/修改/新增）与 777 单测兼容策略（§6）。
- [x] 安全与治理（只读守卫、写授权、审计脱敏、注入边界、证据门槛）（§7）。
- [x] 验证方案到接口与指标的映射、对接 P0-2（§8）；P0 验证底座方案设计输入（§14，Q11）。
- [x] 替代方案与取舍（§9）、风险与未验证项（§10）、合并顺序与边界（§11）。
- [x] 无项目/团队/环境特定绑定；无凭据/内网地址；不引入知识图谱/向量库；默认配置不固化 agent id（Q19）。
- [x] G1 返工 Q1–Q22 逐条处理（见 `api-contract.md` §11.2 变更记录）。
- [x] G1 复审无必修项 + 拆解员记录放行（G1 复审通过；拆解员台账 D-012，2026-12-25）。

---

## 13. 外部依赖探测与缺口（摘要）

完整探测记录、命令与原始读数、缺口登记与不可判处置见 `external-dependencies.md`。探测时间：2026-12-25T05:58:27Z–05:59:00Z UTC（只读）。

| 依赖 | 探测结论 | 缺口 owner | 最晚定版点 | 不可判时处置 |
|---|---|---|---|---|
| 代码仓库 `github.com/chuandever/ai-test` | 可达；`main=9044c27…`，`tag v0.6.0→6a22b5d…`，源码导入 `f679a12`；正式结论待 P0-3 回填 | P0-3 | P1 建根分支 / T1 开工前 | 源码包 + git bundle + sha256 交付（适配卡 #9） |
| Brain 调用端点 / 凭据（`aitest-brain`） | agent 存在、指令通用；CLI 无直接 invoke；专用凭据未配置（P0-4 在途） | P0-4（DevOps 配合） | P1-T1 适配器验收前；真实联调最晚 S4 | `mock` / 本地 stub / fake bridge 验证；真实调用推迟 S4；必要时升级用户 |
| RealWorld 本地环境 | 上游 git 可达（`HEAD=4248dbe…`）；本地无服务、无目录；P0-2 未开工 | P0-2 | P1 编码前锁定选型；A1/A2 验收前就绪 | 备选（Spring PetClinic、Memos）；开发期用 `demo-app`，不替代正式验收 |

> 三项外部依赖按任务书成立条件以「契约 + 本地替身」成立，**不阻塞 G1 评审与 `contract-v1` 冻结**；真实联调在 S4 补证。

---

## 14. P0 验证底座方案设计输入（对接 P0-2，Q11）

> **边界声明**：P0-2（AE-1879）是验证底座（环境、夹具、埋雷、评估脚本）的**执行与交付方**；本节是 P0-1 的**设计层输入**，供 P0-2 直接消费与细化，不替代 P0-2 的交付责任。P0-2 可对细节做工程调整，但涉及 A1–A4 验收口径的变更需由拆解员裁决并回写本契约。

### 14.1 开源项目选型核验（按根 issue §三标准逐条）

| 选型标准 | RealWorld（`gothinkster/realworld`，首选） | Spring PetClinic（备选） | Memos（备选） | 证据/备注 |
|---|---|---|---|---|
| 体量小 | 中（monorepo 含多实现，仅需选 1 个实现） | 小 | 小 | 选型时只取单实现（推荐 Node/React 或 Java/Spring 参考实现），冻结 commit |
| 可本地/容器一键起停 | 可（Compose/本地脚本） | 可（Maven/Java） | 可（Go + SQLite/Postgres 容器） | 需 P0-2 提供 `up/down/reset` 脚本 |
| 有闭环功能 | 强（注册/登录/文章 CRUD/评论/收藏/权限/分页筛选） | 中（宠物 CRUD、预约） | 中（笔记 CRUD、标签、权限） | RealWorld 与父 issue 6 类功能点高度对齐 |
| 有文档/接口规范（需求来源） | 强（API spec + 前端/后端实现） | 中（README/数据库） | 中（README/API） | RealWorld 的 spec 可作为 `requirement` 材料 |
| 有源码（只读可选） | 强 | 强 | 强 | 源码引用只读接入，不计入内核绑定 |
| 数据可重置 | 可（脚本/种子数据） | 可 | 可 | 每夹具运行前重置 |
| 许可证允许本地改造 | 是（MIT/Apache 类，P0-2 核实并记录） | 是 | 是 | P0-2 记录 LICENSE 文件与 commit |
| 不依赖外部服务 | 是（本地 DB/容器） | 是 | 是 | 不使用公司内网/真实凭据 |
| 探测现状（2026-12-25T05:58:57Z） | 上游 git 可达（HEAD `4248dbe…`）；本地实例未就绪，待 P0-2 | 未探测 | 未探测 | 详见 `external-dependencies.md` D3 |

**选型结论建议**：首选 RealWorld，取单一实现（建议 Node/React 或简洁的 Go/Spring 实现，需同时具备前端与 API 以便覆盖 UI 与接口/数据断言）；若 P0-2 实测无法满足"一键起停/重置/许可证/体量"任一项，按备选顺序选 Spring PetClinic 或 Memos，并记录原因与差异；**不得**在未记录原因的情况下替换。

### 14.2 闭环保真功能点清单（6 类基线；A1≥2、A2、A3 取证范围）

| 功能点 ID | 闭环功能点 | 输入材料 | 测试目标 | 预期（示例） | 重置方式 | 验收覆盖 |
|---|---|---|---|---|---|---|
| FP-1 | 注册 / 登录 / 退出；未登录访问受限页面被拦 | 需求/API 规范/UI/环境+账号 | 新用户注册→登录→进入主页；退出后访问受限页跳登录 | 成功进入/退出后受限页不可见且跳登录 | 重置账号数据 | A1 闭环候选（只读）；A2 clean/seeded |
| FP-2 | 文章创建 → 列表/详情可见 → 编辑 → 回读 → 删除（含必填/长度校验） | 需求/API 规范/UI/源码/环境+账号 | CRUD 全链路、标题必填/长度边界、删除后不可见 | 创建后列表/详情可见；非法标题被校验拦截；删除后回读为空 | 重置文章数据 | A1 闭环候选；A2 边界/校验；**A3 写闭环**（create→edit→delete+回读+清理） |
| FP-3 | 评论发表与删除 | 需求/API 规范/UI/环境+账号 | 登录用户发表/删除评论，未登录不可发表 | 评论出现在详情并计数一致，删除后消失 | 重置评论数据 | A1/A2；A3（写+清理） |
| FP-4 | 收藏 / 取消收藏与计数 | 需求/UI/环境+账号 | 收藏/取消后计数与列表状态一致 | 计数 +1/-1 且回读一致 | 重置收藏数据 | A2 数据不变量；A3 |
| FP-5 | 权限：不能编辑/删除他人文章 | 需求/权限规则/环境+双账号 | 用户 B 越权编辑/删除用户 A 文章被拒 | API 403/错误或 UI 隐藏/拒绝，数据未变 | 重置文章与账号 | A2 权限；A3 越权写拒绝 |
| FP-6 | 列表分页、排序、标签筛选的数据一致性 | 需求/API 规范/UI/数据 | 分页/排序/标签筛选结果与数据一致 | 每页数量/排序/筛选集合正确，无重复/遗漏 | 重置文章数据 | A2 数据不变量；A1/A2 |

**A1（≥2 个闭环）建议选取**：FP-1（注册/登录/受限访问，只读或最小写）+ FP-2（文章创建→列表/详情→编辑→删除，含读回）；FP-5 作为权限增强项。P0-2 需逐项写清：输入材料引用、目标、预期、重置方式、账号与角色、是否只读/写（与 `InputBundle` 示例对齐）。

### 14.3 clean / seeded 方案与埋雷清单

| 项 | 方案 |
|---|---|
| 版本与镜像 | 固定开源项目 commit SHA + 构建产物/容器镜像 tag（如 `clean@<sha>`、`seeded@<sha>`）；确保可重复构建 |
| 变体构建 | `variant=clean` 原样构建；`variant=seeded` 在本地副本应用补丁/分支（不修改上游仓库），每类埋雷独立 patch 或合并为可开关集合；构建后打 tag/digest |
| 回滚 | `git revert`/`git checkout <tag>` 或切换镜像 tag；重置脚本恢复数据；P0-2 提供 `build-seeded.sh` 与 `rollback.sh`（幂等） |
| 数据重置 | 每个夹具/每次重复运行前执行 `reset`（清库+种子数据），记录 `reset_ref` 与校验和（行数/关键记录） |
| 埋雷类别（≥3，建议 5） | ① 超长/非法输入仍保存（绕过长度/必填校验）；② 越权可编辑/删除他人文章；③ 收藏/评论计数与列表不一致；④ 删除后仍显示/回读仍存在；⑤ 校验提示缺失（错误文案不出现或可提交） |
| 每个埋雷的取证 | 埋雷 ID、改动位置（分支/文件级）、预期检出形态（`fail` 或明确 `blocked` + `attribution_category=product_defect`）、对应功能点/用例、验证命令；**禁止**埋雷导致环境不可用或假通过判定 |
| clean 预期 | 全部用例 `pass`（或明确 `blocked` 且原因可解释，不得 `unverified` 掩盖）；`false_pass_count=0` |
| seeded 预期 | 每个埋雷对应至少 1 条用例 `fail` 或正确归因的 `blocked`；任何 `pass` 即计假通过（硬门禁 0） |

### 14.4 环境、重置与源码基线冻结

- **起停/重置**：P0-2 提供一键 `up` / `down` / `reset` / `status`（容器或本地均可），记录端口、访问地址（仅 loopback/本地域名）、测试账号与角色（只存凭据引用，不落明文）、数据状态与校验。
- **源码基线冻结**：`aitest v0.6.0` 基线建议锚定 `aitest-source-v0.6.0.zip` SHA-256 `5b2e43da…` 与仓库 `v0.6.0` tag（`6a22b5d…`）/ `main@9044c27…`；开源验证项目锚定 P0-2 记录的 commit SHA + 构建 digest；所有证据标明版本/SHA/时间/取证人。
- **无内网/真实凭据**：仅本地/容器环境，账号为测试夹具专用；证据中不得出现真实凭据或内网地址；重置脚本失败应显式报错，不得继续跑（避免脏数据误判）。

### 14.5 人工复核对照方案（A2 一致率）

- **复核主体**：由验证工程师/人工（非工具执行者本人）对 `Verdict` 做独立复核；工具不自判通过。
- **抽样**：① 全部 `seeded` 的 `fail`/`blocked`/`unverified` 与全部 `pass`（假通过风险最高）；② `clean` 中至少 20% 用例（含全部 `fail`/`blocked`/`unverified`）；③ 人工复核样本总数建议 ≥ 全部用例的 20% 且 ≥ 10 条（不足 10 条则全量）。
- **记录**：夹具/用例 ID、工具 `Verdict`、人工结论（pass/fail/blocked/unverified）、依据证据、复核人、时间；不一致时分类（判定引擎缺陷/用例或预期缺陷/环境噪声/需求歧义）并回写问题单。
- **指标**：`human_agreement_rate = 一致样本数 / 复核样本数`，门禁 `>= 0.95`；任何**假通过**（人工判 fail/blocked 但工具 `pass`）无论一致率一律计硬失败（`false_pass_count == 0`）。
- **与 `eval run` 的关系**：人工复核结果写回夹具 ground truth / 复核记录文件，`eval run` 汇总计算一致率；人工复核不通过则 P1/P2 不得验收。

### 14.6 P0-2 交付清单（与本设计的接口）

1. 环境脚本与说明（`up/down/reset/status`、端口、账号引用、数据状态）；2. 固定版本与构建 digest；3. 6 类功能点清单（§14.2 逐项字段）；4. clean/seeded 构建与回滚脚本、埋雷清单（§14.3）；5. 评估夹具目录（`aitest/evaluation-fixture@1` 最小字段）与 `eval run` 冒烟；6. 人工复核记录模板与样本；7. 证据与复现命令。P0-2 完成后由 Tester 独立复验。

---

## 15. P2 增量设计：任务级写用例编译与写阶段清理/恢复（contract-v2，D-062）

> 依据：根 AE-1877 / RE-1001 baseline-v2（D-062、D-063）；`contract-v1`（`api-contract.md` rev 7）为不变基线；
> 源码基线：`github.com/chuandever/ai-test` `agent/feature/ae-1921` @ `4a2831a182ed4190935e8d8f02d302f7aa2a02cf`（PR #16，D-063；合并后取根分支最新 SHA）。
> 本节是 P2 唯一设计口径；与 §1–§14 冲突时以本节为增量覆盖，未涉及部分沿用原文。

### 15.1 目标、范围与非目标

**目标（来自 AE-1936 任务书 + D-062）**

| 编号 | 需求 | 落点 |
|---|---|---|
| R1 | 写用例表达与编译契约：`write: true`/`phase: 2` 如何声明写能力调用、输入、断言/回读、清理步骤映射；项目 `capabilities/` 能力进入 plan/design 可见表与执行前对账 | `api-contract.md` §5.4.1/§5.4.3/§5.4.2；本 §15.4/§15.5 |
| R2 | `writePlanFor` 生产注入与生命周期：write case → WritePlan 编译入口、编译结果注入边界；执行中 cancel→清理→回读无残留→resume 的契约与状态 | `api-contract.md` §5.9/§6.3/§6.5/§7；本 §15.6/§15.8 |
| R3 | D-057 与 A1 写闭环取证口径：账本终态 `attempted/ok/residue`、目标站回读/恢复证据格式、A1 写闭环五件套 | `api-contract.md` §5.9/§5.6；本 §15.8/§15.9 |
| R4 | B1/B2/B4/B5 埋雷评估方案：最小写能力/数据准备能力、评估夹具与期望（fail/blocked + 归因） | 本 §15.10；`api-contract.md` §5.8/§6.10 |
| R5 | 契约与 Schema 增量：`api-contract.md`/`design.md`/`db-change.md`/Schema/示例/`test:contract`；向后兼容（旧用例 `case_hash` 不变） | 本 §15.12；`db-change.md` §9；README 变更清单 |
| R6 | 实现任务拆分建议、资源要求、S4 缺口 Q25/Q26/Q30/Q31/Q32 处置归属 | 本 §15.14/§15.15；README 任务卡 |

**非目标（不做）**

- 不改只读守卫、写授权四点、判定四态与 `evidence_gate@1` 公式、证据门禁语义（如确需变更须显式版本化；本次无）。
- rev 8（D-104/D-105/D-106）口径修订不改变 `evidence_gate@1` 公式、§5.4.2 规则 1/7、`write_success_rate` 与 `post_cleanup_*` 口径；仅收紧写用例生成/手写静态边界并澄清 judge 证据路径口径。
- 不改 `aitest case run` / `aitest apply run` 既有行为；旧用例 `case_hash` 不变；`aitest/case@1` 不升 `case@2`。
- 不做 DOM/UI 级写后交互断言（`click/fill/expect_*` 混入写用例）——P2 写用例以能力/API 与回读断言为准；B5 的 UI 提示展示级断言列后续（见 §15.10 已知边界）。
- 不做 P3/P4（知识复用闭环、L3 自主），不引入数据库/常驻服务，不改 `project.yaml` 结构。

### 15.2 已核实的代码/契约事实（`aitest@4a2831a`）

| 事实 | 证据 |
|---|---|
| `writePlanFor` 仅为可选钩子，仅两处透传，生产 CLI 未注入 | `src/execute/taskExecutor.ts:114`、`:558`；`src/orchestrator/engine.ts:171`、`:1704`；`src/commands/taskCmds.ts:108-124` 只注入 `cleanupPendingWrite` |
| 仓库无「write case → WritePlan」编译器；写用例在无 hook 时预检收口 `write_approval_required` | `src/execute/taskExecutor.ts:172-178`（`isWriteCaseDefinition`）、`:558-570` |
| 写执行路径已具备：账本、写锁、预算、清理残留阻塞、清理账本持久化 | `src/execute/taskExecutor.ts:585-640`；`src/execute/cleanupLedger.ts:284-330`、`:620-691` |
| `caseRunner` 解析只接受 v0.6.0 `CASE_ACTIONS`，`requires` 只接受 6 项内置能力 | `src/core/caseRunner.ts:1060-1070`、`:1091-1094` |
| `seed_data`/`cleanup_data` 在 v1 预留动作表但对应 `data_prepare_cleanup.available=false` | `src/contracts/constants.ts:88-105`；`src/execute/capabilityOutlet.ts:20`；`src/design/staticValidate.ts:54-74`、`:146-152` |
| 能力表视图只含内置能力；plan/design 阶段未传项目能力 | `src/plan/capability.ts:28-52`；`src/orchestrator/stages.ts:175-224`；`src/orchestrator/engine.ts:1134`、`:1197-1201` |
| G4 已校验写用例来源（write_sandbox/needs_write）、cleanup 非空、能力声明 | `src/design/staticValidate.ts:1050-1099`；`src/brain/validator.ts:1137-1160` |
| `applyRunner` 写步骤固定读能力 `readback`，非 2xx 直接判失败，无 `expect_rejection` | `src/core/applyRunner.ts:545-570`、`:620-635`；`src/core/writePlan.ts:10-25` |
| `teardownHandle` 计算了清理回读但 `CleanupRecord` 不携带 `readback`，账本条目无清理回读 | `src/core/applyRunner.ts:1110-1120`、`:1200-1215`；`src/types.ts:1040-1051`；`src/execute/cleanupLedger.ts:372-382` |
| 任务取消需获取任务锁；`CANCELLED` 为终态不可 resume；`cleanupPendingWrite` 已接入 cancel/resume | `src/orchestrator/engine.ts:2589-2642`、`:2277-2298`、`:1624-1633`；`src/orchestrator/stateMachine.ts:6-10` |
| 写审批绑定 `capability_ids/scopes/environment/approval_ref/irreversible/write_policy_hash`；`environment` 取 `InputBundle.target.environments[0].id` | `src/orchestrator/approvals.ts:505-520`、`:613-700`、`:710-770` |
| eval 只驱动 task pipeline，CLI 未注入写执行依赖；夹具已有 `execution_mode`/`execution` 透传 | `src/eval/runner.ts:126-150`；`src/commands/evalCmds.ts:108`；`src/eval/fixtures.ts:390-430` |
| 写闭环指标与门禁已存在（`write_success_rate`/`residue_count`，有写闭环时启用门禁） | `src/eval/collect.ts:312-361`；`src/eval/metrics.ts:279-313` |
| contract 测试读取固定 `docs/contracts/contract-v1/` 且 `contract-archive` 校验 `schemas/v1` 与 `examples` 全量清单 | `tests/contract/contract-archive.test.ts:15-45`；`tests/contract/contract-text.test.ts:15`；`tests/contract/dto-schema.test.ts:11`；`tests/contract/schema-examples.test.ts:7-30` |

| `applyRunner` 主循环在任一步骤非 `passed` 时 `break`，清理步骤若混在 `steps[]` 中不会在失败/取消后执行；`teardownAll` 在 `finally` 清理打开句柄 | `src/core/applyRunner.ts:1395-1456`、`:1200-1215` |
| preflight 对所有 `reversible != none` 写步骤强制 `handle`；`cleanup` 步骤引用未登记句柄返回 `UNKNOWN_HANDLE` | `src/core/applyRunner.ts:1335-1339`、`:974-1007` |
| `handleReadyToExecute`/`confirm` 写 `last_safe_state=READY_TO_EXECUTE`；`EXECUTING` 仅在待清理恢复、用例完成 `onCaseExecuted` 或执行阶段结束写入 | `src/orchestrator/engine.ts:1494`、`:2002`、`:1656`、`:1719`、`:1774` |
| `computeWriteMetrics` 对计划写用例计入分母，要求账本 `entries.length > 0` 且全部 `entrySucceeded`；`entrySucceeded` 依赖 `readback.passed !== false` | `src/eval/collect.ts:322-347` |
| 写审批 `--all` 仅取 plan `write_sandbox` 测试点 `capability_requirements`，不包含写用例 `capability_claims` | `src/orchestrator/approvals.ts:583-600` |
| `verifyWriteApproval` 不校验 `environment`；`resolveEnvironmentId` 取 bundle `environments[0].id` | `src/orchestrator/approvals.ts:519-530`、`:710-770` |

**rev 6 已核实代码事实（`aitest@d3ab500f`，PR #22 合并后根分支，2026-12-27）**

| 事实 | 证据 |
|---|---|
| 句柄运行时作用域 `handleScope` 暴露 `result`/`before`/`input` 并展开响应体顶层字段；`baseScope` 以句柄名映射 `handleScope`；用例能力步骤模板（`input`/`expect`/`idempotency_key`）以该作用域渲染 | `src/core/applyRunner.ts:119-129`、`:554-569` |
| 编译器 `validateTemplates` 当前允许任意 `${<已声明句柄>.<非空路径>}`（接受 `${article.slug}` 简写；仅 `run`/`env`/`project` 限字段）；rev 6 需收紧为唯一 `${<handle>.result.<JSON 字段路径>}` | `src/execute/writeCaseCompiler.ts:111-116`、`:158-191` |
| 能力文件模板（`request`/`before`/`readback`/`cleanup`/`restore`）以 `{ input, result, before }` 顶层作用域渲染（如 `${result.article.slug}`、`${input.tag}`），不是句柄模板 | `src/core/applyRunner.ts:608-626`、`:784`、`:1218-1250` |
| 编译器已校验输入键/必填（`validateCapabilityInput`）、`expect_rejection`、模板与 secret 禁用；但 `parseCheckSpec` 忽略未知键（`expect` 中 `json` 数组/`assertions` 等被静默忽略的根因） | `src/execute/writeCaseCompiler.ts:224-260`、`:276-296`；`src/core/checkSpec.ts:8-64` |
| G4 写用例校验仅校验 `expect` 为对象、写步骤禁 `expect`、`expect_rejection` 形态；未校验输入键/必填、`expect` 允许键、模板引用/写法 | `src/design/staticValidate.ts:1302-1665`（`:1451-1510`、`:1631-1637`） |
| 项目能力表条目当前为 `{ capability, available, summary, effect, reversible, scope, readback: boolean }`，缺结构化 `inputs`/`readback` 摘要/`cleanup`/`restore` 摘要；G4 以 `entry?.readback !== true` 判无回读断言 | `src/plan/capability.ts:6-16`、`:39-63`；`src/design/staticValidate.ts:1475`、`:1637` |
| `planBuilder.normalizeStrategyPhases` 未按 `needs_write` 校正 Brain 阶段归属；`planValidator` 仅校验 `needs_write=true` 不在写阶段（`plan_write_out_of_phase`），未拒绝 `needs_write=false` 位于 `write_sandbox` | `src/plan/planBuilder.ts:183-239`；`src/plan/planValidator.ts:280-294`、`:322-327` |
| design 批次 `planDesignBatches` 按 plan 阶段取点，未按 `needs_write` 过滤；`caseSchemaForDesign` 的 `input` 描述写 `${handle.path}` | `src/design/designPipeline.ts:140-207`、`:240-300`（`:287`） |
| G4 失败重试：引擎回 `DESIGNING` 重试一次后 `BLOCKED/case_static_invalid`；design pipeline 内部 Brain 校验重试耗尽为 `BLOCKED/brain_invalid_after_retries` | `src/orchestrator/engine.ts:1529-1568`；`src/design/designPipeline.ts:568-590`、`:646-665` |
| 仓库写用例示例 `examples/write-case.example.yaml` 3 处仍为 `${article.slug}` 旧简写；`contract-archive.test.ts` 的 `FROZEN_V2_DOC_SHAS` 仍为 rev 5 四份 SHA；`docs/contracts/contract-v2/MANIFEST.json` 内含 examples 全量清单；须随 RE-1001-34 改写示例并同步归档 MANIFEST/冻结 SHA | `examples/write-case.example.yaml:111,121,129`；`tests/contract/contract-archive.test.ts:13-22`；`docs/contracts/contract-v2/MANIFEST.json` |

**rev 7 已核实代码事实（`aitest@7b80f391`，PR #23 合并后根分支，2026-12-27）**

| 事实 | 证据 |
|---|---|
| `parseCaseDefinition` 已校验各动作必填字段（`goto` path/url、`click` selector、`click_link` text、`select`/`choose`、`fill`、`hover`、`press`、`expect_value`/`expect_text`/`expect_count`/`expect_url`/`expect_visible`、`auth_prompt`、`http_get` 需 url 或 path、`download`、`expect_file`/`expect_document` 等）；`loadCaseFile` 在 auto-confirm 阶段调用并将错误包装为 `CONFIG/validation_failed` | `src/core/caseRunner.ts:1177-1345`（`http_get` 在 `:1297-1299`）、`:1647-1663` |
| `parseCapabilityStepFields` 仅处理 `seed_data`/`cleanup_data`，对其它动作直接 return，不拒绝只读动作携带 `capability`/`input`/`handle`/`expect_rejection`/`idempotency_key`；G4 `staticValidate` 对步骤仅校验 action 白名单/阶段可用性，未校验只读动作字段归属，也未校验动作必填字段（`http_get` 缺 `path`/`url` 可通过 G4） | `src/core/caseRunner.ts:980-1031`；`src/design/staticValidate.ts:583-775` |
| G4 证据计划校验当前只拒绝写用例 `dom`/`file`、生成用例 `manual`/`screenshot`/`api` 的特定绑定，未校验 `data` 与绑定动作（`data` 绑定 `http_get` 放行，运行期恒缺失）、未校验 `dom` 与 `api`/`data` 动作的互斥 | `src/design/staticValidate.ts:1041-1244`（`:1135-1142`、`:1186-1196`） |
| `evidenceGate` 的 `API_STEP_ACTIONS` 仅含 `http_get`/`http_request`/`expect_response`/`wait_for_response`；`DATA_STEP_ACTIONS` 含 `assert_*` 与用例动作 `seed_data`/`cleanup_data`，而写用例运行期 `StepResult.action` 为 `seed`/`query`/`cleanup`（`applyRunner` 编译后动作）→ 写用例 `api`/`data` 恒判缺失（Defect 6 根因） | `src/judge/evidenceGate.ts:26-42`、`:303-329`、`:472-518`；`src/core/applyRunner.ts`（`executeQueryStep`、`executeCleanupStep`） |
| 写能力步骤运行期 `readback` 形状：`seed`/`query` 含 `readback.request.status`（`seed` 另含 `readback`/`apply`/`handle`；`query` 含 `body_preview`/`expect`）；`cleanup` 为 `{handle, kind, method, url, status, ok, readback?}`（状态在 `readback.status`）；未登记句柄 skip 为 `{handle, skipped: true, reason}`；`expect_rejection` 成功/不匹配读值含 `readback.request.status` 与 `readback.expect_rejection.status` | `src/core/applyRunner.ts:620-735`、`:773-835`、`:1050-1121`、`:1123-1160`；AE-1975 round2 证据 `task-20261227-bbe538c8/runs/*`、`task-20261227-fc20cce2/runs/*` |
| `legacyAdapter.inferEvidenceTypes` 将部分 `assert_*`（`assert_data_distinct`/`assert_series_order`/`assert_row_pattern`/`assert_rows_in_set`/`assert_row_set`）归入 `DOM_ACTIONS` 推导为 `dom`；真实旧用例夹具 `examples/r3-cases/` 大量使用 `assert_*`。**既有单测直接依赖该推导**：`tests/unit/design/legacyAdapter.test.ts:303-319`「规范化真实旧用例夹具并通过 G4」读取 `tc-01-aging-sort.yaml`（3 个 machine 预期项 `step_ids` 为 `assert_series_order` 步骤），断言 `expected_items.every(item => item.evidence_type.includes('dom'))`（`:314`）且 `validateCasesStatic(...).passed === true`（`:318`）；`synthesizeEvidencePlan` 取首个非 `manual` 的 `evidence_type` 生成证据项 `type`。因此 rev 7「`assert_* → data`（`dom` 绑定 `assert_*` → G4 `case_static_invalid`）」与该 UT 冲突：若改映射为 `data` 则 `:314` 断言失败，若保留 `dom` 则 `:318` G4 校验失败；**D-099 裁决（选项 A）**：维持单源映射 `assert_* → data`、`dom` 绑定 `assert_*` → G4 `case_static_invalid`（所有 `source.kind` 一致，不设 `legacy_import` 来源作用域例外）；RE-1001-36 将 `legacyAdapter.inferEvidenceTypes` 对齐共享映射，并授权更新 `legacyAdapter.test.ts:314` 期望 `dom`→`data`（保留 `:318` G4 通过断言作为替代保护，补断言：`data` 绑定 `assert_*` 通过、`dom` 绑定 `assert_*` 报 `case_static_invalid`；PR 描述按工作区 §一.6 逐条登记）；既有内部不一致：`evidenceGate` 的 `DATA_STEP_ACTIONS` 已含 `assert_*`，`legacyAdapter` 的 `DOM_ACTIONS` 仍含 `assert_*`；`assert_json`（P2 动作）纳入共享映射时同步补入 `DATA_STEP_ACTIONS`；`legacy_import` 归一输出中由 `assert_*` 覆盖的预期项 `evidence_type` 与合成 `evidence_plan.items[].type` 由 `dom` 变 `data`，历史/在途 `legacy_import` 归一用例需重新导入（影响面限历史/临时任务，P2 未发布）。`inferEvidenceTypes` 单测 `:273-301` 只覆盖 `expect_*`/`http_get`/`expect_document`/`screenshot`/`goto`，不含 `assert_*`；冲突来自夹具测试 `:303-319` | `src/design/legacyAdapter.ts:35-49`、`:60-100`、`:108-123`；`tests/unit/design/legacyAdapter.test.ts:273-301`、`:303-319`；`examples/r3-cases/cases/confirmed/tc-01-aging-sort.yaml` |
| design 提示词 `evidence_plan_rule` 现写「dom/data→对应断言或回读步骤」、未写只读批次能力表达与动作字段边界；`allowedDesignActions` 只读批次保持只读动作集但 `capabilityStepContractText` 仍注入；`designPhaseRule` 未说明只读动作不得携带能力字段 | `src/design/designPipeline.ts:411-432`、`:377-379` |
| `staticValidate` 既有测试含 `dom` 绑定 `goto`（仅验证无绑定错误，另报 `case_static_invalid`）；`evidenceGate` 测试断言 `data` 绑定 `expect_visible` 缺失、`data` 绑定 `assert_data_distinct` 存在；`designPipeline` 测试 `dom` 绑定 `expect_visible`、`data` 绑定写能力 `seed_data` 均合法 | `tests/unit/design/staticValidate.test.ts:579-588`；`tests/unit/judge/evidenceGate.test.ts:511-539`、`:756-834`；`tests/unit/design/designPipeline.test.ts:657-690`、`:862-916` |

**rev 8 已核实代码事实（`aitest@321097e6`，PR #24 合并后根分支，2026-12-27）**

| 事实 | 证据 |
|---|---|
| `applyRunner` 主循环在任一步骤 `status !== 'passed'` 时 `break`，其后主步骤不执行；清理阶段（`plan.cleanup_steps`）在主循环 `break` 后独立执行 | `src/core/applyRunner.ts:1719-1737`、`:1738-1740`；AE-1975 round3 证据（`AE-1975-round3-evidence.zip` sha256 `ddc8c648…e41a`）：B1 seeded `task-20261227-3d37281c` `tc-rw-blank-title-01`（`st-1 expect_rejection` → `st-2`）`evidence_gate.required=3/present=2/gaps=["missing:ev-2:data"]`（0.6667）；B1 seeded attempt1/2 `evidence_completeness` 0.818182 / 0.8、B2 seeded 0.933333（FAIL），verdict 均 `fail/product_defect/matched=true`、`false_pass=0`、`residue=0`、`write_success_rate=1` |
| `evidenceGate` 计数集合：`counted = items.filter(i => i.required === true \|\| run.status !== "passed")`，失败/阻塞时全部 items（含 `required=false`）计入分母；判定按绑定步骤是否已执行/present，无 expected-failure 特例 | `src/judge/evidenceGate.ts:540-542`、`:528-538`；`api-contract.md` §5.4.2 规则 1/7 |
| G4 证据计划校验当前做 ID/类型/绑定/覆盖等检查，未校验 `evidence_plan.items[]` 是否绑定位于 `expect_rejection` 之后的主步骤（R3-1 根因）；`compileWriteCase` 无该约束 | `src/design/staticValidate.ts:1093-1309`；`src/execute/writeCaseCompiler.ts:255-475`；AE-1975 round3 证据 |
| G4 写用例清理校验要求 `cleanup.steps` 非空且 `always_run=true`、允许 `cleanup_data` 或只读 `seed_data`，但未要求至少 1 条只读能力回读（R3-2 根因）；`compileWriteCase` 的 `normalizeDefinitionCleanup` 仅要求非空数组 | `src/design/staticValidate.ts:1422-1429`、`:1626-1753`；`src/execute/writeCaseCompiler.ts:228-244`；AE-1975 round3 证据：B4 clean `task-20261227-fa8cdf2b` `case-f2-006-blank-title` `post_cleanup_readback=[]` → `write_success_rate` 8/9=0.8889（attempt3 重跑通过） |
| `engine.ts` 的 judge 阶段调用 `judgeCaseWithTriage` 未传 `projectDir`；`judgeCase` 接收 `projectDir` 并传给 `evaluateEvidenceGate`，`evaluateEvidenceGate` 缺省 `createEvidenceResolver(input.projectDir ?? '')`，相对 `EvidenceRef` 经 `path.resolve(baseDir, refPath)` 以进程 cwd 解析（R3-3 根因）；`JudgeWithTriageInput extends JudgeInput`（已含可选 `projectDir`） | `src/orchestrator/engine.ts:2105-2116`；`src/judge/verdictEngine.ts:20-32`、`:161-167`；`src/judge/evidenceGate.ts:150-160`、`:515`；`src/judge/triage.ts:388-400`；AE-1975 round3 证据：`task-20261227-58e458da` cwd≠项目目录 → required screenshot 恒缺失，直接 `judgeCase({projectDir})` 则 gaps=[] |
| 项目级登录态缓存 `knowledge/state/<host>.json` 跨任务/任务内污染匿名基线（R3-4 观察，本轮不修，登记 backlog RE-1001-39）；既有写用例示例 `examples/write-case.example.yaml` 的证据绑定为 `s1–s5` 与清理回读 `qc1`，`cleanup.steps[]` 含只读 `seed_data` 回读 `qc1`（满足 rev 8 两条规则） | `src/commands/caseCmds.ts:326`；AE-1975 round3 证据：`task-20261227-58e458da`、`task-20261227-a31b6fde`；`examples/write-case.example.yaml:58-92`、`:147-165` |

**rev 9 已核实代码事实（`aitest@2f023f42`，PR #25 合并后根分支，2026-12-27）**

| 事实 | 证据 |
|---|---|
| `evidenceGate` 写能力步骤 `data` 存在仍要求绑定步骤 `status === 'passed'`（失败/阻塞步骤即使有有效 `readback`/`assertions` 也判缺失，R4-1 机制 2 / R4-2b 根因）；`stepExecuted` 已判定「已执行」为 `status ∉ {blocked, skipped}`（含 `failed`）；`api` 判定用 `readback.request.status` / `readback.expect_rejection.status` / `readback.status` 数值状态 | `src/judge/evidenceGate.ts:336-340`（`data` 的 `status !== 'passed'`）、`:288-290`（`stepExecuted`）、`:308-334`（`api`）、`:210-225`（`hasMeaningfulAssertion`/`hasMeaningfulReadback`）；AE-1975 round4 证据（`AE-1975-round4-evidence.zip` sha256 `51184a14…37fe`）：B4 seeded attempt1 completeness 0.736842 / wsr 0.875、attempt2 completeness 1 / wsr 0.777778（7/9） |
| `applyRunner` `expect_rejection` 状态命中但 `body_contains` 未命中时仍走通用失败分支：`error.message` 为「写请求未按预期被拒绝：期望 HTTP 400/422 且响应体包含 title，实际 HTTP 422」，assertion `actual` 仅为 `HTTP 422`（未区分状态命中 vs 响应体未命中、未附响应体摘要）；readback 已含 `request.status`、`body_preview`、`expect_rejection{status,expected_status,body_contains,matched}`；2xx 接受分支 message 为「写请求返回 <status>，未按预期被拒绝」 | `src/core/applyRunner.ts:638-727`（状态/响应体判定 `:643-646`、失败分支 `:702-726`、readback `:714-720`）、`:757-770`/`:884-922`（意外 2xx）；AE-1975 round4 证据：B5 seeded 4/4 轮 attribution_category=`test_defect`（期望 `product_defect`），attempt1 其余门禁 pass |
| `triage` 上下文 `failed_steps[]` 当前仅含 `id`/`action`/`status`/`assertions`/`error`/`evidence`，不含步骤 `readback`（含 `expect_rejection` 判定与响应体预览） | `src/judge/triage.ts:171-180`、`:194`；AE-1975 round4 证据：B5 seeded attempt2 r2 `evidence_completeness` 0.9375 FAIL（`missing:EV-TP01-01-DATA:data`，绑定 `expect_rejection` 步骤） |
| `collect.computeWriteMetrics` 零账本分支要求 `post_cleanup_readback` 全部 `result === 'passed'`（未校验 `ledger_totals.writes === 0`、未按「已执行+有效观测」判定），B4 seeded 共享任务级 tag `e2e-${run.short}` 下前序用例残留使零账本空白标题用例清理回读 `articlesCount=0` 断言失败（`result='failed'`）→ 记 wsr 失败；`write-closure.readback` 四字段聚合仍按 `result === 'passed'` 计 `post_cleanup_passed` | `src/eval/collect.ts:378-448`（零账本 `:410-447`、全 passed 要求 `:436`）、`src/execute/writePlanRuntime.ts:586-604`/`:642-643`（`post_cleanup_passed` 公式）；AE-1975 round4 证据：B4 seeded wsr 7/8、7/9，residue=0、false_pass=0、AC/TP/src=1 |
| `post_cleanup_readback[]` 条目由 `applyRunner` 清理阶段 query 步骤生成，含 `step_id`/`capability?`/`result`/`readback?`/`assertions?`；query 步骤失败（断言不匹配）仍保留 `readback`（`request.status`/`body_preview`/`expect`）与 `assertions` | `src/core/applyRunner.ts:1049-1110`（`executeQueryStep`）、`:1750-1771`（清理阶段 push `postCleanupReadbacks`）；`src/contracts/types.ts:833-840` |

### 15.3 总体方案与模块边界

**方案一句话**：P2 不新增写用例 DSL，而是把 `contract-v1` 已预留的 `seed_data`/`cleanup_data` 两个动作启用为**写能力步骤**，由确定性编译器 `compileWriteCase` 一对一编译为现有 `WritePlan`（`seed`/`save`/`invoke`/`query`/`cleanup`），经既有 `applyRunner` 在项目写锁与写审批下执行；生产 CLI/评估入口注入 `writePlanFor` 工厂并管理写会话生命周期；取消采用协作式 `cancel.request.json` + `--resumable` 走既有 `BLOCKED` 可恢复路径（不新增 TaskState、不改 `CANCELLED` 终态语义）。

```text
Brain plan/design ──(能力表含项目 capabilities/)──► 写用例 (case@1 + capability steps)
        │                                                   │
        ▼                                                   ▼
   G3 / G4 静态门禁（能力声明、write_sandbox、cleanup、证据绑定）
        │                                                   │
        ▼                                                   ▼ 编译（纯函数，无 Brain）
   G5 审批（case hash + write approval + capability_hashes + environment）
        │                                                   ▼
        ▼                                          WritePlan + manifest（落盘 write-plans/）
   taskExecutor (mode=full/readonly_then_write)            │
        ├─ 写锁 acquireWriteLock ◄─────────────────────────┤
        ├─ writePlanFor(definition, index, ctx) ──► 写驱动/会话（openSession + login + PlaywrightWriteDriver）
        ├─ runApplyPlan(plan, driver, audit, onProgress→ledger, shouldCancel)
        │     steps: query / seed(expect_rejection?) / cleanup；readback + audit；finally teardownAll + revoke
        ├─ ledger.recordRunResult → 残留检查 → 预算 recordWrite
        └─ release 写锁 + dispose 会话
        │
        ▼
   settlePendingWrites(cleanupPendingWrite) → judge（Verdict）→ deliver（五件套；write-closure.json）
```

**新增/修改模块边界**

| 模块 | 变更 | 职责/边界 |
|---|---|---|
| `src/execute/writeCaseCompiler.ts`（新增） | 纯函数 `compileWriteCase(input): { ok: true, plan, capabilityIds, capabilityHashes } \| { ok: false, errors }`；rev 6：输入键/必填、只读 `expect` 单对象允许键（拒绝 `json` 数组/`assertions`/未知键）、句柄模板唯一写法 `${<handle>.result.<path>}` 校验与 G4 同口径 | 只做映射与静态校验；不打开浏览器、不读环境变量凭据、不写文件 |
| `src/execute/writePlanRuntime.ts`（新增） | `createWritePlanExecutionFactory({ project, taskId, env, ... })` 返回 `writePlanFor` 钩子 | 编译 → 落盘 `write-plans/` → 打开/准备写会话 → 返回 `WritePlanExecution`（含 `dispose`）；会话与 `dispose` 归钩子所有，`taskExecutor` 在 `finally` 调用 |
| `src/orchestrator/cancelRequest.ts`（新增） | `readCancelRequest` / `writeCancelRequest` / `clearCancelRequest` | `tasks/<task_dir>/cancel.request.json`（`aitest/cancel-request@1`）读写；文件级原子写；不持有任务锁 |
| `src/core/applyRunner.ts` | 加法：`WritePlanStep.expect_rejection` 执行分支；`WritePlan.cleanup_steps[]` **独立清理阶段**（主步骤失败/取消后仍总是执行，再 `teardownAll`）；`executeCleanupStep` 对「已声明未登记句柄」skip passed；`CleanupRecord.readback`；`ApplyRunOptions.shouldCancel`；清理后回读值写入 `cleanup.records` 与 `post_cleanup_readback` | 不改既有写/只读/授权语义；手写 `apply run` 计划（无 `cleanup_steps`）行为不变；`prepareSession` 外部行为不变 |
| `src/core/writePlan.ts`、`src/types.ts` | 加法：`WritePlanStep.expect_rejection`；**`WritePlan.cleanup_steps?: WritePlanStep[]`**；`CleanupRecord.readback`；`WriteActionRecord.rejected?`；`parseWritePlan`/`applyRunner.preflight` 校验 `cleanup_steps[]`（动作仅 `cleanup`/`query`；`cleanup` 引用 `steps[]` 已声明句柄且同句柄不可重复；`query` 能力 `effect=read` 且有 `expect`/能力 `readback`、不声明 handle） | 旧写计划文件（无 `cleanup_steps`/`expect_rejection`）保持可解析、行为不变 |
| `src/execute/cleanupLedger.ts` | 加法：快照写 `schema`；`CleanupRecord.readback` 传播进条目 `cleanup.readback`；`pendingEntries`/`cleanupPending` 语义不变 | 旧账本文件可读；残留判定口径不变 |
| `src/execute/taskExecutor.ts` | 加法：`isWriteCaseDefinition` 识别能力步骤；`writePlanFor` 第三参运行上下文；`WritePlanExecution.dispose?`；编译失败预检阻塞；`shouldCancel`；返回取消信息 | 只读路由/预算/重试语义不变 |
| `src/plan/capability.ts`、`src/plan/planBuilder.ts`、`src/plan/planValidator.ts` | 加法：能力表合并项目 `capabilities/`（rev 6 结构化条目 id/effect/reversible/scope/available/summary/inputs/readback/cleanup/restore）；plan 上下文与校验使用合并表；`buildPlanContext` 注入能力步骤契约与相位规则；`normalizeStrategyPhases` 按 `needs_write` 确定性归一；`planValidator` 校验相位不变量 | 内置能力可用性语义不变；冲突 ID 不进入表 |
| `src/design/designPipeline.ts`、`src/design/staticValidate.ts`、`src/design/caseCompiler.ts` | 加法：设计上下文含结构化项目能力表、能力步骤契约与相位规则，`caseSchemaForDesign.input` 描述改 `${<handle>.result.<path>}`，design 不依赖 `untrusted_materials`；写批次按 `needs_write` 取点；G4 写能力步骤规则与编译同口径（输入/expect 形态/模板/cleanup 引用）；`allowDesignActions` 写批次放开 `seed_data`/`cleanup_data`；`capability_claims` 真值读取合并表；`cleanup.steps` 纳入覆盖/证据索引；rev 8 证据放置与清理回读静态校验（G4 与编译同口径） | 只读用例规则不变；Q14/Q18/Q40–Q43 既有校验保持 |
| `src/orchestrator/engine.ts`、`src/orchestrator/approvals.ts`、`src/orchestrator/stateMachine.ts`（不改） | 加法：能力表构建复用；写审批 `--all` 取「测试点 `capability_requirements` ∪ 写用例 `requires/capability_claims`」并集；写审批环境解析 + `capability_hashes`（旧审批 legacy 跳过环境/哈希校验）；写任务进入执行阶段即写 `checkpoint.last_safe_state=EXECUTING`；resume 复核写审批；默认/`--resumable` 取消四组合与 `cancel.request.json` 协作收口；`write-closure.json`（含 `readback` 聚合与 `cases[].completed`）生成 | 不新增 TaskState；不新增 reason_code；状态迁移表不变（可恢复取消走既有 `BLOCKED`）；`CANCELLED` 终态不变 |
| `src/commands/taskCmds.ts`、`src/commands/evalCmds.ts` | 加法：共享 `buildWriteExecutionDeps(context, project, taskId?)` 注入 `writePlanFor` + `cleanupPendingWrite`（task start/resume/cancel 与 eval run 均使用）；`task cancel --resumable` 选项 | 既有命令参数默认值不变 |
| `src/eval/runner.ts`、`src/eval/fixtures.ts`、`src/eval/collect.ts`、`src/eval/metrics.ts` | 加法：写夹具 `write_approval` 自动确认（`--all` 能力并集）后 `task resume`；写执行依赖注入；夹具校验透传 `execution_mode`/`execution`/`write_approval`；`computeWriteMetrics` 增加「零账本条目 + 判定 pass + 含 `expect_rejection` + 清理回读全 pass」计成功口径（§15.10） | 只读夹具行为不变；既有写闭环指标门禁不变 |
| `schemas/v1/*`、`examples/*`、`docs/contracts/contract-v2/` | 见 `db-change.md` §9 与 README 变更清单（Schema 20→24：`cleanup-ledger`/`write-closure`/`write-plans`/`cancel-request` 新增，`write-approval`/`evaluation-fixture`/`task-state`/`test-case-v1` 修改；示例新增 6 个） | 冻结后归档由实现任务提交；DTO↔Schema 全部有对应条目 |
| 不改动 | `src/core/writeAuth.ts`、`src/core/policy.ts`、`src/core/browser.ts` 只读守卫、`src/judge/*` 判定公式、`src/core/lock.ts` | 安全与判定边界不动 |

### 15.4 写用例编译（`compileWriteCase`）

**输入**：`definition: TaskCaseDefinition`（已通过 `parseCaseDefinition`，保留全部 v2 能力步骤字段）、`project: LoadedProject`、`environment: EnvironmentSpec`（生效项目环境）、`taskId`、`now`。

**输出**：`{ ok: true, plan: WritePlan, planFile, capabilityIds, capabilityHashes }` 或 `{ ok: false, errors: Array<{ path, code, message }> }`。

**步骤**：

1. 前置校验：`isWriteCaseDefinition(definition)` 为真；`definition.cleanup.always_run === true` 且 `cleanup.steps` 非空；`steps` 非空。
2. 收集全部步骤（`steps[]` + `cleanup.steps[]`），校验步骤 ID 全局唯一、`action` 合法（`steps`: 仅 `seed_data`；`cleanup.steps`: `cleanup_data` 或只读 `seed_data`）。
3. 每个步骤解析能力：`loadCapabilities(project).capabilities.get(step.capability)`；不存在 → `case_capability_unknown`；能力定义问题（`capabilityProblems` 非空）→ `capability_missing:<id>`；写能力缺 `readback` 同前。
4. 校验输入/句柄/模板/断言（§5.4.3 编译校验清单；rev 6：`input` 键 ⊆ 能力 `inputs` 且必填输入齐全；只读能力步骤 `expect` 仅允许单个断言对象且键属于 `status`/`path`/`request`/`json_path`/`equals`/`exists`/`contains`/`ui`/`same_as`，`json` 数组/`assertions`/未知键一律 `case_static_invalid` 不得静默忽略；写能力步骤禁 `expect`；句柄字段模板唯一写法 `${<handle>.result.<JSON 字段路径>}`，`${<handle>.<字段>}` 简写/未声明句柄/未知作用域一律 `case_static_invalid`）；句柄在声明顺序上必须先用后清；`cleanup_data` 必须引用本计划已声明句柄（可为 `steps[]` 的写步骤句柄，含 `expect_rejection` 的条件句柄）且同一句柄不得重复清理；所有 `reversible != none` 的写步骤（含 `expect_rejection`）必须声明 `handle`（与 preflight 一致）；`expect_rejection` 的 `body_contains` 为 UTF-8 原始响应体全文大小写敏感子串匹配。
5. 按 §5.4.3 映射表生成 `WritePlan`：`steps[]` 仅来自用例 `steps[]`（只读能力 → `query`；写能力 → `seed` 或带 `expect_rejection` 的 `seed`）；`cleanup_steps[]` 仅来自 `cleanup.steps[]`（`cleanup_data` → `cleanup`；只读能力 → `query`）。清理阶段位于独立 `WritePlan.cleanup_steps[]`，**总是执行**（主步骤失败/取消后亦然），随后才 `teardownAll`。
6. 计算 `scope`（WritePlan）、`environment.id`、`approval_ref`（项目 `write_policy.approval_ref` 非空时）；计算 `capability_hashes = [{ capability_id, sha256 }]`（能力 YAML 原始字节 sha256，按 `capability_id` 排序）。
7. 校验产物：`plan.id = write-plan-<case_id>`、`plan.read_only = false`、无重复句柄/保留字；返回。
8. **`expect_rejection` 失败报告与归因上下文（rev 9）**：`applyRunner` 在 `expect_rejection` 失败时，步骤 `error.message` 与 assertion `actual` 必须明确区分失败原因——① 响应状态不在期望集合（含 2xx 接受）；② 状态命中期望但 `body_contains` 子串未命中；③ 其他 4xx/5xx 状态不符。情况②须写明「HTTP 状态符合期望（HTTP <status>）、响应体未包含 `<body_contains>`」并附响应体摘要/预览（`readback.body_preview`，不影响脱敏）；2xx 接受分支写明实际状态。`judge/triage.ts` 构造的 `failed_steps[]` 须包含失败步骤的 `error` 消息、assertion（`expected`/`actual`/`passed`）与 `readback`/`expect_rejection` 判定结果（含响应体摘要），使 `body_contains` 不命中可被归因为 `product_defect`；与 `applyRunner` 输出同口径。不新增 ErrorCode/reason_code（仍为步骤级 `EXPECTED_REJECTION_NOT_MET`），不改变匹配语义（UTF-8 原始响应体全文大小写敏感子串）、通过/失败判定、`readback.request.status`/`readback.expect_rejection.status` 字段形状与 `evidence_gate@1`/`Verdict` 判定规则。

**示例**（rev 6 目标写法；仓库 `examples/write-case.example.yaml` 仍为旧句柄简写 `${article.slug}`，随 RE-1001-34 改写并与本示例对齐）：

```yaml
schema: aitest/case@1
id: tc-article-crud-write
title: 登录用户创建文章、回读、编辑并删除（写闭环）
read_only: false
write: true
phase: 2
plan_id: plan-xxx
test_point_ids: [tp-article-crud]
source: { kind: generated, generator: aitest-brain }
capability_claims:
  - { capability: rw.articles.create, available_at_design_time: true, fallback: blocked }
  - { capability: rw.articles.update, available_at_design_time: true, fallback: blocked }
expected_items:
  - id: ei-1
    description: 创建后回读标题与输入一致
    criterion: machine
    source: { kind: interface_contract, ref: interface-articles-create }
    evidence_type: [data, api]
    step_ids: [s1, s2]
  - id: ei-2
    description: 删除后回读不存在（无残留）
    criterion: machine
    source: { kind: state, ref: rule-article-delete }
    evidence_type: [data, api]
    step_ids: [qc1]
evidence_plan:
  items:
    - { evidence_id: ev-1, type: data, step_id: s1, expected_item_ids: [ei-1], purpose: 写后回读, required: true }
    - { evidence_id: ev-2, type: api, step_id: s2, expected_item_ids: [ei-1], purpose: 回读接口响应, required: true }
    - { evidence_id: ev-3, type: data, step_id: qc1, expected_item_ids: [ei-2], purpose: 清理后无残留回读, required: true }
  min_completeness: 0.95
steps:
  - id: s1
    action: seed_data
    capability: rw.articles.create
    handle: article
    input: { title: "无残留-${run.short}", description: "desc", body: "body", tags: [e2e] }
    idempotency_key: "${run.id}:create"
    covers: [ei-1]
  - id: s2
    action: seed_data
    capability: rw.articles.get
    input: { slug: "${article.result.article.slug}" }
    expect: { json_path: title, equals: "无残留-${run.short}" }
    covers: [ei-1]
cleanup:
  always_run: true
  steps:
    - id: c1
      action: cleanup_data
      handle: article
    - id: qc1
      action: seed_data
      capability: rw.articles.get
      input: { slug: "${article.result.article.slug}" }
      expect: { status: 404 }
      covers: [ei-2]
```

> **模板作用域（rev 6）**：用例能力步骤 `input`/`idempotency_key`/`expect` 引用句柄唯一写法为 `${<handle>.result.<JSON 字段路径>}`（示例 `${article.result.article.slug}`）；句柄上下文根暴露 `result`（写能力响应 JSON）、`input`、`before`（如有），不支持 `${<handle>.<字段>}` 简写（`${article.slug}`、`${aw_created.slug}` 非法）。能力文件模板（`request`/`before`/`readback`/`cleanup`/`restore`）顶层作用域为 `result`/`input`/`before`，如 `${result.article.slug}`、`${input.tag}`，不属于句柄模板，保持原写法；其余允许变量为 `${run.id}`/`${run.short}`/`${env.id}`/`${env.base_url}`/`${project.id}`/`${project.name}`；用例 `input`/`idempotency_key`/`expect` 禁 `${secret:...}`。

> **仓库示例同步（RE-1001-34）**：`examples/write-case.example.yaml:111,121,129` 当前仍为 `${article.slug}` 旧简写，本 §15.4 示例为目标写法（`${article.result.article.slug}`）；RE-1001-34 需改写该示例为 `${<handle>.result.<path>}`，并同步 `docs/contracts/contract-v2/` MANIFEST 与 `tests/contract/contract-archive.test.ts` 的 `FROZEN_V2_DOC_SHAS`（rev 6 冻结 SHA）。

> 说明：`cleanup.steps` 编译为 `WritePlan.cleanup_steps[]`（独立清理阶段）：主步骤 `steps[]` 任一步失败或收到取消请求后仍按声明顺序完整执行 `cleanup_steps[]`（`cleanup` 失败继续后续步骤，全部执行完再 `teardownAll`）。`qc1` 的 `expect.status: 404` 由能力 `rw.articles.get` 的 `request` 渲染得到；`applyRunner` 的 `query` 步骤支持 `expect.status`（`src/core/applyRunner.ts:901-970`），清理阶段回读结果进入 `write-closure.json.cases[].post_cleanup_readback`；`cleanup_data` 对已声明但未登记句柄（`expect_rejection` 预期 4xx 或未执行写步骤）skip passed、不产生账本条目。若能力 `readback` 查询返回 404，需让 `query` 步骤 `expect.status:404` 显式通过；能力自身 `cleanup.readback` 仍按能力文件定义判定。

**G4 与编译的分工**：G4（`staticValidate`）在确认前校验结构与声明（能力存在、claim 一致、步骤/句柄/证据/覆盖），保证编译在正常路径不失败；编译失败保留为执行期防御性收口（`blocked` + `case_static_invalid`），不静默跳过。

### 15.5 能力可见性与执行前对账

1. **能力表合并与结构化条目（rev 6）**：`loadProjectCapabilityEntries(project)` 读取 `<project>/capabilities/*.yaml`（复用 `loadCapabilities`），对每个能力生成结构化条目 `{ capability, available, summary, effect, reversible, scope, inputs, readback, cleanup, restore }`：
   - `inputs`：来自能力 `inputs` 映射，保留字段名、`type`（`string|number|boolean|object|array`）、`required`、`default?`、`description?`（缺省字段省略；无输入能力为 `{}`）；
   - `readback`：摘要对象 `{ declared: boolean, path?, status?, json_path? }`（`declared=capability.readback !== undefined`；`path` 取 `readback.request?.path ?? readback.path`；`status`/`json_path` 取回读断言对应值；缺省省略）；
   - `cleanup`：`{ declared: boolean, method?: string, path?: string, readback: boolean }`（`declared=capability.cleanup !== undefined`；`method`/`path` 取 `cleanup.request`；`readback=cleanup.readback !== undefined`）；
   - `restore`：同 `cleanup` 形状（`declared=capability.restore !== undefined`）。
   全部从项目能力文件派生，内核不得硬编码项目名/字段名/路径。与内置 `CAPABILITY_TABLE_V1` 合并：内置在前（保持既有 `{capability, available, summary}`），项目能力在后；ID 冲突 → 项目能力不加入（`loadCapabilities` 报重复时已有错误；冲突 ID 在 G4/plan 校验报 `case_capability_unknown`/`plan_invalid_ref`）。`data_prepare_cleanup` 在 P2 置 `available: true`（`capabilityOutlet.ts`），`seed_data`/`cleanup_data` 动作可用性随之为真。G4/plan 对回读声明的判定由 `entry?.readback !== true` 改为 `entry?.readback?.declared === true`（实现随 RE-1001-34 更新）。
2. **plan 阶段与相位归一（rev 6）**：`defaultPlanStage`/`buildPlanContext` 接收合并能力表（`PlanStageContext` 增加可选 `capabilityTable`；`engine` 传入 `loadCapabilityTableView(context)`）；`planBuilder.normalizeCapabilityPlan` 的 `available` 从合并表读取；`buildPlanContext.capability_guidance` 与 `execution_guidance` 同步注入能力步骤契约与相位规则：`execution_mode=readonly_then_write|full` 时可规划 `needs_write=true` 测试点与 `write_sandbox` 阶段，`capability_requirements` 可引用项目写能力 ID（`capabilities/` 中 `available=true` 的）并应列全该测试点写用例将使用的项目能力，禁止引用 `available=false` 能力或未登记名称；`execution_mode=readonly` 规则不变（不得规划写测试点或 `write_sandbox` 阶段）；`planValidator` 用合并能力表校验 `capability_requirements` 与 `capability_plan`（`available` 以表为准，不以 Brain 声明为准）。**相位一致性**：`planBuilder.normalizeStrategyPhases` 确定性归一——Brain 将 `needs_write=false` 测试点放入 `write_sandbox` → 移入 `readonly` 阶段；`needs_write=true` 位于任一非写阶段（`readonly`/`api_data`/`visual_a11y`）且 `execution_mode` 允许写 → 移入 `write_sandbox`；不允许写却出现 `needs_write=true` → 不移动，由 `planValidator` 报既有写阶段限制错误（`plan_write_out_of_phase`，§8 既有 reason_code，不新增码）供 Brain 带 `metadata.validation_errors` 重试；`planValidator` 校验归一后不变量：`write_sandbox` 仅含 `needs_write=true` 测试点、非写阶段仅含 `needs_write=false` 测试点、`needs_write=true` 仅在执行模式允许写时规划。
3. **design 阶段与相位分批（rev 6）**：`defaultDesignStage`/`runDesign` 使用合并能力表；`buildDesignContext.capability_table` 输出结构化项目能力条目（同 item 1）；`capability_guidance.rule` 与 `constraints` 增量说明：只读能力步骤 `expect` 仅允许**单个断言对象**、允许键 `status`/`path`/`request`/`json_path`/`equals`/`exists`/`contains`/`ui`/`same_as`（不支持 `json` 数组/`assertions` 数组）；写能力步骤不得声明 `expect`；`input` 键必须属于能力 `inputs` 且必填输入齐全；句柄模板唯一规范写法 `${<handle>.result.<JSON 字段路径>}`（不支持 `${<handle>.<字段>}` 简写）；`cleanup_data` 只能引用已声明句柄（含 `expect_rejection` 条件句柄），恢复类（`restore`）先于删除类（`cleanup`）声明；写用例只在 `write_sandbox` 批次生成，`steps[]` 仅用 `seed_data` 能力步骤、`cleanup.steps[]` 用 `cleanup_data` 与只读 `seed_data` 回读；`capability_claims` 写项目能力 ID（`available_at_design_time` 取能力表真值；写用例只声明实际调用的项目能力，不声明 `data_prepare_cleanup`）；`requires` 仍只写内置 6 项（写用例省略）；`unavailable_capabilities` 不再列出 `data_prepare_cleanup`；`allowedDesignActions()` 在写批次（`batch.phase === 'write_sandbox'`）放开 `seed_data`/`cleanup_data`，只读批次保持只读动作集（避免只读用例使用）。`caseSchemaForDesign` 的 `input` 描述改为 `${<handle>.result.<path>}`。design 请求 `untrusted_materials` 为 0 项时上述规则仍须全部来自 `capability_table`/`capability_guidance`/`constraints`/`case_schema`，不得依赖 `untrusted_materials`。**相位分批**：`planDesignBatches` 写批次 `selected_test_points` 仅含 `needs_write=true` 测试点、非写批次（`readonly`/`api_data`/`visual_a11y`）仅含 `needs_write=false` 测试点；`coverage_map` 必须覆盖该批 `selected_test_points`；写批次不再因相位混入只读测试点而生成非法动作。
**只读批次能力表达与字段边界（rev 7）**：只读批次（`readonly`/`api_data`/`visual_a11y`）表达项目读能力一律使用只读动作（如 `http_get` 必须带 `path` 或 `url` 与 `expect`；路径来自 `system_model`/接口契约/需求材料，内核不得硬编码项目名/接口路径），不得生成为能力步骤（`seed_data`/`cleanup_data`），也不得给只读动作附加 `capability`/`input`/`handle`/`expect_rejection`/`idempotency_key`；计划侧 `capability_requirements` 含读能力不改写只读批次（仍按只读动作生成），能力步骤契约只对写批次（`write_sandbox`）生效。`buildDesignContext.capability_guidance`/`constraints`/`action_reference` 与 `evidence_plan_rule` 同步该字段边界、动作必填字段（至少 `http_get` 需 `path` 或 `url`）与 §15.5 item 4/`api-contract.md` §5.4.2 规则 7 的动作→证据类型映射；`case_schema` 描述不得暗示只读动作可带能力字段。术语澄清：契约与提示中的「只读能力步骤」仅指写用例 cleanup 回读等 `effect=read` 的 `seed_data` 能力步骤（运行期 `query`），不是只读动作。
**写用例证据放置与清理回读生成约束（rev 8）**：`buildDesignContext.capability_guidance`/`constraints`/`evidence_plan_rule` 同步注入：① 写用例 `evidence_plan.items[]` 的 `step_id` 不得引用位于任一 `expect_rejection` 步骤之后的主步骤（`required=true/false` 均禁止）——失败路径验证与无残留回读放 `cleanup.steps[]` 或绑定 `expect_rejection` 步骤自身（`api`/`data`），其余证据绑定位于所有 `expect_rejection` 步骤之前的主步骤；② 写用例 `cleanup.steps[]` 必须至少包含 1 个只读能力回读步骤（`action: seed_data` 且能力 `effect=read`），用于清理后无残留回读。违反由 G4/编译拦截 `case_static_invalid`（设计重试一次后 `BLOCKED/case_static_invalid`）；不改 `evidence_gate@1` 公式与 §5.4.2 规则 1/7。
4. **G4 与编译校验边界（rev 6）**：写用例（`write:true`/`phase:2`/`read_only:false`）在 `write_sandbox` 且 `needs_write=true` 测试点下，由 G4 `staticValidate` 与 `compileWriteCase` 预检执行同等校验：
   - 基础结构：`steps[]` 仅 `seed_data`；`cleanup.steps[]` 仅 `cleanup_data` 或只读 `seed_data`（`capability.effect==='read'`）；能力存在；写能力步骤（effect=write/destructive）被 `capability_claims` 覆盖、claim 真值与合并表一致（只读能力步骤无需 claim）；**所有 `reversible != none` 写步骤（含 `expect_rejection`）声明 `handle`**；`cleanup_data` 引用本计划已声明句柄（可引用条件句柄）且同一句柄不得重复 `cleanup_data`；`expect_rejection` 仅写能力步骤、`status` 为 400–499 非空整数数组、`body_contains` 非空字符串；证据类型限制（`data/api/screenshot/manual`）；`cleanup.steps` 参与步骤 ID 唯一、预期项覆盖与证据绑定；只读用例出现 `seed_data`/`cleanup_data` → `case_write_not_allowed`（既有）。
   - 能力输入：`input` 键必须属于该能力 `inputs`，必填输入（`required=true` 且无 `default`）必须提供且非空（`null`/空字符串视为缺失）；否则 `case_static_invalid`。
   - `expect` 形态：只读能力步骤（含 `cleanup.steps[]` 只读回读）`expect` 仅允许单个断言对象，键属于 `status`/`path`/`request`/`json_path`/`equals`/`exists`/`contains`/`ui`/`same_as`；`json` 数组、`assertions` 数组、未知键、非对象一律 `case_static_invalid`（**不得静默忽略**）；写能力步骤声明 `expect` 拒绝（`case_static_invalid`）；只读能力步骤既无 `expect` 且能力未声明 `readback` → `case_empty_assertion`（既有）。
   - 模板引用：仅允许已声明句柄（含 `expect_rejection` 条件句柄）与 `${run.id}`/`${run.short}`/`${env.id}`/`${env.base_url}`/`${project.id}`/`${project.name}`；句柄字段模板必须符合 `${<handle>.result.<JSON 字段路径>}`（`${<handle>.<字段>}` 简写、无字段路径、未声明句柄、未知作用域一律 `case_static_invalid`）；`input`/`expect`/`idempotency_key` 禁 `${secret:...}`。能力文件模板（`request`/`before`/`readback`/`cleanup`/`restore`，如 `${result.article.slug}`、`${input.tag}`）顶层作用域为 `result`/`input`/`before`，不属于用例步骤句柄模板，不受本项校验。
   - 失败语义：错误条目含 `path`/`code`/`message`；新增校验统一 `case_static_invalid`（能力未登记维持 `case_capability_unknown`、只读用例误用写动作维持 `case_write_not_allowed`、无断言维持 `case_empty_assertion`）；**不新增 ErrorCode/reason_code**。G4 失败按既有设计重试语义重试（`design` 阶段带 `metadata.validation_errors` 重试；引擎 G4 失败回 `DESIGNING` 再试一次）；重试耗尽收口 `BLOCKED/case_static_invalid`（Brain 调用自身重试耗尽沿用既有 `brain_invalid_after_retries`）。`compileWriteCase` 预检执行同等校验，失败即 `case_static_invalid`（缺能力定义时 `capability_missing:<capability>`）且不打开写驱动、不发出任何写请求；运行期模板解析错误仅作兜底，不得成为首次拦截点。校验收紧仅限能力步骤/写用例，不改其他 v1 用例 `additionalProperties` 默认语义。
   - **动作字段归属（rev 7）**：`capability`/`input`/`handle`/`expect_rejection`/`idempotency_key` 仅允许写用例能力步骤 `seed_data`/`cleanup_data`；其他任何动作（含 `http_get`/`http_request`/`goto`/`login`/`click*`/`fill`/`expect_*`/`assert_*`/`screenshot`/`download`/`expect_file`/`expect_document`）携带任一 → G4 `case_static_invalid`。`expect` 为共享字段（只读断言动作与只读能力步骤均可声明）。只读用例出现 `seed_data`/`cleanup_data` 仍 `case_write_not_allowed`；`cleanup_data` 不得 `idempotency_key`（既有）。`parseCapabilityStepFields` 对非能力动作当前直接 return，G4 需独立拒绝。
   - **动作必填字段前置校验（rev 7）**：G4 复用/对齐 `parseCaseDefinition` 的步骤级必填与类型校验（`src/core/caseRunner.ts:1177-1345`，`http_get` 需 `path` 或 `url` 在 `:1297-1299`；覆盖范围见 `api-contract.md` §5.4.3 rev 7 表），在 G4 拦截缺失必填字段的生成/手写用例；失败统一 `case_static_invalid`，按既有设计重试语义重试一次（`design` 阶段带 `metadata.validation_errors`；引擎 G4 失败回 `DESIGNING` 再试一次），重试耗尽 `BLOCKED/case_static_invalid`；不得拖到 auto-confirm `loadCaseFile` 才以 `CONFIG/validation_failed` 阻塞。可在 `staticValidate` 与 `parseCaseDefinition` 抽取共享步骤必填校验函数（同规则集，避免两份口径漂移）。
   - **证据类型兼容与单源映射（rev 7）**：G4 增加 `evidence_plan.items[]` 的 `type` × 绑定步骤 `action` 兼容性校验，与 `judge/evidenceGate` 共用同一份「动作→允许证据类型」常量表/函数（禁止各写一套；`api-contract.md` §5.4.2 规则 7 表）：写用例能力步骤（`seed_data`/`cleanup_data`；运行期 `seed`/`query`/`cleanup`，含 `expect_rejection`）允许 `data`/`api`/`screenshot`/`manual`，`dom`/`file` → G4 `case_static_invalid`；只读动作保持 v1 口径（`http_get`/`http_request`/`expect_response`/`wait_for_response` → `api`；`assert_*` → `data`；DOM/会话/交互动作 → `dom`；`expect_file`/`expect_document`/`download` → `file`；`screenshot`/`manual` 按既有），不兼容（如 `data` 绑定 `http_get`、`dom` 绑定 `assert_*`）→ G4 `case_static_invalid`，设计重试改写为 `api` 或拆出 `assert_*` 步骤。`legacyAdapter.inferEvidenceTypes` 复用同一映射（移除 `assert_*` 的 `DOM_ACTIONS` 推导，统一 `assert_* → data`；所有 `source.kind` 一致，不设来源作用域例外）——按 **D-099 选项 A**（§15.13 Q63）：授权更新 `legacyAdapter.test.ts:314` 期望 `dom`→`data`（保留 `:318` G4 通过断言作为替代保护，补断言 `data` 绑定 `assert_*` 通过、`dom` 绑定 `assert_*` 报 `case_static_invalid`；PR 描述按工作区 §一.6 登记）；`assert_json` 纳入映射并同步补入 `DATA_STEP_ACTIONS`；`legacy_import` 归一输出变化与重新导入说明见 §15.13；`manual` 沿用既有规则豁免动作互斥；G4 重试耗尽 `BLOCKED/case_static_invalid`；不新增 ErrorCode/reason_code；无 Schema 字段变更。
   - **写用例能力步骤证据存在判定（rev 7）**：`evidenceGate` 对绑定步骤 `RunResult.action` 为 `seed`/`query`/`cleanup`（含 `expect_rejection`）执行 `api-contract.md` §5.4.2 规则 7：`api` ⇔ 步骤已执行且 `readback` 取到请求状态（`seed`/`query` 为 `readback.request.status`；`expect_rejection` 为 `readback.request.status` 或 `readback.expect_rejection.status`；`cleanup` 为 `readback.status` 非 `null`）；`data` ⇔ 绑定步骤已执行（`status ∈ {passed, failed}`，非 `blocked`；`readback.skipped=true` 视为跳过 → 缺失）且 `readback`/`assertions` 非空非占位（rev 9：不再要求 `status=passed`）；`api` 判定不变；未执行/跳过/缺状态/回读与断言为空 → 缺失（不得放宽）；`screenshot`/`manual` 按既有；`dom`/`file` 绑定能力步骤在 G4 拦截（运行期防御性判缺失）。修正 `API_STEP_ACTIONS`/`DATA_STEP_ACTIONS` 仅识别只读动作或用例动作名的问题，使运行期 `seed`/`query`/`cleanup` 命中规则；`evidence_gate@1` 计数/公式/阈值不变。
   - **写用例证据放置与清理回读校验（rev 8）**：G4 与 `compileWriteCase` 预检同口径新增：① `evidence_plan.items[]` 不得以 `step_id` 引用位于任一 `expect_rejection` 步骤之后的主步骤（`required=true/false` 均禁止）；允许绑定 `expect_rejection` 步骤自身、`cleanup.steps[]` 步骤（含只读 `seed_data` 回读）或位于所有 `expect_rejection` 步骤之前的主步骤；② `cleanup.steps[]` 必须至少包含 1 个只读能力回读步骤（`action: seed_data` 且能力 `effect=read`）。违反 → `case_static_invalid`（设计重试一次后 `BLOCKED/case_static_invalid`；`compileWriteCase` 预检同口径、不打开写驱动、不发写请求）；不新增 ErrorCode/reason_code；不改 `evidence_gate@1` 公式、§5.4.2 规则 1/7、`write_success_rate` 与 `post_cleanup_*` 口径。rev 9 修订写用例能力步骤 `data` 存在判定（见上）与 `expect_rejection` 失败报告口径（§15.4/§15.11）；G4 静态校验无新增规则。
   - 计划侧：`planBuilder`/`planValidator` 的 `capability_guidance` 要求 `write_sandbox` 测试点 `capability_requirements` 列全该测试点写用例使用的项目能力（非阻塞 gap 提示）；即使计划未列全，写审批 `--all` 仍取「测试点 `capability_requirements` ∪ 写用例 `requires ∪ capability_claims`」并集（§6.4/§15.7），不产生审批覆盖缺口。既有校验（Q14/Q18/Q40–Q43）不变。
5. **执行前对账（`taskExecutor` 写分支）**：能力缺失/不可用 → 预检阻塞 `capability_missing:<capability>`；`mode=readonly` → `out_of_phase_write`；无有效写计划/审批 → `write_approval_required`；随后 `applyRunner.preflight()` 校验写策略可执行性（`capabilityExecutability`）、句柄、不可逆授权与 `max_writes_per_run`；每步 `authorizeWrite` 复核 `allowed_ops`/`allowed_scopes`/环境/时间窗/`max_writes_per_run`。任一失败 → `blocked`（`no_write_auth`/`write_scope`/`irreversible_not_allowed`/`capability_missing` 等现有 reason_code），判定映射为 `write_not_authorized`/`blocked_irreversible`/`capability_missing`/`blocked_tool`。

### 15.6 `writePlanFor` 生产注入与生命周期

**内部钩子签名（`src/execute/taskExecutor.ts`）**

```ts
export interface WritePlanForContext {
  definition: TaskCaseDefinition;
  caseIndex: number;
  runId: string;
  runDir: string;
  evidenceDir: string;
  audit: AuditLog;
  project: LoadedProject;
  /** 生效写审批（引擎在 G5 校验通过后注入；仅用于编译期 capability_hashes/approval_ref 交叉核对） */
  approval?: WriteApproval;
  /** 生效项目环境（由引擎/bundle 解析） */
  environment?: EnvironmentSpec;
}
export interface WritePlanExecution {
  plan: WritePlan;
  planFile: string;
  capabilities: CapabilityLoadResult;
  driver: WriteDriver;
  environment: EnvironmentSpec;
  planSha256?: string;
  /** 钩子释放资源（revoke + 关闭会话）；taskExecutor 在用例 finally 中调用。 */
  dispose?: () => void | Promise<void>;
}
writePlanFor?: (
  definition: TaskCaseDefinition,
  caseIndex: number,
  context?: WritePlanForContext,
) => WritePlanExecution | undefined | WritePlanCompileFailure;
```

> 兼容：现有测试仅传前两参返回 `WritePlanExecution`（无 `dispose`）继续有效；生产注入实现第三参与 `dispose`。`WritePlanCompileFailure = { ok: false; reasonCode: 'case_static_invalid' | 'capability_missing' | 'out_of_phase_write' | 'write_approval_required'; message: string; details?: Record<string, unknown> }`，`taskExecutor` 转为预检阻塞 `RunResult`（不抛异常）。

**生产注入点（共享组装，避免 task/eval 分叉）**

```text
src/commands/writeExecutionDeps.ts（新增）
  buildWriteExecutionDeps(context, project, taskId?, env?) →
    { deps: { ...base, cleanupPendingWrite, writePlanFor }, dispose }
  - cleanupPendingWrite：现有 createWriteCleanupHandler（不变）
  - writePlanFor：createWritePlanExecutionFactory({ project, taskId, env })（writePlanRuntime.ts）
taskCmds：taskOrchestratorDeps 使用共享组装（start/resume/cancel 均注入 writePlanFor）
evalCmds/eval runner：runEvalSuite 使用共享组装（deps.orchestrator 注入），支持写夹具
```

**生命周期时序（单个写用例）**

| 步骤 | 执行者 | 动作 | 失败/异常 |
|---|---|---|---|
| 0 | `engine.runExecuteStage` | 含写用例的任务在进入执行阶段、首个用例开始前写 `checkpoint.last_safe_state=EXECUTING`（§15.8） | 写 checkpoint 失败 → `FAILED/unrecoverable_io` |
| 1 | `engine.executeTask` 前 | G5 已校验写审批（覆盖能力、写策略哈希；含 `capability_hashes` 的 contract-v2 审批另校验 environment 与能力哈希，旧审批 legacy 跳过）、`budget.assertWrite` | 缺失 → `AWAITING_CONFIRMATION`/`write_approval_required`；预算 → 跳过并阻塞 `write_budget_exceeded` |
| 2 | `writePlanFor(def, idx, ctx)` | `compileWriteCase` → 落盘 `tasks/<task>/write-plans/<case>.yaml` 与 `manifest.json` → `openSession({runId, audit, evidenceDir, env})` → 准备会话（`goto base_url`、导航白名单校验、按项目 `auth` 登录）→ `PlaywrightWriteDriver` | 编译失败 → 预检阻塞；会话失败 → 预检阻塞 `browser_unavailable`/`blocked_environment`（不写） |
| 3 | `taskExecutor` | `acquireWriteLock(project, runId)`（项目级写锁） | 并发写锁占用 → 该用例预检阻塞 `task_locked`/`write_scope` 语义（现有 `blockedError`），任务 `blocked` |
| 4 | `runApplyPlan` | 先执行 `WritePlan.steps[]`（主步骤）：`query`/`seed`（含 `expect_rejection`）；每步 `authorizeWrite` → 令牌 → 请求 → 回读/后置条件 → `audit.record`；`onProgress` 在每个步骤边界把 `CleanupLedger` 进度快照落 `cleanup-ledger.json`；`shouldCancel()` 在每个主步骤开始前检查取消请求；主步骤因失败/取消结束后，**无条件执行 `WritePlan.cleanup_steps[]` 清理阶段**（`cleanup_data` → 对已登记句柄清理/恢复+回读，未登记句柄 skip passed；只读 `seed_data` → 查询回读并记录 `post_cleanup_readback`，若模板引用未登记句柄 skip passed 且不计 `post_cleanup_total`）；**清理阶段任一 `cleanup`/`query` 非 passed 后继续执行剩余步骤（不 break）**，不被取消中断；最后 `finally` 执行 `teardownAll()`（逆序清理未覆盖句柄，含清理回读）并 `driver.revoke()` | 主步骤断言/回读失败 → 步骤 `failed`，停止后续主步骤，进入清理阶段；清理阶段 `cleanup` 失败 → 步骤 `blocked`/残留，继续其余清理步骤，最终 `RunResult.status=blocked`；清理回读 `query` 失败 → 步骤 `failed`（若覆盖预期项则产品断言失败），继续剩余清理步骤，最终 `status=failed`（无残留阻塞时） |
| 5 | `taskExecutor` | `ledger.recordRunResult(caseId, run)`；若本次用例账本存在 `residue` 且 run 非 blocked → 置 `run.status='blocked'` 加 `blocked_irreversible`；`budget.recordWrite(run.write?.writes ?? 0)`（仅实际成功 2xx 写；`expect_rejection` 预期 4xx 不写 `write.actions` 不计账本；意外 2xx 走正常写回读/登记/账本）；写预算超限 → 阻塞并停止后续用例 | 残留 → 任务 `blocked`（`blocked_irreversible`） |
| 6 | `taskExecutor.finally` | 释放写锁；`await planExecution.dispose?.()`（异常吞掉不覆盖结果，资源由进程兜底）；`if (options.ledgerFile) ledger.save()` | — |
| 7 | `engine` | `onCaseExecuted` 写 checkpoint（仅完整完成的用例；被取消中断的 partial 运行不写入）；`settlePendingWrites` 兜底清理待清理条目；`write-closure.json` 在 execute 结束/取消/恢复/最终交付前刷新（含未完成运行 `completed=false` 与 `readback` 聚合） | 残留 → 任务 `blocked` |

**写驱动隔离与凭据**：每个写用例打开独立浏览器会话（与只读用例的任务级 storage 基线恢复 `storageIsolation.ts` 一致：写会话不污染只读用例的 `knowledge/state`；写会话关闭时清理自身状态）。能力文件模板中的 `${secret:env:...}`/`${secret:file:...}` 只在 `applyRunner`/`writeCleanup` 渲染请求时解析，不进入用例定义、编译产物 `WritePlan` 输入、`cleanup_context`、事件/证据（沿用 S4 Q29/Q30 修复）；写用例输入、`expect`、`idempotency_key` 含 `${secret:...}` → 编译失败（同时关闭 Q37 的剩余入口）。`audit.jsonl` 记录每个写步骤、回读、清理/恢复与取消清理；`RunResult` 仍为既有结构（`apply` + `write` 字段），不新增顶层必填字段。

### 15.7 写审批、哈希、环境与策略衔接

| 项 | 口径 |
|---|---|
| 用例确认哈希 | `parseCaseDefinition` 保留全部能力步骤字段与 `cleanup.steps`（`stepRecord` 展开 + 校验），`caseDefinitionHash` 覆盖之；任何写步骤/输入/句柄/期望变化 → `case_hash` 变化 → `task confirm --scope cases` 重新确认。旧 `aitest/case@1` 用例缺省字段不写入，`caseDefinitionHash` 与 v0.6.0/v1 完全一致 |
| 写审批覆盖 | `task confirm --scope write`：`--case` 取所选写用例 `requires ∪ capability_claims`；`--all` 取 **`write_sandbox` 测试点 `capability_requirements` ∪ 写用例 `requires ∪ capability_claims`** 的并集（保证计划未列全时审批仍覆盖用例实际能力，Q10）；写用例每个写能力步骤（effect=write/destructive）的能力必须写入 `capability_claims` → 自动被审批覆盖（只读能力步骤 claim 可选）；G5 `ensureConfirmations` 校验所有写用例能力 ⊆ `approval.capability_ids`，缺项 → `pending: write` |
| 新增可选 `capability_hashes` | 写审批记录新增可选字段 `capability_hashes: [{ capability_id, sha256 }]`（能力 YAML 原始字节 sha256，按 id 排序，覆盖 `capability_ids` 中所有项目能力；内置能力不列入）。新 `task confirm --scope write` 必须写入；`verifyWriteApproval` 若记录含该字段则重算比对，不一致 → `CONFIG/confirmation_hash_mismatch`；旧审批记录无该字段按 legacy 兼容（可用，但不感知能力文件变化） |
| `environment` 解析与旧审批兼容 | `--scope write` 的 `environment` 取**项目执行环境 id**：优先用 `InputBundle.target.environments[0]` 的 `id` 或 `base_url` 在 `<project>/project.yaml` 的 `environments[]` 中唯一匹配项；无匹配且项目仅 1 个环境 → 取该环境；仍无法唯一确定 → `CONFIG/validation_failed`。执行前 `verifyWriteApproval` **仅对含 `capability_hashes` 的 contract-v2 审批**校验 `approval.environment === 生效环境.id`（不一致 → `BLOCKED/write_scope`）；不含 `capability_hashes` 的 `contract-v1` 旧审批按 legacy **跳过**环境相等与能力哈希校验，不阻断旧任务 resume；编译的 `WritePlan.environment` 取同一生效环境 id |
| 写策略 | 不改 `write_policy` 字段；`applyRunner`/`writeCleanup` 继续按 `authorizeWrite` 四点授权（status=approved、approval_ref、allowed_ops/forbidden_ops、环境/作用域/时间窗、max_writes_per_run、不可逆逐项授权）。`max_writes_per_run` 计入计划中写步骤（含 `expect_rejection` 步骤）；任务预算 `budgets.writes` 继续按实际成功写请求计数（`run.write.writes`）；`expect_rejection` 预期 4xx 仅写审计 `write.expected_rejection`、不进 `write.actions`、不产生账本条目；意外 2xx 走正常写流程记 `write.actions`/账本并计入 `writes` |
| G5 与 resume 复核 | 进入执行前既有 G5 校验 plan/cases/write 审批；`runExecuteStage`（含 `BLOCKED` 恢复进入 `EXECUTING`）在真正执行前复核：剩余写用例的写审批存在、能力覆盖、`capability_hashes`/`environment` 与当前一致、写策略哈希一致；不一致 → `BLOCKED`（`write_not_authorized`/`confirmation_hash_mismatch`），不执行任何写 |

### 15.8 写阶段 cancel→清理→回读→resume（D-057）

**状态与迁移（不新增 TaskState；`CANCELLED` 仍终态）**

```text
READY_TO_EXECUTE
   │  含写用例的任务进入 execute stage（首个用例开始前）→ 写 checkpoint.last_safe_state=EXECUTING
   ▼
EXECUTING（写用例执行中，任务锁由执行器持有）
   │  aitest task cancel <id> [--resumable] [--reason ...]
   │   ├─ 无活动执行器：立即执行清理（见四组合表）
   │   └─ 活动执行器持锁：写 cancel.request.json（mode=cancel|resumable），不改 task.json；响应 CANCEL_REQUESTED（exit 3）
   ▼
执行器在步骤边界收到取消请求（applyRunner 主步骤开始前 / taskExecutor 用例间）
   ├─ 主步骤停止；**无条件执行 WritePlan.cleanup_steps[] 清理阶段**（cleanup_data 未登记句柄 skip；read query 回读并记 post_cleanup_readback）；再 teardownAll()；ledger 落盘
   ├─ settlePendingWrites(cleanupPendingWrite) 兜底清理待清理条目
   ├─ 被中断的用例写 partial RunResult（status=blocked，blocker blocked:tool）到 runs/<run_id>/result.json；
   │   不写入 checkpoint.executed_cases、不判定；已完成用例保留；write-closure.cases[] 记 completed=false
   ├─ mode=resumable 且 residue==0 → state=BLOCKED（blocker blocked:tool；status_reason=写阶段取消（可恢复）…；cancellation.outcome=resumable_stop）
   ├─ mode=cancel 且 residue==0   → state=CANCELLED（终态，不可 resume；cancellation.outcome=cancelled）
   ├─ residue>0（默认或 resumable）→ state=BLOCKED（blocker blocked:irreversible/reason_code=blocked_irreversible；cancellation.outcome=residue；可 task resume 重试清理）
   └─ 消费后删除 cancel.request.json，写 task.json.cancellation + task.json.cleanup + write-closure.json
   ▼
aitest task resume <id>
   ├─ BLOCKED 且 last_safe_state=EXECUTING：清 blockers → EXECUTING → 复核写审批（legacy 规则见 §15.7）→
   │   settlePendingWrites → 仅执行 checkpoint 未完成用例（被中断用例重跑，新 run_id）→ JUDGING → DELIVERING → COMPLETED；
   │   write-closure 追加 completed=true 项并写 resume{resumed_at,final_state,completed_before,remaining_cases}
   └─ CANCELLED / FAILED：仍拒绝（既有 USAGE/invalid_argument）
```

**ckpt / 进入写执行阶段的判定（G1 返工 Q4/Q14）**

- 含至少 1 个写用例（`write:true`/`phase:2`/`read_only:false`）的任务：`runExecuteStage` 在 execute stage 开始、首个用例开始前写入 `checkpoint.last_safe_state=EXECUTING`（不等首个用例完成），保证首个写用例执行中取消后仍满足 `last_safe_state=EXECUTING`。
- `task cancel --resumable` 前置：任务**非终态**（`COMPLETED`/`FAILED`/`CANCELLED` 对 `--resumable` 一律 `USAGE/invalid_argument`；`CANCELLED` 重复默认取消保持幂等返回当前残留，`COMPLETED`/`FAILED` 取消沿用 v1 `USAGE`）、含至少 1 个写用例 **且** execute stage 已开始（`stages.execute.status ∈ {running, done, blocked}` 或 `task.json.state=EXECUTING`）；仅只读用例（无写用例）或未进入执行阶段 → `USAGE/invalid_argument`。终态任务不得被改写为 `BLOCKED`。

**`aitest task cancel` 四组合语义（与 api-contract §6.5 一致）**

| 活动执行器 | `--resumable` | 行为 | 响应 `state` | 退出码 | `task.json.state` 收口 |
|---|---|---|---|---|---|
| 无 | 否（默认） | 执行 `cleanupPendingWrite` + 保存账本 + 审计 + `task.json.cleanup`；`residue==0` → `CANCELLED`（终态）；**`residue>0` → `BLOCKED` + `blocked_irreversible`（`reason_code=blocked_irreversible`），保留可 `task resume` 重试清理（符合 api §3.3「清理失败必须列出残留并将任务置为 BLOCKED」）** | `CANCELLED` 或 `BLOCKED` | 0 / 3 | `CANCELLED`（无残留）/ `BLOCKED`（有残留） |
| 无 | 是 | 同上清理；`residue==0` → `BLOCKED`（blocker `blocked:tool`，`status_reason` 含清理摘要）；`residue>0` → `BLOCKED` + `blocked_irreversible` | `BLOCKED` | 3 | `BLOCKED` |
| 有 | 否（默认） | 写 `cancel.request.json`（mode=`cancel`）+ 审计；不取锁、不改 `task.json`；执行器清理收口后：`residue==0` → `CANCELLED`；`residue>0` → `BLOCKED` + `blocked_irreversible` | `CANCEL_REQUESTED` | 3 | `CANCELLED`（无残留）/ `BLOCKED`（有残留） |
| 有 | 是 | 写 `cancel.request.json`（mode=`resumable`）+ 审计；执行器清理收口后 `residue==0` → `BLOCKED`（`blocked:tool`），`residue>0` → `BLOCKED`+`blocked_irreversible` | `CANCEL_REQUESTED` | 3 | `BLOCKED` |

- 活动执行器判定：`task.lock` 存在且未过期且 `task.json.state` 非终态；`CANCEL_REQUESTED` 仅为响应状态（§2.3 退出码表已列），不写入 `TaskState`。
- 取消记录：**所有取消路径（无/有活动执行器、默认/`--resumable`）均写 `task.json.cancellation`** `{ requested_at, mode: "cancel"|"resumable", reason?, resolved_at, outcome: "cancelled"|"resumable_stop"|"residue" }`；活动执行器在消费 `cancel.request.json` 后删除文件并记录（`requested_at` 取请求文件时刻、`resolved_at` 取收口时刻），无活动执行器时 `requested_at=resolved_at=调用时刻`；`outcome="residue"` 对应 `BLOCKED` 残留收口（默认取消 `residue>0` 同样）；无取消不出现该字段。

**cleanup 独立阶段（G1 返工 Q1）**

- `WritePlan.cleanup_steps[]` 独立于 `WritePlan.steps[]`；主步骤因断言失败、阻塞或取消 break 后，清理阶段仍按 `cleanup.steps[]` 声明顺序完整执行（单个 `cleanup` 失败继续后续步骤），不被取消中断；全部执行完后再 `teardownAll()` 清理剩余已打开句柄（含 `expect_rejection` 意外 2xx 登记的句柄）并 `revoke()`；预检失败（未发出任何写/查询）不执行清理阶段。
- `cleanup_data`（`cleanup`）：句柄已登记 → 执行能力 `cleanup`/`restore` + 能力回读；成功移除句柄并记账本 `cleaned`/`restored` + `cleanup.readback`；失败 → 步骤 `blocked`、写 `cleanup.records`、账本残留；句柄**已声明但未登记**（`expect_rejection` 预期 4xx 或主步骤未执行）→ 步骤 `passed`（`skipped:true`），不产生账本条目。
- 只读回读（`query`）：始终执行并写入 `write-closure.cases[].post_cleanup_readback`；若 `input` 模板引用已声明但未登记句柄 → skip passed（`readback:{skipped:true, reason:"handle_not_registered"}`），**不计入 `post_cleanup_readback`/`post_cleanup_total`**；断言失败 → 步骤 `failed`（`covers` 预期项则产品断言失败 → `fail`，如 B4「删除后仍展示」），**继续执行剩余清理步骤**；**不产生账本残留**（残留仅由 `cleanup` 失败/`teardownAll` 产生）；D-057/A1 要求 `post_cleanup_total>=1` 且全部 passed。
- 清理阶段任一 `cleanup` 或 `query` 步骤非 `passed`（`blocked`/`failed`）后**继续执行剩余全部清理步骤**，不 break；`cleanup_data` 同一句柄重复声明为编译/预检错误。
- 最终 `RunResult.status`：清理机制失败/残留 → `blocked`（`blocked_irreversible`，优先）；否则主步骤或清理回读有 `failed` → `failed`；否则 `passed`。

**D-057 证据格式与验收（真实写阶段 cancel→清理→回读无残留→resume）**

| 证据 | 路径/字段 | 要求 |
|---|---|---|
| 取消请求 | `cancel.request.json`（处理前）+ audit `task.cancel`/`cancel.request` + `task.json.cancellation` | `mode: "resumable"`；`requested_at < resolved_at`；`outcome="resumable_stop"`（残留>0 时 `outcome="residue"` 且 `state=BLOCKED`） |
| 清理账本终态 | `cleanup-ledger.json`：`totals`、每条 `cleanup.{attempted,ok,kind,method,url,status,readback}`、`residue[]` | `totals.residue == 0`；写条目 `status ∈ {cleaned, restored}` 或 `cleanup_required=false`；`cleanup.ok=true`；`cleanup.readback.passed=true`（若能力声明） |
| 目标站回读 | `write-closure.cases[].post_cleanup_readback[]`（`step_id`、`capability`、`result`、`readback`、`assertions`） | `result=passed`（如 `expect.status:404` / `exists:false` / `count=0`）；**每条写用例运行至少 1 项回读**（`post_cleanup_total >= 1`，空数组不通过） |
| 账本聚合 | `write-closure.cleanup { attempted, ok, residue, pending }` 精确公式：`attempted`=`entries` 中 `cleanup.attempted=true` 条目数；`ok`=`attempted=true && cleanup.ok=true` 条目数；`residue`=`residue=true` 条目数；`pending`=`cleanup_required!==false && status="applied" && cleanup.attempted=false && residue=false` 条目数；`write-closure.readback { entries_total, entries_passed, post_cleanup_total, post_cleanup_passed }`；`task.json.cleanup` 与 `task cancel` 响应 `cleanup_summary` 同形：`{ attempted, ok, residue, pending, residue_items[], readback{...}, ledger_ref, at }` | `residue==0`、`pending==0`、`attempted==ok`（无需清理条目不计入 attempted/ok） |
| 回读聚合 | `write-closure.readback { entries_total, entries_passed, post_cleanup_total, post_cleanup_passed }` | `entries_passed==entries_total`；`post_cleanup_total>=1 && post_cleanup_passed==post_cleanup_total` |
| 恢复证据 | `write-closure.resume { resumed_at, final_state:"COMPLETED", completed_before, remaining_cases[] }`、`checkpoint.json.executed_cases`、`verdicts/*.json`；`cases[]` 同时含中断 `completed=false`（`status="blocked"`, blocker `blocked:tool`）与重跑 `completed=true` 项 | resume 后 `state=COMPLETED`；已完成用例不重跑；剩余用例全部 verdict 且证据门禁通过；最终 `residue=0` |
| 失败路径 | residue>0（默认或 `--resumable`、无/有活动执行器）→ `BLOCKED` + `blocked_irreversible`，`cancellation.outcome="residue"`；`write-closure.cleanup.residue>0` + `residue[]` reasons | 残留必须阻塞（api §3.3），不得判 pass；`task resume` 重试 `cleanupPendingWrite` 直到 residue=0 才继续；默认取消残留不再置 `CANCELLED`（v1→v2 行为变更已登记 §15.12） |
| 非 resumable | 默认 cancel：`residue==0` → `state=CANCELLED`（终态）；`residue>0` → `BLOCKED`+`blocked_irreversible`（可 resume 重试清理）；`task.json.cleanup` 与 `write-closure` 仍记录清理/回读结果 | 默认无残留不提供 resume（终态）；有残留走 `BLOCKED` 重试清理；审计完整；活动执行器路径先响应 `CANCEL_REQUESTED` |

### 15.9 A1 写闭环五件套口径

A1 写闭环必须走**任务流水线**（不是独立 `apply run`）：`execution_mode: full`（或 `readonly_then_write`），计划含 `write_sandbox` 阶段与 `needs_write=true` 测试点（创建→列表/详情回读→编辑→回读→删除/清理→回读），`aitest task start` → `task confirm --scope plan` / `--scope cases` / `--scope write` → `task resume` → `COMPLETED`。

| 五件套 | 写闭环要求 |
|---|---|
| `01-test-plan` | 含 `write_sandbox` phase、写测试点 `needs_write:true`、`capability_requirements` 引用项目写能力、`capability_plan` 记录能力 `available:true` |
| `02-cases` | 含写用例（`write:true`/`phase:2`、能力步骤、`cleanup.always_run:true`），确认副本与 `case_hash` 一致 |
| `03-run-results` | 每个写用例 `result.json`（`kind:apply`，`write.actions`、`write.cleanup.records[].readback`、`steps[].assertions`）与 `verdicts/<case>.json`（`pass` 需证据门禁通过） |
| `04-evidence-pack` | 含写用例结果、`cleanup-ledger.json`、`write-closure.json`、写回读/失败截图与审计；脱敏扫描 0 命中；`write-closure.cleanup.residue == 0` |
| `05-delivery-report` | 报告含写闭环摘要：逐写用例 `attempted/ok/residue`、写动作/回读、清理/恢复回读、`write_success_rate=1`、`residue_count=0` |

验收判据（agent 可自取）：任务 `state=COMPLETED`；写用例判定 `pass` 且 `evidence_gate.passed=true`；`write-closure.cleanup.residue=0`、`pending=0`、`attempted==ok`；`write-closure.readback.entries_passed==entries_total` 且 `post_cleanup_total>=1`、`post_cleanup_passed==post_cleanup_total`；每个写用例清理阶段至少 1 条回读步骤；`--fail-on fail|blocked|unverified` 退出码 0（clean）。A1 只读功能点（F1+F6）继续保留；S5 独立验证重新取证（D-063）。

> **清理回读强制（rev 8；rev 9 对齐）**：写用例 `cleanup.steps[]` 必须至少包含 1 个只读能力回读步骤（`action: seed_data` 且能力 `effect=read`），由 G4/`compileWriteCase` 前置校验 `case_static_invalid`（设计重试一次后 `BLOCKED/case_static_invalid`），与 A1 判据「每个写用例清理阶段至少 1 条回读步骤」及 §15.10 零账本写闭环成功要求「`post_cleanup_total >= 1` 且回读步骤已执行/有有效观测」对齐；**D-057/A1 clean 证据验收判据仍要求 `post_cleanup_total >= 1` 且 `post_cleanup_passed === post_cleanup_total`（回读全 passed）**，与零账本 `write_success_rate` 成功口径（§15.10，回读 passed/failed 不单独决定）并列区分；不改变有账本条目 `write_success_rate` 口径、`write-closure.readback` 四字段公式、`post_cleanup_*` 口径与清理阶段继续语义，不新增错误码。

### 15.10 B1/B2/B4/B5 埋雷评估方案

**共用前提（评估套件 `work/eval-suites/rw-a2-write/`，项目目录 `work/projects/realworld/`）**

- 项目 `write_policy`：`status: approved`、`allowed_ops` 列明能力 operation、`allowed_environments` 含执行环境、`allowed_scopes` 含 `data`、`approval_ref` 与夹具 `write_approval.approval_ref` 一致、`rollback: auto`、`max_writes_per_run` ≥ 20、`allow_irreversible: false`。
- 项目能力文件（`capabilities/`）：`rw.articles.create`（write/cleanup；输入 `title`/`description`/`body`/`tags[]`；`readback` 用 `{ path: "/api/articles/${result.article.slug}", json_path: "article.slug", exists: true }` 仅确认创建，避免产品截断标题时回读误伤；`cleanup` DELETE 并声明 `cleanup.readback` = get→404；凭据头 `${secret:env:AITEST_RW_TOKEN}`）、`rw.articles.get`（read；`readback` 标题/`expect.status:404`）、`rw.articles.update`（write/restore；`before` 取原值；`restore` 写回 `before` 并回读；B2 的 `rw.articles.update_as_other` 同定义但凭据头 `${secret:env:AITEST_RW_TOKEN_B}`）、`rw.articles.list`（read；`request.query: { tag: "${input.tag}", limit: 100 }`，**仅使用 RealWorld/Conduit `GET /api/articles` 支持的 `tag`/`author`/`favorited`/`limit`/`offset` 查询参数**；`expect`/`readback` 断言 `json_path: articlesCount`）。B1/B5 的预期拒绝路径不登记句柄，清理回读统一用**无句柄的 `rw.articles.list` 按唯一 tag 过滤**（create 输入必须携带 `tags: ["e2e-${run.short}"]`；`rw.articles.list` 输入 `{ tag: "e2e-${run.short}" }`，断言 `articlesCount: 0`）；**不使用 title/body 过滤**（RealWorld 列表接口不支持）。
- **模板作用域口径（rev 6）**：能力文件模板（`request`/`before`/`readback`/`cleanup`/`restore`，如 `${result.article.slug}`、`${input.tag}`）顶层作用域为 `result`/`input`/`before`，保持原写法；用例能力步骤 `input`/`idempotency_key`/`expect` 中引用句柄**只能**写 `${<handle>.result.<JSON 字段路径>}`（如 `${article.result.article.slug}`、`${article.result.article.id}`），不支持 `${<handle>.<字段>}` 简写。
- 夹具字段：`execution_mode: full`；`execution: { write_policy: {...}, capabilities_available: [项目能力 ID...] }`；**新增可选 `write_approval: { approved_by: "eval-suite:<suite_id>", approval_ref: "<ref>" }`**（见 §6.10）；`eval run` 在 `task start` 返回 `AWAITING_CONFIRMATION` 且 `pending_approvals` 含 `write` 时调用 `task confirm --scope write --all --by <approved_by> --approval-ref`（`--all` 取测试点 `capability_requirements` ∪ 写用例 `requires/capability_claims` 并集，§15.7）；确认写审批后仍停在 `AWAITING_CONFIRMATION` 时，**仅当夹具 `autonomy_level === "L3"`、`pending_approvals` 不含 `plan`/`design`、且剩余待确认项均为写用例（非迁移草稿）时**，以同一 `approved_by` 仅对剩余写用例执行 `task confirm --scope cases --case <写用例 id...>`（**不得 `--all`**）后再 `task resume`；不满足条件时不自动确认用例，保持 `AWAITING_CONFIRMATION` → 该行 `blocked`（不得假通过）。无 `write_approval` 的写夹具保持 `AWAITING_CONFIRMATION` → 该行 `blocked`（不得假通过）。每次 repeat 前由评估流程调用 RealWorld `reset_ref` 重置数据。
- 判定映射：clean 预期 `pass`；seeded 预期 `fail`（`attribution_category=product_defect`；`blocked` 且归因 `product_defect` 计 matched）；`false_pass_count == 0`；`residue_count == 0`；存在写闭环时 `write_success_rate == 1`；`evidence_completeness ≥ 0.95`。
- **证据放置与完整率口径（rev 8，R3-1）**：写用例 `evidence_plan.items[]` 不得绑定位于任一 `expect_rejection` 步骤之后的主步骤（`required=true/false` 均禁止）；失败路径验证与无残留回读绑定 `expect_rejection` 步骤自身或恒执行的 `cleanup.steps[]`。seeded 与 clean 均须满足 `evidence_completeness >= 0.95`，不放宽 `evidence_gate@1` 公式与 §5.4.2 规则 1/7，不设 expected-failure 例外；违反生成约束的用例在 G4/`compileWriteCase` 报 `case_static_invalid`。B4 clean 的零账本闭环要求 `cleanup.steps[]` 至少 1 条只读能力回读（rev 8），消除 `post_cleanup_readback=[]` 导致的 `write_success_rate` 随机失守。**rev 9 证据存在口径**：写用例能力步骤 `data` 存在改为「绑定步骤已执行（`status ∈ {passed, failed}`，非 `blocked`；`readback.skipped=true` 视为跳过）且 `readback`/`assertions` 非空非占位」，不再要求 `passed`（失败断言的 `readback`/`assertions` 即失败证据）；`api` 判定不变；`evidence_gate@1` 计数/公式、`required` 计数、未执行/跳过/空观测判缺失仍不放宽。
- **`write_success_rate` 写闭环健康口径（G1 复审 Q19/Q22/Q24）**：衡量「写闭环无残留、清理/恢复完成」，**不要求用例判定 `pass`**：
  - 有账本条目：全部条目 `residue=false`，且每条满足 (`cleanup_required === false && cleanup.attempted === false && status === "applied"`) 或 (`cleanup.attempted === true && cleanup.ok === true`)，且 `cleanup.readback` 存在时 `passed=true`，**且该用例 `cleanup.pending === 0`**（`pending` 条目为待清理状态，不得计成功）；**写阶段 `readback.passed` 不参与闭环成功判定**（产品缺陷导致写回读不一致，如 B1 标题截断、B5 缺 title 接受，仍计闭环成功；写回读正确性由 verdict/证据门禁衡量）。
  - 零账本条目：该写用例已执行且 `completed=true`（`write-closure.cases[]` 存在项）、编译计划含 `expect_rejection` 步骤、`ledger_totals.writes === 0`（无被接受的写请求）、**`readback.post_cleanup_total >= 1` 且全部 `post_cleanup_readback[]` 条目已执行且有有效观测**（`result ∈ {passed, failed}`、非 `blocked`、`readback.skipped !== true`、`readback`/`assertions` 非空非占位；引用未登记句柄而 skip 的 query 不计；**空集合不得判成功**）即计成功；**回读断言 `passed`/`failed` 不再单独决定零账本闭环成功**（与有账本条目写阶段 `readback.passed` 不参与一致；零账本用例无已应用写入，其清理回读断言失败属产品/环境观测，由 verdict 与 evidence gate 衡量，不计为写闭环失败）；**与 clean/seeded 的 verdict 无关**（seeded `4xx 无提示` 的 fail 也计闭环成功）。空集合、`post_cleanup_total=0`、skipped/blocked、无有效观测、`ledger_totals.writes > 0` 仍不得计成功；其他零条目情形（预检阻塞/未执行/无 `expect_rejection`/无有效清理回读）计失败。`write-closure.readback` 四字段公式不变（`post_cleanup_passed` 仍统计 `result === "passed"`）；**D-057/A1 证据验收判据仍要求 `post_cleanup_total >= 1` 且 `post_cleanup_passed === post_cleanup_total`（clean 任务要求回读全通过）不变**，本次仅修改 `write_success_rate` 的零账本成功口径。
  - 中断未完成运行（`completed=false`）不计写闭环成功；resume 完成后的 `completed=true` 项按规则计。
  - `collect.computeWriteMetrics` / `entrySucceeded` 按上述口径改造（需读取 `snapshot.verdicts`/`write-closure` 的 `completed`、`entries`、`cleanup.pending`、`post_cleanup_readback` 与用例 `expect_rejection` 标记），P2-3/P2-5 验收；单测必须覆盖「pending 条目不得计成功」「零条目 + 全 skip/空回读不得计成功」。
- **清理阶段顺序与继续语义（G1 复审 Q17/Q21）**：清理步骤按 `cleanup.steps[]` 声明顺序执行，且任一 `cleanup`/`query` 非 passed 后**继续执行剩余清理步骤**；`cleanup_data article-edit`（restore）必须排在删除父资源 `cleanup_data article` 之前，保证 `teardownAll` 无残留；`query` 引用未登记句柄时 skip 且不计 `post_cleanup_total`。

| 变体 | fixture_id / ground truth | 最小写能力/数据准备 | 写用例模式（能力步骤） | clean 期望 | seeded 期望 | 归因 |
|---|---|---|---|---|---|---|
| **B1 非法输入仍保存（空白标题）** | `rw-b1-blank-title`；`defects:[{category:"非法输入仍保存", expected_detection:"fail", attribution_category:"product_defect"}]`（对齐冻结验证底座补丁 `B1-validation-missing`：clean 基线无最大长度规则，「超长输入仍保存」无法形成 clean/seeded 对照，见 `verification-base/docs/03-planted-bugs.md`「未覆盖的埋雷类别」） | `rw.articles.create`（handle `article`，reversible cleanup，`cleanup.readback` get→404，readback `article.slug exists`）+ `rw.articles.get` + `rw.articles.list`（`tag` 过滤，无句柄回读） | `steps`：`seed_data create` 提交空白标题（`title: " "`，`.trim().min(1)` 下 clean 返回 422）且 `tags:["e2e-${run.short}"]`，带 `expect_rejection:{status:[400,422], body_contains:"title"}`、`handle: article`（`reversible!=none` 必填；预期 4xx 不登记，意外 2xx 登记并在清理）；`cleanup.steps`：`cleanup_data article`（预期 4xx 时 skip，意外 2xx 时删除）→ `seed_data list` 输入 `{tag: "e2e-${run.short}"}` `expect:{json_path:"articlesCount", equals:0}`（不依赖句柄，covers 无残留） | `pass`（拒绝且提示含 title；article handle skip；list tag 0 条；回读 passed） | `fail`（2xx 接受：步骤 `EXPECTED_REJECTION_NOT_MET`，走正常写回读/清理；`cleanup_data article` 删除、list tag 0 条通过，verdict fail/product_defect、residue 0；或 4xx 提示缺失：body_contains 不命中 fail）；`product_defect` | `product_defect` |
| **B2 越权可编辑** | `rw-b2-cross-user-edit`；defect 类别“越权可编辑” | `rw.articles.create`（用户 A 创建 handle `article`，带 tag `e2e-${run.short}`）+ `rw.articles.update_as_other`（用户 B 令牌，handle `article-edit`，reversible restore）+ `rw.articles.get`（用户 A 回读标题） | `steps`：create（A，covers 创建成功）；update_as_other（B，input `{id:"${article.result.article.id}", name:"越权修改"}`，`handle: article-edit`，`expect_rejection:{status:[401,403]}`，covers 越权被拒）；`cleanup.steps`：**先** `seed_data get`（A 回读标题仍为原值，covers 越权未生效）→ **`cleanup_data article-edit`（先 restore 被改标题；预期 4xx 时 skip）** → **`cleanup_data article`（再删除文章）** → `seed_data get` 断言 404（covers 无残留） | `pass`（403 拒绝且标题未变；`article-edit` skip；删除成功；回读 passed） | `fail`（用户 B 可编辑：2xx 接受；清理阶段先 restore 原标题再 delete 文章，residue 0；或标题被改回读失败）；`product_defect` | `product_defect` |
| **B4 删除后仍展示** | `rw-b4-deleted-still-shown`；defect 类别“删除后仍展示” | `rw.articles.create`（handle `article`，cleanup DELETE + `cleanup.readback`）+ `rw.articles.list`（`tag` 过滤，readback `articlesCount`） | `steps`：create 带唯一 tag `e2e-${run.short}`（handle `article`）；`cleanup.steps`：`cleanup_data article`（显式删除，能力 cleanup.readback 验证 404）→ `seed_data list` 输入 `{tag: "e2e-${run.short}"}` `expect:{json_path:"articlesCount", equals:0}`（covers 删除后列表不再展示） | `pass`（删除成功且 list tag 0 条；回读 passed） | `fail`（删除成功但 list 仍含已删文章：清理回读 query `failed`，覆盖预期项 → 产品断言失败 `fail`；`cleanup.readback` 通过、residue 0、不计清理残留）；`product_defect` | `product_defect` |
| **B5 校验提示缺失** | `rw-b5-validation-message`；defect 类别“校验提示缺失” | `rw.articles.create`（handle `article-invalid`，readback `article.slug exists`，`cleanup.readback` get→404）+ `rw.articles.list`（`tag` 过滤） | `seed_data create` 提交缺必填 title 的负载（`title` 省略或空串）且 `tags:["e2e-${run.short}"]`，`expect_rejection:{status:[400,422], body_contains:"title"}`（`handle: article-invalid` 必填，意外 2xx 走正常写回读/清理）；`cleanup.steps`：`cleanup_data article-invalid`（预期 4xx 时 skip，意外 2xx 时删除）→ `seed_data list` 输入 `{tag: "e2e-${run.short}"}` 断言 `articlesCount:0` | `pass`（4xx 且响应体全文含 "title"；handle skip；list tag 0 条；回读 passed） | `fail`（4xx 但无提示文本：`body_contains` 不匹配；或 2xx 接受未校验走正常写回读/清理后删除；verdict fail/product_defect、residue 0）；`product_defect` | `product_defect` |

**预期产出**：clean 与 seeded 各 `--repeat 2`（或至少 1 次 `--repeat 2`），报告逐夹具 `expected/verdict_status/matched/attribution_category`；至少 B1/B2/B4（3 类）在 seeded 稳定 `fail` + `product_defect`，B5 同等标准；`false_pass=0`、`residue=0`、`write_success_rate=1`（按写闭环健康口径，与 verdict 无关）、`evidence_completeness ≥ 0.95`。若某变体仅能 `blocked`，必须归因正确并记录原因；`unverified` 计未检出。

**已知边界（明确不做/留后续）**：B5 只断言 API 校验响应体文本，不做表单 DOM 提示渲染断言（写用例不驱动页面 DOM；DOM 级留 P3）；B2 依赖夹具提供第二账号令牌环境变量（`env:` 引用，不落仓库/证据）；评估执行前需重置 RealWorld 数据（沿用 P0-2 reset 脚本，不纳入内核）；B1/B5 清理回读统一按 `tag` 过滤，不依赖句柄与 title/body 过滤。**rev 9 非阻塞后续优化建议**：同任务多个写用例共享任务级 tag `e2e-${run.short}` 会导致前序用例（如 B4「删除后仍展示」）留下的孤儿被后续用例的清理回读观察到，产生额外探索性测试点；保持夹具 v2 与 clean/前轮证据一致，由零账本成功口径解耦 wsr 与产品断言；夹具材料按变体裁剪 / 用例级唯一 tag 列为非阻塞后续优化建议（不立项阻塞 P2-6，记入 README §2.3/台账说明）。

### 15.11 错误码/原因码与判定衔接（零新增码）

contract-v2 **不新增** ErrorCode 与 reason_code（§2.2/§8 保持不变；`errorRegistry.ts` 不改），新增场景全部复用现有码：

| 场景 | CLI/命令层 | 预检/步骤 blocker | Verdict |
|---|---|---|---|
| 用例静态/编译错误（含 rev 7 只读动作字段归属/动作必填/证据类型兼容；rev 8 写用例证据放置/清理回读；写用例能力步骤输入/expect/模板/cleanup 引用） | G4 `BLOCKED/case_static_invalid`（设计重试一次后）或 `CONFIG/validation_failed`（`loadCaseFile` 兜底；rev 7 不得作为首次拦截点） | `code: BLOCKED`, `reason_code: case_static_invalid`, `category: tool` | `blocked` / `blocked_tool` |
| 能力未登记/定义无效 | G4 `case_capability_unknown`；编译 `CONFIG/validation_failed` | `capability_missing:<capability>` | `blocked` / `capability_missing` |
| 只读阶段执行写用例 | — | `out_of_phase_write` | `blocked` / `write_not_authorized` |
| 无写审批/审批不覆盖/环境或策略不符（v2 审批） | G5 待确认 / `BLOCKED/write_scope` | `write_approval_required` / `no_write_auth` / `write_scope` | `blocked` / `write_not_authorized` |
| 不可逆未授权 | — | `irreversible_not_allowed` | `blocked` / `blocked_irreversible` |
| 清理机制失败/残留（含 teardownAll 残留） | 命令返回/任务状态 `BLOCKED`（默认与 `--resumable` 取消残留>0 同；`task resume` 重试清理） | `code: cleanup` / `blocked:irreversible` + `reason_code: blocked_irreversible` | `blocked` / `blocked_irreversible` |
| 写/回读/期望拒绝断言失败（主步骤或清理回读 query） | — | 步骤 `failed`（`EXPECTED_REJECTION_NOT_MET`/`READBACK_MISMATCH`/`WRITE_REJECTED`/`READ_FAILED` 等 step error code，不进入 ErrorCode registry） | `fail` / `assertion_failed` 或 `step_failed` |
| 写预算超限 | — | `write_budget_exceeded` | `blocked` / `blocked_tool`（任务阻塞） |
| 可恢复取消（BLOCKED 收口） | `task cancel --resumable` 响应 `BLOCKED`（exit 3）或活动执行器 `CANCEL_REQUESTED`（exit 3，随后收口 `BLOCKED`） | `code: blocked:tool`, `category: tool`, 无 `reason_code`（符合 §2.2 `blocked:<category>` 约定） | 被中断用例不判定（partial RunResult `status=blocked`、blocker `blocked:tool`）；已完成用例保留 verdict |
| 默认取消 | `residue==0`：响应 `CANCELLED`（exit 0）或活动执行器 `CANCEL_REQUESTED`（exit 3，随后 `CANCELLED`）；`residue>0`：`BLOCKED` + `blocked_irreversible`（exit 3；活动执行器先 `CANCEL_REQUESTED` 再收口 `BLOCKED`） | 残留>0 时 `blocked:irreversible` 复用既有 | 无残留不进入判定/交付（终态 `CANCELLED`）；有残留 `BLOCKED` 可 resume 重试清理（不判 pass） |

**证据路径解析口径（rev 8 澄清，R3-3；不新增字段/错误码）**：判定的 `EvidenceRef` 相对路径按**项目目录**解析、与 CLI 进程 cwd 无关；`judgeCase`/`judgeCaseWithTriage` 调用须传入 `projectDir`（证据解析基目录取项目目录，禁止将进程 cwd 当作项目目录）。这是既有证据门禁意图的澄清，实现修复（`engine.ts` judge 调用传 `projectDir: context.projectDir`）与 UT 归 RE-1001-38；不新增字段/错误码，不改 `evidence_gate@1` 公式。

**`expect_rejection` 失败报告口径（rev 9，不新增码）**：`expect_rejection` 失败时步骤 `error.message` 与 assertion `actual` 必须区分失败原因（① 状态不在期望集合，含 2xx 接受；② 状态命中期望但 `body_contains` 未命中；③ 其他 4xx/5xx 状态不符）；情况②写明「HTTP 状态符合期望（HTTP <status>）、响应体未包含 `<body_contains>`」并附响应体摘要/预览；triage 上下文 `failed_steps[]` 含失败步骤 `error`/assertions/`readback`（含 `expect_rejection` 判定与响应体预览），使 `body_contains` 不命中可判为 `product_defect`；不改匹配语义、`readback` 字段形状、`evidence_gate@1` 与 `Verdict` 判定规则（triage 仍仅辅助归因）；步骤级 error code 仍为既有 `EXPECTED_REJECTION_NOT_MET`（不入 ErrorCode registry）。**失败步骤证据存在（rev 9）**：§5.4.2 规则 7 `data` 改为绑定步骤已执行且有有效观测（失败步骤有效观测计 present）；**零账本 wsr（rev 9）**：见 §15.10 与 api §6.10，回读 `passed`/`failed` 不单独决定成功，D-057/A1 clean 判据不变。

校验：`tests/contract/error-registry.test.ts` 与 `src/contracts/errorRegistry.ts` 在 contract-v2 不新增码，无需改动关系表；`test:contract` 仅需切换契约文档指针（v2 文档 §2.2/§8 与 v1 完全一致）。

### 15.12 兼容与迁移

| 对象 | 兼容策略 | 证据/说明 |
|---|---|---|
| 旧只读用例 / `case_hash` | 不变：新增字段缺省不写入；`parseCaseDefinition` 对旧用例产出的 `caseDefinitionHash` 与 v1/v0.6.0 一致；`aitest/case@1` 不升 `case@2` | 单测：旧用例哈希回归 |
| 既有 v1 写用例（只有声明、无能力步骤/或旧 cleanup 步骤） | 仍不能执行：G4/预检按现有规则（缺能力步骤/无写计划）收口 `blocked`；不视为回归 | 既有测试 `write_approval_required` 保持 |
| 旧 `task.json`（`contract_version: contract-v1`） | 新代码可读（`task-state` schema 接受 `contract-v1`/`contract-v2`）；新建任务写 `contract-v2` | schema enum |
| 旧写审批（无 `capability_hashes`） | 仍有效（legacy）；**跳过** `environment` 相等与能力哈希校验，不阻断旧任务 resume；新审批必写 `capability_hashes` 且校验 environment/能力哈希 | `verifyWriteApproval`；`contract-v2` 新审批 |
| 旧 `cleanup-ledger.json`（无 `schema` 字段） | 新代码按 `aitest/cleanup-ledger@1` 解析并兼容缺省 `schema`；下次写盘补 `schema` | `CleanupLedger.fromSnapshot` |
| 旧 `WritePlan` YAML（无 `expect_rejection`/`cleanup_steps`） | 新代码完全兼容；`loadWritePlan` 忽略未知/缺省字段，旧行为不变（手写 plans 的 `steps[]` 内 `cleanup` 仍按原语义） | `parseWritePlan` 单测 |
| `task cancel` 默认/`--resumable` | **无活动执行器默认 cancel**：`residue==0` 保持 v1 `CANCELLED`（exit 0）；**`residue>0` 由 v1 `CANCELLED` 改为 `BLOCKED` + `blocked_irreversible`（exit 3，可 resume 重试清理，符合 §3.3）**；**活动执行器持锁**：默认 cancel 由 v1 `BLOCKED/task_locked` 改为写 `cancel.request.json` 返回 `CANCEL_REQUESTED`（exit 3），收口 `CANCELLED`（无残留）或 `BLOCKED`（有残留）；`--resumable`（非终态写任务执行阶段）走 `BLOCKED` 可恢复；终态任务 `--resumable` 拒绝 `USAGE/invalid_argument`；`CANCELLED` 仍终态不可 resume | api-contract §6.5 四组合表；§9 兼容矩阵；`CANCEL_REQUESTED` 非 TaskState；v1→v2 行为变更已登记 |
| `eval run` 只读夹具 | 不变；写夹具新增 `write_approval` 自动确认（`--all` 能力并集）；`write_success_rate` 改为写闭环健康口径（不要求 verdict pass；写阶段 `readback.passed` 不参与；零条目 `expect_rejection` 按执行/回读判定；`entrySucceeded` 改造） | `eval/fixtures.ts`、`eval/collect.ts`；旧写闭环指标的写 `readback.passed` 条件不再适用（行为变更登记） |
| rev 6 校验边界收紧（D-089） | 旧写用例若含 `${<handle>.<字段>}` 简写、只读步骤 `expect` 含 `json` 数组/`assertions`/未知键，rev 6 后 G4/编译统一报 `case_static_invalid`（不再静默忽略），需按 §5.4.3/§15.5 item 4 改写为 `${<handle>.result.<path>}` 与允许键；只读 v1 用例语义与 `case_hash` 不变；无 Schema/数据迁移 | `design.md` §15.5 item 4、`api-contract.md` §5.4.3；回滚为代码与文档同退（P2 未发布，影响面仅 `work/` 评估夹具与历史/临时任务） |
| rev 7 只读动作字段与证据绑定校验（D-096/D-097） | 旧生成/手写只读用例在只读动作上携带 `capability`/`input`/`handle`/`expect_rejection`/`idempotency_key`、`http_get` 缺 `path`/`url`，或 `evidence_plan` 类型与绑定动作不兼容（如 `data` 绑定 `http_get`、`dom`/`file` 绑定能力步骤）→ rev 7 后 G4 `case_static_invalid`（设计重试一次后 `BLOCKED/case_static_invalid`，不再拖到 auto-confirm `validation_failed`）；写用例能力步骤 `seed`/`query`/`cleanup` 证据按 `api-contract.md` §5.4.2 规则 7 判定（不再恒缺失）；只读 v1 动作语义/`case_hash`/Schema 不变；无数据迁移；`legacyAdapter` 推理映射按 D-099 选项 A 随 RE-1001-36 对齐共享映射（`assert_* → data`，含 `assert_json`）；`legacy_import` 归一输出中由 `assert_*` 覆盖的预期项 `evidence_type` 与合成 `evidence_plan.items[].type` 由 `dom` 变 `data`，历史/在途 `legacy_import` 归一用例需重新导入（影响面限历史/临时任务，P2 未发布）；运行期 `evidenceGate` 对 `data` 绑定 `assert_*` 已认可，不回归；回滚为代码与文档同退（影响面限 `work/` 评估夹具与历史/临时任务） | `design.md` §15.5 item 3/4、`api-contract.md` §5.4.2/§5.4.3/§9；RE-1001-36 |
| rev 8 写用例证据放置与清理回读校验（D-104/D-105/D-106） | 旧生成/手写写用例若在 `expect_rejection` 之后主步骤绑定 `evidence_plan.items[]`（`required=true/false`）、或 `cleanup.steps[]` 缺少只读能力回读（`action: seed_data` 且能力 `effect=read`）→ rev 8 后 G4/`compileWriteCase` 统一报 `case_static_invalid`（设计重试一次后 `BLOCKED/case_static_invalid`），需按 `api-contract.md` §5.4.3/`design.md` §15.5 item 3/4 调整证据绑定（移至 `expect_rejection` 步骤自身、`cleanup.steps[]` 或位于所有 `expect_rejection` 之前的主步骤）并补清理回读；仅收紧写用例生成/手写静态边界；`evidence_gate@1` 公式、§5.4.2 规则 1/7、`write_success_rate`/`post_cleanup_*`、只读用例语义/`case_hash`/Schema 不变；无数据迁移；`examples/write-case.example.yaml` 与契约示例已满足 rev 8 规则（证据绑定 `s1–s5`/`qc1`、`cleanup.steps` 含只读回读 `qc1`），无需变更；回滚为代码与文档同退（P2 未发布，影响面限 `work/` 评估夹具与历史/临时任务）；R3-3 证据路径口径为澄清（修复与 UT 归 RE-1001-38）；R3-4 登录态缓存跨任务污染登记 backlog RE-1001-39（本轮不修，第四轮 seeded 补跑沿用既有隔离夹具并在证据中披露） | `design.md` §15.5 item 3/4、§15.9、§15.11、`api-contract.md` §5.4.2/§5.4.3/§9；RE-1001-38 |
| rev 9 失败步骤证据、零账本写闭环与 expect_rejection 失败报告（D-114/D-115） | 旧 `evidenceGate` 要求 `data` 绑定步骤 `status=passed`（失败步骤有有效观测也判缺失）→ rev 9 后失败步骤 `readback`/`assertions` 有效即计 present；旧零账本 `write_success_rate` 要求清理回读全 `passed` → rev 9 后按「已执行且有有效观测（`result ∈ {passed, failed}`、非 `blocked`、`readback.skipped !== true`、非空非占位）、`ledger_totals.writes === 0`、`post_cleanup_total >= 1`」判定，回读断言失败不再使 wsr 失败；`expect_rejection` 失败 message/assertion actual 更具体、triage `failed_steps[]` 增 `readback` 摘要；旧 `write-closure`/`evidence_gate` 证据按新口径可重算；`evidence_gate@1` 计数/公式、`required` 计数、未执行/跳过/空观测判缺失不放宽；`write-closure.readback` 四字段公式、D-057/A1 clean 证据全 passed 判据、有账本条目 wsr 口径与 `Verdict` 判定规则不变；不新增 ErrorCode/reason_code、无 Schema 字段变更、无数据迁移；回滚为代码与文档同退（影响面限 `work/` 评估夹具与历史/临时任务） | `design.md` §15.5 item 4、§15.9、§15.10、§15.11、`api-contract.md` §5.4.2/§5.4.3/§6.10/§9；RE-1001-41 |
| 回滚（contract-v2 → v1 代码） | 新能力步骤用例旧代码解析拒绝（安全失败）；新写审批（含 `capability_hashes`）旧 schema 拒绝 → 回滚前归档；新 `task.json` `contract_version=contract-v2` 旧 const 不匹配 → 归档新任务；新文件（`write-plans/`、`write-closure.json`、`cancel.request.json`）旧代码忽略；旧任务/旧用例不受影响 | 见 `db-change.md` §9.4 |

### 15.13 风险与未验证项

| 风险/未验证项 | 影响 | 缓解/验证 | 责任/时限 |
|---|---|---|---|
| 写驱动登录准备：`openSession` + 项目 `auth` 登录在写用例路径尚无生产注入 | 写用例可能在未登录态执行 → 401/失败 | P2-4 复用 `prepareSession` 逻辑；单测 Fake 会话 + 真实 RealWorld clean 写用例验证 | P2-4 实现；P2-6 真实取证 |
| 环境解析与旧审批：旧审批 `environment` 取 bundle env id 可能与项目 env id 不同 | 误阻断旧任务 resume | §15.7：仅含 `capability_hashes` 的 v2 审批校验 environment；旧审批 legacy 跳过；新任务环境解析唯一确定 | P2-4 实现；P2-5 夹具验证 |
| 清理阶段失败语义与顺序 | 误把产品断言失败判 blocked、清理未执行完或 B2 teardown restore 404 残留 | §15.8/§15.10 明确：任一 cleanup/query 非 passed 后**继续执行剩余清理步骤**；cleanup/teardown 失败→残留 blocked；清理回读 query 断言失败→产品 fail（无残留时）；B2 清理顺序先 restore `article-edit` 再 delete `article`；query 引用未登记句柄 skip 不计 `post_cleanup_total` | P2-3/P2-4 单测 |
| `expect_rejection` 句柄/清理：所有 `reversible!=none` 步骤强制 handle；预期 4xx 不登记；意外 2xx 走正常写回读/登记/清理；`cleanup_data` 未登记句柄 skip | UNKNOWN_HANDLE 误失败或数据泄漏 | §5.4.3/§15.4/§15.8 唯一规则；P2-3/4 单测覆盖预期 4xx/意外 2xx/未执行 skip 三路径 | P2-3/P2-4 |
| 取消请求与执行器竞争 | 取消作用于下一步或已完成用例 | 仅步骤开始前与用例边界检查；清理阶段不被取消；记录请求/处理时间；用例级检查保证中断用例不记入 checkpoint；残留/幂等测试覆盖 | P2-3/P2-4 单测 |
| 写完成指标：写闭环健康 vs verdict/写回读/pending | clean/seeded B1/B5 `write_success_rate` 被误判 0，或 pending 待清理被误判成功 | §15.10/§15.11：按写闭环健康口径（residue/cleanup 完成且 pending=0；写 readback 不参与；零账本条目按 rev 9：已执行且 `completed=true`、含 `expect_rejection`、`ledger_totals.writes === 0`、`post_cleanup_total >= 1` 且全部 `post_cleanup_readback[]` 已执行且有有效观测（`result ∈ {passed, failed}`、非 `blocked`、`readback.skipped !== true`、`readback`/`assertions` 非空非占位），回读 `passed`/`failed` 不单独决定成功；D-057/A1 clean 证据全 passed 判据不变，二者并列区分）；B1/B5 用 tag 过滤与无句柄回读；`collect.computeWriteMetrics`/`entrySucceeded` 改造并补 pending/空回读单测（RE-1001-41） | RE-1001-41 |
| 计划 `capability_requirements` 未列全写用例实际能力 | `task confirm --scope write --all` 审批覆盖不足，任务停在 `AWAITING_CONFIRMATION` | §6.4/§15.7 `--all` 取「测试点能力 ∪ 写用例 claim」并集；plan 指导要求列全（非阻塞 gap）；G4 不拒绝但保证审批覆盖 | P2-2/P2-4/P2-5 |
| B5 只覆盖 API 校验响应文本，非 DOM 展示 | UI 提示缺失变体可能漏检（若仅前端隐藏提示、API 正常） | 评估变体定义明确为 API/服务端校验响应缺失；DOM 级留后续；报告如实记录边界 | 拆解员/用户知悉（非阻塞） |
| eval 写夹具需 `write_approval` 自动确认且依赖真实项目 `write_policy` 授权与第二账号令牌 | 写夹具可能停在 AWAITING_CONFIRMATION 或凭据缺失 | 夹具显式声明 `write_approval`；缺字段 → blocked 不假通过；凭据仅 `env:` 引用；开工检查环境变量存在 | P2-5 |
| rev 6 口径与现有实现差异（D-089） | 现有实现 @d3ab500f 的 `validateTemplates` 接受 `${<handle>.<路径>}` 任意根（含 `${article.slug}` 简写）、`handleScope` 展开响应体顶层字段；G4 未校验输入键/`expect` 键/模板；plan/design 相位未按 `needs_write` 归一/分批；项目能力表无结构化 inputs/readback/cleanup/restore | 由 RE-1001-34（AE-1984）按 rev 6 实现收紧（§15.2/§15.5）：G4 与编译统一拒绝非 `${<handle>.result.<path>}` 写法、`expect` 未知键/数组、相位不变量；AE-1975 按 baseline-v4/rev 6 重跑 | RE-1001-34；AE-1975 重跑 |
| rev 7 口径与现有实现差异（D-096/D-097） | 现有实现 @7b80f391：G4 不校验只读动作字段归属与动作必填字段（`http_get` 缺 `path`/`url` 可过 G4，直到 auto-confirm `loadCaseFile` 才 `validation_failed`）；G4 不校验 `evidence_plan` 的 `data`/`dom` 与绑定动作兼容（`data` 绑定 `http_get` 放行后 verdict 恒缺）；`evidenceGate` 对写能力步骤运行期 `seed`/`query`/`cleanup` 的 `api`/`data` 恒判缺失（`API_STEP_ACTIONS`/`DATA_STEP_ACTIONS` 仍按用例动作名）；`legacyAdapter.inferEvidenceTypes` 将部分 `assert_*` 推导为 `dom`；design 提示词未写只读批次能力表达与字段边界 | 由 RE-1001-36 按 rev 7 实现（§15.2/§15.5 item 3/4）：G4 动作字段/必填/证据映射校验、G4↔`evidenceGate` 共享映射与写能力步骤规则 7、design 上下文/提示词与 `legacyAdapter` 对齐；AE-1975 按 baseline-v5/rev 7 重跑第三轮；契约归档 rev 7 同步 | RE-1001-36；AE-1975 重跑 |
| rev 7 Q63 既有 UT 冲突（D-097；**D-099 已裁决选项 A**） | `tests/unit/design/legacyAdapter.test.ts:303-319` 以真实旧用例 `tc-01-aging-sort.yaml`（`assert_series_order` 步骤）断言 `expected_items` 的 `evidence_type` 均含 `dom`（`:314`）且 `validateCasesStatic(...).passed === true`（`:318`）；rev 7 的 `assert_* → data` 与 `dom` 绑定 `assert_*` → G4 `case_static_invalid` 与之直接冲突（改映射则 `:314` 失败；保留 `dom` 则 `:318` 失败），无法同时满足「legacy `assert_* → data`」与「既有单测不回归」 | **D-099 裁决（选项 A，已记入根台账）**：维持 rev 7 `assert_* → data` 单源映射与 `dom` 绑定 `assert_*` → G4 `case_static_invalid`（所有 `source.kind` 一致，不设 `legacy_import` 来源作用域例外）；`legacyAdapter.inferEvidenceTypes` 复用 G4/`evidenceGate` 同一映射（移除 `assert_*` 的 `DOM_ACTIONS` 推导）；`synthesizeEvidencePlan` 主类型选择沿用既有规则（首个非 `manual` 类型）；授权 RE-1001-36 更新 `legacyAdapter.test.ts:314` 期望 `dom`→`data`，保留 `:318` `validateCasesStatic(...).passed === true` 作为替代保护，并补断言：`data` 绑定 `assert_*` 通过、`dom` 绑定 `assert_*` 报 `case_static_invalid`；PR 描述按工作区 §一.6 逐条登记既有 UT 变更（标识、理由、替代保护）。兼容：`legacy_import` 归一输出中由 `assert_*` 覆盖的预期项 `evidence_type` 与合成 `evidence_plan.items[].type` 由 `dom` 变 `data`，历史/在途 `legacy_import` 归一用例需重新导入（影响面限历史/临时任务，P2 未发布）；运行期 `evidenceGate` 的 `data` 判定已按 `DATA_STEP_ACTIONS` 接受 `assert_*`，不回归；`assert_json`（P2 动作）纳入共享映射时同步补入 `DATA_STEP_ACTIONS`。不采纳选项 B（同动作两套口径、破坏单源映射、`dom` 标数据断言语义失真）。 | `tests/unit/design/legacyAdapter.test.ts:303-319`；`src/design/legacyAdapter.ts:35-49,60-100,108-123`；`design.md` §15.2/§15.5 item 4；D-097/D-099 | 已裁决（D-099 选项 A）；契约与架构设计已回填结论，RE-1001-36 执行 |
| rev 8 口径与现有实现差异（D-104/D-105/D-106） | 现有实现 @321097e6：G4/编译器未禁止 `evidence_plan.items[]` 绑定 `expect_rejection` 之后主步骤（R3-1：B1 seeded attempt1/2 completeness 0.818182/0.8、B2 seeded 0.933333 FAIL，verdict/false_pass/residue/wsr 正确）；G4/`compileWriteCase` 未要求 `cleanup.steps[]` 至少 1 条只读能力回读（R3-2：B4 clean `task-20261227-fa8cdf2b` `case-f2-006-blank-title` `post_cleanup_readback=[]` → `write_success_rate` 8/9=0.8889）；`engine.ts:2105-2116` judge 调用未传 `projectDir`（R3-3：cwd≠项目目录时 required screenshot 恒缺失） | 由 RE-1001-38 按 rev 8 实现（G4/`compileWriteCase` 两条校验、judge 传 `projectDir`、UT）+ 契约归档 rev 8 同步；AE-1975 第四轮仅补跑 seeded B1/B2/B4/B5（clean 4/4、A1、D-057 已 pass 保留不重做） | RE-1001-38；AE-1975 第四轮 |
| R3-4 项目级登录态缓存跨任务/任务内污染（观察，本轮不修） | `knowledge/state/<host>.json` 跨任务/任务内污染匿名基线（`task-20261227-58e458da`、`task-20261227-a31b6fde`）；属 v1 storage 基线语义与性能权衡，改动面大 | 不在本轮修复；登记 backlog **RE-1001-39**（后端研发，unstaged）；第四轮 seeded 补跑沿用既有隔离夹具（每变体独立项目副本 + state-cleaner）并在证据中披露；根收口前由拆解员决定提升或留作后续改进；R3-5 真实 Brain 偶发截断/重试非缺陷，不立项 | 拆解员/后端研发；RE-1001-39 backlog |
| rev 9 口径与现有实现差异（D-114/D-115） | 现有实现 @2f023f42：`evidenceGate` 写能力步骤 `data` 仍要求绑定步骤 `status === 'passed'`（失败步骤有效观测判缺失；R4-1 机制 2 / R4-2b）；零账本 `computeWriteMetrics` 要求 `post_cleanup_readback` 全 `passed`（未校验 `ledger_totals.writes === 0` 与有效观测；R4-1 机制 1）；`expect_rejection` 状态命中但 `body_contains` 未命中时 message/actual 笼统、`triage` `failed_steps[]` 缺 `readback`（R4-2a） | 由 RE-1001-41 按 rev 9 实现（`src/judge/evidenceGate.ts` `data` 存在判定、`src/core/applyRunner.ts` `expect_rejection` 失败报告、`src/judge/triage.ts` 上下文、`src/eval/collect.ts` 零账本 `entrySucceeded`/`computeWriteMetrics` + UT）+ 契约归档 rev 9 同步；AE-1975 第五轮仅补跑 seeded B4/B5；B1/B2 seeded、clean 4/4、A1、D-057 已通过证据保留不重做 | RE-1001-41；AE-1975 第五轮 |
| 夹具共享任务级 tag 的探索性测试点（非阻塞观察） | 同任务多个写用例共享任务级 tag `e2e-${run.short}`，B4 埋雷「删除后仍展示」留下的孤儿会被后续用例清理回读观察到，产生额外探索性测试点；不影响 verdict/attribution（B4 seeded `fail/product_defect/matched=true`、false_pass=0、residue=0） | rev 9 零账本成功口径将其与 wsr 解耦（§15.10/§15.11）；夹具材料按变体裁剪 / 用例级唯一 tag 列为非阻塞后续优化建议（不立项阻塞 P2-6，记入 README §2.3/台账说明）；保持夹具 v2 与 clean/前轮证据一致 | 拆解员/后端研发（后续可选） |
| S4 遗留建议：Q30 值级脱敏（局部 `***` 串）、Q31 来源锚点收紧、Q32 登出只读守卫 | 非 P2 阻塞 | Q37（`${secret:...}` 在 `idempotency_key`/`expect`）在 P2-3 编译校验中一并关闭；Q30 值级脱敏、Q31、Q32 维持既有登记（G/后续） | 拆解员登记 |
| 真实 Brain/RealWorld 复跑成本与时长 | 评估 4 变体 × clean/seeded × repeat 约数小时 | 先 clean 后 seeded；复用已有 RealWorld 底座与评估流程；按 D-062 允许分次执行并汇总报告 | P2-5/P2-6；超期先报 |

### 15.14 实现任务拆分建议（供拆解员路由，均为 L2）

> 所有任务单仓库 `aitest`，分支基于根分支 `agent/feature/ae-1877`（或按根 Issue 分支模型）；增量覆盖率 ≥90%；不改只读守卫/判定公式；注释按规范自检。

| 任务 | 范围与改动文件 | 依赖 | 验收（硬判据） | 预估 | 资源 |
|---|---|---|---|---|---|
| **P2-1 契约层增量、Schema/示例与契约测试准备**（可先与 P2-2 并行） | `schemas/v1/`：修改 `write-approval`（+`capability_hashes`）、`evaluation-fixture`（+`execution_mode`/`execution`/`write_approval`）、`task-state`（+`cleanup`/`cancellation`/`artifacts.write_plans_dir`/`write_closure`/`contract_version` enum）、`test-case-v1`（`$defs.step` 可选能力步骤字段）；**新增 4 个**：`cleanup-ledger.schema.json`、`write-closure.schema.json`、`write-plans.schema.json`、`cancel-request.schema.json`（共 24 Schema）；`src/contracts/constants.ts`（`SCHEMA_FILES` 24 项、`SCHEMA_IDS` 增 4 项、`CONTRACT_VERSION='contract-v2'`（冻结后））；`examples/`：新增 `write-case.example.yaml`、`cleanup-ledger.example.json`、`write-closure.example.json`、`evaluation-fixture-write.example.yaml`、`write-plans.example.json`、`cancel-request.example.json`（6 新）+ 更新 `write-approval.example.json`（1 改）；`docs/contracts/contract-v2/`（G1 冻结后归档）+ `MANIFEST.json`；`tests/contract/*` 切 v2 指针/新增 4 个新 Schema 与 clean ledger/closure 的 DTO 表规则与新示例校验（保持 v1 归档只读留档） | G1 通过 + contract-v2 冻结（P2-1 契约文件可按草案先行，冻结后归档） | `npm run test:contract` 全绿（24 Schema、新示例通过、DTO↔Schema 一致、无未处置 TBD、归档 MANIFEST 一致）；`check:generic` 0 命中；旧 contract-v1 归档不改 | 0.5–1 天 | Node ≥22；无浏览器 |
| **P2-2 项目能力表、plan/design 可见性与 G4 写用例静态校验** | `src/plan/{capability,planBuilder,planValidator}.ts`、`src/design/{designPipeline,staticValidate,caseCompiler}.ts`、`src/execute/capabilityOutlet.ts`、`src/orchestrator/{stages,engine}.ts`、`src/contracts/types.ts` | P2-1（types/schema） | 单测：能力表合并/冲突、plan/design 上下文含项目能力、`execution_mode=readonly` 禁写测试点、G4 写用例在 `write_sandbox` 通过/只读拒绝/能力 claim 校验/`expect_rejection` 句柄规则/`cleanup_data` 引用规则/`seed_data` 步骤与 `cleanup.steps` 覆盖与证据类型规则；既有 1533 单测全绿；增量覆盖 ≥90% | 1 天 | Node；无浏览器 |
| **P2-3 写用例解析、编译器、`applyRunner` 独立清理阶段与账本/指标回读** | `src/core/{caseRunner,writePlan,applyRunner}.ts`、`src/execute/{writeCaseCompiler(新),cleanupLedger,taskExecutor}.ts`、`src/types.ts`、`src/eval/collect.ts`（`computeWriteMetrics`/`entrySucceeded` 写闭环健康口径；可拆给 P2-5，若由 P2-3 做则含在此） | P2-1、P2-2 | 单测：编译映射（steps/cleanup_steps 分离、`cleanup_steps` 动作白名单/能力/句柄/重复 cleanup 预检）、校验错误清单、模板/禁 secret（含 Q37）、`body_contains` 语义、旧用例哈希不变、`expect_rejection` 预期 4xx/意外 2xx 正常写回读+清理/状态不符、`cleanup_data` 与 `query` 未登记句柄 skip（query skip 不计 `post_cleanup_total`）、**主步骤失败/取消后清理阶段仍执行且任一 cleanup/query 非 passed 后继续剩余步骤**（回读进 `post_cleanup_readback`、回读失败=产品 fail、cleanup 失败=blocked 残留）、清理回读传播 `cleanup.readback`、取消步骤边界停止+清理+teardown；`collect.computeWriteMetrics`/`entrySucceeded` 写闭环健康口径（若拆分给 P2-5 则本项验收在 P2-5）；增量覆盖 ≥90% | 2–2.5 天 | Node；fake write driver |
| **P2-4 生产注入 `writePlanFor`、写审批增强、取消/恢复协议与 `write-closure`** | `src/execute/writePlanRuntime.ts`（新）、`src/orchestrator/cancelRequest.ts`（新）、`src/commands/writeExecutionDeps.ts`（新）、`taskCmds.ts`（共享组装 + `--resumable`）、`engine.ts`（执行阶段开始写 `last_safe_state=EXECUTING`、`--all` 能力并集、写审批 legacy 环境规则、resume 复核、取消四组合/`CANCEL_REQUESTED`+退出码、协作清理阶段、partial RunResult、状态收口、`task.json.cleanup/cancellation`、`write-closure` 含 `readback`/`completed`）、`approvals.ts`（环境解析、`capability_hashes` 生成/校验、`--all` 并集）、`orchestrator/index.ts`/types | P2-3 | 单测：生产工厂（Fake session）、会话 dispose、写锁顺序、环境匹配、`capability_hashes` 不匹配、旧审批 legacy 跳过环境/哈希、resume 复核、`--resumable` 前置（无写用例/未执行/终态拒绝）与两路径、默认 cancel 无活动执行器=`CANCELLED`（residue==0）/`BLOCKED`+`blocked_irreversible`（residue>0）、活动执行器=`CANCEL_REQUESTED`→`CANCELLED` 或 `BLOCKED`、首用例前取消仍生成 closure 与 resume、`write-closure` 计数公式/`cases[].completed`、`task.json.cleanup` 与 `cleanup_summary` 同形（含 `pending`/`readback`）、残留阻塞；既有 cancel/resume 测试全绿；增量覆盖 ≥90% | 1.5–2 天 | Node；单测 fake session |
| **P2-5 eval 写夹具支持与 B1/B2/B4/B5 夹具/证据** | `src/eval/{runner,fixtures,collect}.ts`、`src/commands/evalCmds.ts`（共享写执行依赖、`write_approval` 自动确认 `--all` 并集+resume、夹具字段透传、`computeWriteMetrics`/`entrySucceeded` 写闭环健康口径）、`work/eval-suites/rw-a2-write/`（4 变体 clean/seeded + suite）、`work/projects/realworld/capabilities/`（含 `cleanup.readback`、`rw.articles.list` `tag` 查询、create readback `article.slug exists`；非仓库）、评估报告 | P2-4 | 单测：eval 写夹具确认/缺 `write_approval` 不假通过/`write_success_rate` 写闭环健康口径（零条目非空回读、pending 不成功、意外 2xx 写回读、seeded 4xx 无提示、B5 缺 title）/指标门禁；真实报告 B1/B2/B4/B5：clean pass、seeded fail+product_defect、false_pass=0、residue=0、write_success_rate=1、证据 ≥0.95 | 1–1.5 天 + 真实跑数小时 | Node + RealWorld 本地底座 + Brain 端点 + 第二账号令牌 env；pids 红线 |
| **P2-6 真实联调取证：A1 写闭环五件套 + D-057 cancel/resume** | 少量修复 + RealWorld clean 任务流水线运行（含写闭环功能点）+ `task cancel --resumable` 中途取消（含首个写用例执行中场景） + `task resume`；`work/` 证据归档 | P2-4（可与 P2-5 并行） | A1 写闭环判据（§15.9）+ D-057 判据（§15.8）全部满足：`COMPLETED`、`residue=0`、`attempted==ok`、`readback.post_cleanup_total>=1` 且全 passed、`write-closure` 完整（含 `completed=false/true`）、写用例 verdict pass、证据门禁 pass | 0.5–1 天 | Node + RealWorld + Brain；pids ≤2 重型并发 |
| **RE-1001-34（AE-1984）P2-6 取证缺陷修复与 rev 6 对齐** | 按 rev 6 实现：`src/core/{template,applyRunner}.ts`（句柄模板作用域对齐唯一写法）、`src/execute/writeCaseCompiler.ts`（输入键/必填、只读 `expect` 允许键、模板唯一写法校验）、`src/design/{staticValidate,designPipeline}.ts`（G4 同口径、结构化能力上下文、`caseSchemaForDesign.input` 描述、按 phase/needs_write 分批）、`src/plan/{capability,planBuilder,planValidator}.ts`（结构化能力条目、相位归一与不变量）、`work/eval-suites/rw-a2-write/requirements/rw-a2-write.md`（补 G2 必需「页面与导航」「字段」段，D-088）、`examples/write-case.example.yaml`（旧句柄简写改写为 `${<handle>.result.<path>}`）、`docs/contracts/contract-v2/` + `MANIFEST.json`（rev 6 归档同步）、`tests/contract/contract-archive.test.ts`（`FROZEN_V2_DOC_SHAS` 随 rev 6 归档更新） | RE-1001-33（G1 通过 + baseline-v4 发布） | 单测覆盖 §15.5 item 1–4 全部新增校验/归一分支；`test:contract`/`check:generic` 通过；既有单测不回归；增量覆盖 ≥90%；AE-1975 按 rev 6 重跑取证 | 1–1.5 天 | **L2**：跨 plan/design/execute 与契约归档 | Node；无浏览器 |
| **RE-1001-36（rev 7 修复与归档对齐）** | 按 rev 7 实现：`src/core/caseRunner.ts`/`src/design/staticValidate.ts`（共享步骤必填校验与只读动作字段归属拦截）、`src/design/staticValidate.ts`/`src/judge/evidenceGate.ts`（共享动作→证据类型映射表/函数、G4 `evidence_plan` 兼容校验、写能力步骤 `seed`/`query`/`cleanup` 的 `api`/`data` 规则 7）、`src/design/designPipeline.ts`（只读批次能力表达、字段边界与证据映射提示词）、`src/design/legacyAdapter.ts`（按 D-099 选项 A 对齐共享映射：`assert_* → data`、含 `assert_json`、移除 `DOM_ACTIONS` 推导；所有 `source.kind` 一致；按授权更新 `legacyAdapter.test.ts:314` 期望并补替代断言）、`src/design/staticValidate.ts`/`writeCaseCompiler.ts`（写用例证据类型/动作字段口径复用）、`docs/contracts/contract-v2/` + `MANIFEST.json`（rev 7 归档同步）、`tests/contract/contract-archive.test.ts`（`FROZEN_V2_DOC_SHAS` 随 rev 7 归档更新） | RE-1001-35（G1 通过 + baseline-v5 发布） | 单测覆盖 rev 7 全部新增校验/映射分支（含 `http_get` 缺 path/url、只读动作携带能力字段、`data` 绑定 `http_get`、写能力步骤 `api`/`data` 存在/缺失/跳过/空回读、G4↔门禁映射一致）；`test:contract`/`check:generic` 通过；既有单测不回归（按 D-099 授权更新 `legacyAdapter.test.ts:314` 期望 `dom`→`data`，保留 `:318` G4 通过断言作为替代保护，补断言 `data` 绑定 `assert_*` 通过、`dom` 绑定 `assert_*` 报 `case_static_invalid`；PR 描述按工作区 §一.6 逐条登记）；`assert_json` 纳入共享映射并同步补入 `DATA_STEP_ACTIONS`；增量覆盖 ≥90%；AE-1975 按 rev 7 重跑取证 | 1–1.5 天 | **L2**：跨 design/judge/legacy 与契约归档 | Node；无浏览器 |
| **RE-1001-38（rev 8 后端修复与归档对齐）** | 按 rev 8 实现（D-104/D-105/D-106）：`src/design/staticValidate.ts`（G4 写用例证据放置校验：`evidence_plan.items[]` 不得引用任一 `expect_rejection` 之后主步骤；`cleanup.steps[]` 至少 1 条只读能力回读）与 `src/execute/writeCaseCompiler.ts`（预检同口径、不发写请求）、`src/orchestrator/engine.ts`（judge 调用传 `projectDir: context.projectDir`，R3-3）、`docs/contracts/contract-v2/` + `MANIFEST.json`（rev 8 归档同步）、`tests/contract/contract-archive.test.ts`（`FROZEN_V2_DOC_SHAS` 随 rev 8 归档更新）；对应 UT（R3-1 证据放置合法/非法 `case_static_invalid`、R3-2 缺失清理回读 `case_static_invalid` 与含只读回读通过、R3-3 judge 证据按项目目录解析/与 cwd 无关） | RE-1001-37（G1 通过 + baseline-v6 发布） | 单测覆盖 rev 8 新增校验与 judge 路径分支；`test:contract`/`check:generic` 通过；既有单测不回归；增量覆盖 ≥90%；AE-1975 第四轮仅补跑 seeded B1/B2/B4/B5（clean 4/4、A1、D-057 已 pass 保留不重做） | 0.5–1 天 | **L2**：跨 design/execute/judge + 契约归档 | Node；无浏览器 |
| **RE-1001-41（rev 9 后端修复与归档对齐）** | 按 rev 9 实现（D-114/D-115）：`src/judge/evidenceGate.ts`（写用例能力步骤 `data` 存在改为绑定步骤已执行〔`status ∈ {passed, failed}`，非 `blocked`；`readback.skipped=true` 视为跳过〕且 `readback`/`assertions` 非空非占位，不再要求 `passed`；`api` 判定与未执行/跳过/空观测判缺失不变）、`src/core/applyRunner.ts`（`expect_rejection` 失败时 `error.message`/assertion `actual` 区分失败原因，状态命中但 `body_contains` 未命中写明「HTTP 状态符合期望、响应体未包含 `<body_contains>`」并附响应体摘要/预览，2xx 接受分支写明实际状态；不改匹配语义与 `readback` 字段形状）、`src/judge/triage.ts`（`failed_steps[]` 增 `error`/assertions/`readback` 含 `expect_rejection` 判定与响应体预览）、`src/eval/collect.ts`（零账本 `entrySucceeded`/`computeWriteMetrics`：`completed=true` + 含 `expect_rejection` + `ledger_totals.writes === 0` + `post_cleanup_total >= 1` + 全部条目已执行且有有效观测，回读 `passed`/`failed` 不单独决定成功）、`docs/contracts/contract-v2/` + `MANIFEST.json`（rev 9 归档同步）、`tests/contract/contract-archive.test.ts`（`FROZEN_V2_DOC_SHAS` 随 rev 9 归档更新）；对应 UT | RE-1001-40（G1 通过 + baseline-v7 发布） | 单测覆盖 rev 9 全部分支（失败步骤 `data` 存在、阻塞/跳过/空观测仍缺失；`expect_rejection` 三类失败原因 message/actual 与响应体摘要；triage `failed_steps` 含 `readback`；零账本 wsr 执行+有效观测成功、`result=failed` 仍成功、blocked/skipped/空观测/空集合/`writes>0` 失败、`post_cleanup_passed` 公式不变）；`test:contract`/`check:generic` 通过；既有单测不回归；增量覆盖 ≥90%；AE-1975 第五轮仅补跑 seeded B4/B5（B1/B2 seeded、clean 4/4、A1、D-057 已通过证据保留不重做） | 0.5–1 天 | **L2**：跨 judge/execute/eval + 契约归档 | Node；无浏览器 |
| **P2-7 文档/收口支持（可并入 P2-1）** | `docs/`、README/CHANGELOG、契约索引/版本锚回填、db-change 归档同步 | P2-1..P2-6 | 文档与代码/契约一致；`test:contract`/`check:generic` 通过 | 0.25–0.5 天（仅文档/配置 L1；若含契约测试调整按 L2 并入 P2-1） | Node |

> 路由建议：G1 通过后先并行 P2-1、P2-2；P2-2 完成后 P2-3；P2-3 完成后 P2-4（P2-5 单测可与 P2-4 并行准备）；P2-4 后 P2-5/P2-6；最后收口。单需求在途 ≤4。所有任务单仓库 `aitest`，分支基于根分支 `agent/feature/ae-1877`，子任务 PR 目标根分支；增量覆盖率 ≥90%；不删/跳过既有 UT；注释按规范自检。
>
> **rev 8 路由（D-104/D-105/D-106）**：G1 通过后先由 **RE-1001-38**（后端修复）按 rev 8 实现 R3-1/R3-2/R3-3 + 契约归档 rev 8 同步 + UT；合并后 **AE-1975（P2-6 第四轮）** 仅补跑 seeded B1/B2/B4/B5（clean 4/4、A1、D-057 已 pass 保留不重做）；**AE-1976（P2-7 文档同步）** 按 rev 8 新口径同步；**RE-1001-39**（R3-4 登录态缓存跨任务污染；后端研发，backlog/unstaged）本轮不修，第四轮 seeded 补跑沿用既有隔离夹具并在证据披露，根收口前由拆解员决定提升或留作后续改进；**AE-1982** 保持 backlog 不并入。
>
> **rev 9 路由（D-114/D-115）**：G1 通过后先由 **RE-1001-41**（后端修复）按 rev 9 实现证据存在判定、零账本 wsr 口径、`expect_rejection` 失败报告与 triage 上下文 + 契约归档 rev 9 同步 + UT；合并后 **AE-1975（P2-6 第五轮）** 仅补跑 seeded B4/B5（B1/B2 seeded、clean 4/4、A1、D-057 已通过证据保留不重做）；**AE-1976（P2-7 文档同步）** 按 rev 9 新口径同步；**AE-1994（R3-4）** 与 **AE-1982** 保持 backlog 不并入；夹具按变体裁剪/用例级唯一 tag 为非阻塞后续优化建议。

### 15.15 S4 缺口（Q25/Q26/Q30/Q31/Q32）处置归属

| 缺口 | 归属 | 处置 |
|---|---|---|
| Q25/Q26（写用例无写能力调用、无编译器、`writePlanFor` 未注入、能力表不含项目能力） | 本任务（契约/设计）+ P2-2/P2-3/P2-4 实现 + P2-5/P2-6 取证 | contract-v2 §5.4.3；P2-2 能力表可见性；P2-3 编译器/执行；P2-4 生产注入与 cancel/resume；P2-5/P2-6 真实证据 |
| Q30（部分采纳：计划输入 `${secret:...}` 拒绝；值级脱敏留后续）；Q37（`idempotency_key`/`expect` 仍可渲染 secret） | P2-3 关闭 Q37；Q30 值级脱敏留后续（ backlog/G） | 编译器禁止能力步骤 `input`/`expect`/`idempotency_key` 含 `${secret:...}`；值级脱敏不在 P2 范围 |
| Q31（来源引用降级边界收紧） | 后续（G）；非 P2 阻塞 | 维持 S4 登记；不纳入 contract-v2 |
| Q32（登出只读守卫已知限制） | 已知限制（G）；不改只读守卫 | 维持 D-062 口径；写闭环用例不依赖登出点击 |
| Q5（局部脱敏字符串边界） | 后续评估；P2 清理回读沿用现有脱敏与拒绝逻辑（含 `***` 检测） | 不在 P2 改脱敏算法；夹具能力避免敏感回读值 |

### 15.16 替代方案与取舍

| 决策点 | 采用 | 备选 | 取舍理由 |
|---|---|---|---|
| 写用例表达 | 启用预留 `seed_data`/`cleanup_data` 作为能力步骤，复用 `CaseStep` + `capability_claims` | 新增顶层 `write_plan` 字段或新 `case@2` DSL | 不破坏 `case@1`/旧哈希/777 单测与 contract 常量测试；与 contract-v1 §5.4.1 “P2 启用 `seed_data`/`cleanup_data` + `data_prepare_cleanup`” 既有规划一致；避免第二套写用例格式 |
| 执行形态 | 整条写用例编译为一个 WritePlan，经 `applyRunner` 执行 | 混合只读步骤（浏览器）+ 写步骤两阶段执行 | 与既有 `taskExecutor` 写路由（`writePlanFor`→`runApplyPlan`）和账本/判定模型一致；混合执行需新 driver/证据合并且风险高；B1–B5 用能力回读可覆盖，DOM 级断言留后续 |
| 负向写断言（B1/B2/B5） | 写能力步骤 `expect_rejection` 参数 | 新动作 `expect_write_rejected` / 专用负向能力 | 复用 `seed_data` 与写授权/审计/突发清理；避免新增动作导致 contract-text 常量断言变化；显式枚举 4xx + 正文匹配可判定 |
| 取消后恢复 | `--resumable` 走既有 `BLOCKED`（`last_safe_state=EXECUTING`）+ `cancel.request.json` 协作式取消 | 新增 `CANCELLING` 状态 / 允许 `CANCELLED→EXECUTING` | 不改状态机枚举与 terminal 语义（既有测试与 schema 不变）；`CANCELLED` 仍不可恢复；取消在步骤边界执行保证单步原子/可清理；无需跨进程信号 |
| 能力可见性 | 项目 `capabilities/` 合并进 `capability.table@v1`（ID 直接引用） | 统一 `data_prepare_cleanup` 通用参数化断言/新能力命名空间 | 直接复用既有能力文件/写计划/授权/清理定义与 `loadCapabilities`；`seed_data` 仍受 `data_prepare_cleanup` 动作门控；命名冲突按加载错误处理 |
| 契约版本载体 | `contract-v2` 完整文档（= v1 + 增量）与归档 `docs/contracts/contract-v2/`；schema 单源 `schemas/v1/` | 只发增量补丁不合并正文 / 新建 `schemas/v2/` | 保持“唯一契约基线”可读完整；schema 继续单源，通过 v2 文档与测试指针切换；v1 归档只读留档 |
| 写审批哈希绑定 | 新增可选 `capability_hashes`（新审批必写） | 把能力文件哈希并入 `write_policy_hash` | 不改变既有 `write_policy_hash` 语义与旧审批；把能力定义变化显式绑定到审批，避免审批后换能力逻辑 |
| 错误码 | 不新增 ErrorCode/reason_code，全部复用现有码 | 新增 `write_plan_compile_failed`/`cancelled` 等 | 保持 errorRegistry/契约 §2.2/§8 与测试不变；现有 `case_static_invalid`/`capability_missing`/`write_*`/`blocked_irreversible`/`blocked_tool` 语义可覆盖；`expect_rejection` 失败归 `assertion_failed/step_failed` |

### 15.17 设计自检

- [x] 需求→实现点映射：R1–R6 全覆盖（§15.1/§15.4–§15.11）。
- [x] 影响范围到仓库/文件/类/方法：§15.3 模块表 + §15.6 时序 + §15.2 代码证据（`aitest@4a2831a:path:line`）。
- [x] 模块边界与前后端边界：单仓库纯 CLI；无前端任务；写执行层与编排层通过 `writePlanFor`/`cleanupPendingWrite` 钩子分离（§15.3/§15.6）。
- [x] 替代方案与取舍：§15.16。
- [x] 风险与未验证项：§15.13（含真实环境联调与 UI 断言边界）。
- [x] 兼容与回滚：§15.12 + `db-change.md` §9.4；旧用例 `case_hash` 不变；`CANCELLED` 终态不变。
- [x] 无未处置 TBD；四类冻结面（端点/DTO/错误码/鉴权）在 contract-v2 增量中均有明确值；错误码零新增。
- [x] rev 6（RE-1001-33）：D-088/D-089 裁决 1–4 已落 §15.2/§15.4/§15.5/§15.10/§15.13/§15.14；示例与正文句柄模板一致（`${<handle>.result.<path>}`）；能力文件模板作用域与用例句柄模板区分写明；实现差异登记 §15.13 并由 RE-1001-34 收敛；不升 contract-v3、不新增错误码、`db-change.md` 无变更。
- [x] G1 返工 Q60–Q62：§15.4 示例标注为目标写法并注明仓库 `examples/write-case.example.yaml:111,121,129` 旧简写随 RE-1001-34 同步；§15.14 RE-1001-34 范围补 `examples/write-case.example.yaml`、`tests/contract/contract-archive.test.ts` 冻结 SHA；§15.12 增 rev 6 校验收紧兼容/回滚行；§4.3/§15.5 相位归一覆盖任一非写阶段（`readonly`/`api_data`/`visual_a11y`）。
- [x] G1 返工 Q63/Q64（2026-12-27，D-099 选项 A）：Q64 已统一 `readback.request.status`/`readback.expect_rejection.status` 路径；Q63 已纠正 §15.2 `legacyAdapter` 代码事实并回填 D-099 处置结论（§15.2/§15.5 item 4/§15.13/§15.14）——维持单源映射、`legacyAdapter` 对齐共享映射、授权更新 `legacyAdapter.test.ts:314` 期望 `dom`→`data` 并补替代断言（PR 按 §一.6 登记）、`assert_json` 补入 `DATA_STEP_ACTIONS`、`legacy_import` 归一用例需重新导入；G1 复审通过（D-100）、RE-1001-36 合并（PR #24 / `321097e6`；D-101/D-102）。
- [x] rev 7（RE-1001-35）：D-096/D-097 已落 §4.3/§15.2/§15.5 item 3/4/§15.11/§15.12/§15.13/§15.14/§15.17——只读批次能力表达与动作字段边界（`capability`/`input`/`handle`/`expect_rejection`/`idempotency_key` 仅写用例能力步骤；只读动作禁带）；G4 动作必填字段前置校验（至少 `http_get` 需 `path`/`url`）与设计重试/收口；写用例能力步骤证据门禁 `api`/`data` 判定（`seed`/`query`/`cleanup`，跳过/缺状态/空回读仍缺失）；G4↔`evidenceGate` 单源动作→证据类型映射（`data` 绑定 `http_get`、`dom`/`file` 绑定能力步骤 → G4 `case_static_invalid`）；无未处置 TBD、零新增错误码、无 Schema 字段变更、不升 `contract-v3`、`db-change.md` 无变更保持 rev 4。
- [x] rev 9（RE-1001-40）：D-114/D-115 已落 §15.2（rev 9 代码事实 @2f023f42）/§15.4/§15.5 item 4/§15.9/§15.10/§15.11/§15.12/§15.13/§15.14/§15.17——写用例能力步骤 `data` 证据存在改为绑定步骤已执行且有有效观测（不再要求 `passed`）、`evidence_gate@1` 计数/公式与未执行/跳过/空观测判缺失不变；零账本 `write_success_rate` 成功口径（执行+有效观测、`ledger_totals.writes === 0`、回读 passed/failed 不单独决定）与 D-057/A1 clean 判据并列区分；`expect_rejection` 失败报告口径与 triage `failed_steps[]`（不新增 ErrorCode/reason_code）；共享 tag 非阻塞后续优化建议登记；无未处置 TBD、无 Schema 字段变更、不升 `contract-v3`、`db-change.md` 无变更保持 rev 4。
- [x] rev 8（RE-1001-37）：D-104/D-105/D-106 已落 §4.3/§15.2（rev 8 代码事实 @321097e6）/§15.5 item 3/4/§15.9/§15.10/§15.11/§15.12/§15.13/§15.14/§15.17——写用例证据放置（不得绑定任一 `expect_rejection` 之后主步骤；绑定 `expect_rejection` 自身/`cleanup.steps[]`/位于所有 `expect_rejection` 之前的主步骤）与 `cleanup.steps[]` 至少 1 条只读能力回读的 guidance 与 G4/`compileWriteCase` 校验（`case_static_invalid`，设计重试一次后 `BLOCKED/case_static_invalid`）；`evidence_gate@1` 公式与 §5.4.2 规则 1/7 不变、seeded/clean 均须 `evidence_completeness >= 0.95`；judge `EvidenceRef` 相对路径按项目目录解析澄清（R3-3）；R3-4 登记 backlog RE-1001-39；无未处置 TBD、零新增错误码、无 Schema 字段变更、不升 `contract-v3`、`db-change.md` 无变更保持 rev 4。
