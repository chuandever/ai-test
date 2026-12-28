# aitest 契约归档索引与版本锚

> 契约语义权威源按版本归档在 `docs/contracts/`；Schema 与示例以仓库根 `schemas/v1/` 与 `examples/` 为唯一源，归档目录不复制第二份。

## 1. 现行契约：contract-v2（baseline-v7）

| 项 | 值 |
|---|---|
| 现行基线 | baseline-v7（2026-12-27 发布，决策台账 D-117） |
| 契约版本 | `contract-v2` rev 9（D-066 首次冻结；rev 5 / D-079、rev 6 / D-092、rev 7 / D-100、rev 8 / D-108、rev 9 / D-117；不升 `contract-v3`） |
| 生效时间 | 2026-12-27（baseline-v7 / D-117） |
| 归档路径 | `docs/contracts/contract-v2/` |
| 归档清单 | `docs/contracts/contract-v2/MANIFEST.json`（逐文件 SHA-256 与字节数） |
| 规模 | 24 个 Schema（`schemas/v1/*.schema.json`）与 23 个契约示例（`examples/`） |
| 校验 | `npm run test:contract`（归档清单一致性、冻结 SHA、24 Schema / 23 示例计数、契约文本静态约束）与 `npm run check:generic` |

### 1.1 冻结稿 SHA-256（D-117 发布态）

| 文档 | doc id | 发布 doc rev | 发布 SHA-256 |
|---|---|---|---|
| `api-contract.md` | `15e1b1f5-ac3c-4a5f-8040-69108f6b1feb` | 18 | `bc8f62f45320154259052e0df32f58a2b43bb03ffe07ed16d7a3f9cc62fe17e5` |
| `design.md` | `28e539c7-d731-4c64-ad1d-e48357e8290d` | 20 | `946d050810396eacda52b9ed519c9bbbcdcc534468729cfe29face205af81320` |
| `db-change.md` | `4e62817d-6035-4312-bd67-05c7bb6ac0ea` | 5 | `b2668a9d4280d41508c874e72de02180b8e42354976d2deef7cd37d1f5cd39e0` |
| `README.md` | `6aa39c9d-7d61-403e-a1ef-2cb633b15043` | 18 | `9dd7373a94a99c177b66daff079da42ace89bcdd341980ae92ffaaf2cf64988f` |

### 1.2 文档收口元数据刷新（RE-1001-29，2026-12-28）

- 状态元数据从草案态（rev 9 草案 / 待 G1 复审 / baseline-v7 待发布）刷新为发布态，并同步修正 README §1 文档落位、§2.3 修订索引与 §9.4 自检勾选；`db-change.md` §9.4/§9.6 的 rev 9 口径措辞与 `api-contract.md` §6.10、`design.md` §15.10 对齐（失败步骤 `data` 证据存在判定、零账本 `write_success_rate` 成功口径、`expect_rejection` 失败报告与 triage 上下文）。契约语义、Schema 与示例未变更。
- 刷新后 workspace 契约文档为 api rev 23 / design rev 22 / db-change rev 9 / README rev 20；仓库归档与 workspace 逐字节一致，SHA-256 与 `MANIFEST.json`、`tests/contract/contract-archive.test.ts` 冻结常量同步：

| 文档 | 收口后 doc rev | 收口后 SHA-256 |
|---|---|---|
| `api-contract.md` | 23 | `d55543ae606cf76b61a2707f284f1c0f6143a1bb33f3d7090bcadfeaa26ceee1` |
| `design.md` | 22 | `91852fd42b86df6d6ddfc8f1e1035b650d5ba3cb64894e3e8d07d5cc9dae77fa` |
| `db-change.md` | 9 | `6ccee22c1875f743f5ecc77a165ab68753668a450eb222869e81d408e187bf7e` |
| `README.md` | 20 | `3c61141405e7ca8259777ac14405c4ed365680d0c3aa056578ae067bca7cbd91` |

- 历史发布锚保留：D-117 发布态 doc rev 与 SHA-256 见 §1.1，并记录在 `MANIFEST.json` 的 `baseline_published`。
- 复审返工（Q1/Q2）：`api-contract.md` §11.1 rev 9 自检末项已勾选并回填发布事实（G1 pass / D-117 / PR #26 `7a9f46f9`，D-120/D-121），`README.md` §2.3 rev 8 索引标题改为「baseline-v6 已由 D-108 发布」；同步后 api-contract rev 23、README rev 20，`MANIFEST.json` 与冻结常量已更新。

## 2. contract-v1 只读留档

| 项 | 值 |
|---|---|
| 状态 | 已冻结（D-012，2026-12-25）；只读留档，不再作为语义权威 |
| 归档路径 | `docs/contracts/contract-v1/` |
| 内容 | `api-contract.md`（rev 7）、`design.md`（rev 5）、`db-change.md`、`external-dependencies.md`、`README.md`、`MANIFEST.json` |
| 兼容 | contract-v2 未涉及条款沿用 contract-v1 语义；旧用例 `case_hash` 与只读语义不变 |

## 3. 版本与口径记录

### 3.1 Q51：两类契约版本按用途使用

- Brain 适配器协议与 HTTP 头版本：`BrainBackendInfo.contract_version = 'contract-v1'`（contract-v2 §4.1）、请求头 `X-Aitest-Contract: contract-v1`（§4.5）；Brain 请求/响应 DTO 在 contract-v2 未变。
- 仓库契约版本与任务版本：`CONTRACT_VERSION = 'contract-v2'`（§0.3）、`task.json.version.contract_version = 'contract-v2'`、`aitest brain check --json` 输出 `contract-v2`。
- 两类版本各按用途使用，不互相替代；不改冻结语义。

### 3.2 Q52：冻结锚与草案态原文

- 冻结以 D-066 的 doc id + revision + SHA-256 为准；contract-v1 归档与变更记录中的历史草案态原文保持原样，不修改其冻结字节。
- contract-v2 rev 9 的发布态锚见 §1.1；收口刷新只触及状态元数据（§1.2），语义以冻结发布稿为准。

### 3.3 Q58：`tool_build.artifact_sha256` 口径

- `tool_build.artifact_sha256` 是入口产物 `dist/cli.js` 的 SHA-256，由 `scripts/write-build-info.mjs` 在 `npm run build` 时与 `git_commit` 一起写入 `dist/build-info.json`；不是 `dist/` 全量产物清单摘要。
- 解析顺序：环境变量 `AITEST_BUILD_COMMIT` / `AITEST_BUILD_ARTIFACT_SHA256` → `dist/build-info.json` → git HEAD / `dist/cli.js` sha256；取不到时如实写 `unknown` / `source=none`，不伪造。

### 3.4 D-072：Brain 桥接超时与输出上限

- S5 独立复跑使用桥接环境变量 `AITEST_BRAIN_TIMEOUT_MS=900000`、`AITEST_BRAIN_MAX_TOKENS=131072/65536`，高于默认 `32768`，与 `aitest.yaml` 的 `brain.timeout_ms: 900000` 一致；仓库默认配置未改。
- 推荐复跑配置：`brain.timeout_ms: 900000`，并按模型输出规模设置 `AITEST_BRAIN_MAX_TOKENS`（设计输出建议不低于 65536），避免思考模型输出触达上限被截断。

### 3.5 Q76：P2 证据归档说明

- A1 写闭环五件套与 D-057 的 `04-evidence-pack` 实体未打入归档 zip，归档以 `delivery-report.json` 中记录的 `evidence_pack` sha256 引用为准。
- 第五轮 `commands.md` 的「closures 7/7、8/8」为归档文字偏差，判定以评估报告 `write_closures_total=8` / `write_closures_succeeded=8` 为准。
- 各轮证据包（round1–round5）保留不删；分轮采集基线见 `docs/iteration/2026-12-27-p2-closure.md`。

## 4. db-change §9 实现落位核对

| 存储 / 文件 | 实现位置 | 核对结论 |
|---|---|---|
| `tasks/<id>/write-plans/<case_id>.yaml` 与 `manifest.json`（`aitest/write-plans@1`） | `src/execute/writePlanRuntime.ts:222`、`:248`；`task.json.artifacts.write_plans_dir` 写入 `src/orchestrator/engine.ts:1743`、`:3208-3210` | 与 db-change §9.3 一致 |
| `tasks/<id>/cleanup-ledger.json`（`aitest/cleanup-ledger@1`） | `src/execute/writePlanRuntime.ts:421-423`；`src/orchestrator/taskStore.ts:270` | 与 db-change §9.3 一致 |
| `tasks/<id>/write-closure.json`（`aitest/write-closure@1`） | `src/execute/writePlanRuntime.ts:425-427`；`src/orchestrator/engine.ts:1739`、`:1755`、`:3207` | 与 db-change §9.3 一致 |
| `tasks/<id>/cancel.request.json`（`aitest/cancel-request@1`） | `src/orchestrator/cancelRequest.ts:14` | 与 db-change §9.3 一致 |
| `tasks/<id>/approvals/write-<hash8>.json`（`aitest/write-approval@1`） | `src/orchestrator/approvals.ts:75`、`:728` | 与 db-change §9.3 一致 |
| `task.json` 的 `cleanup` / `cancellation` / `artifacts` | `src/orchestrator/engine.ts:1756`、`:1770`、`:1972`、`:2291`、`:3207-3221`、`:3244`、`:3272` | 与 db-change §9.1/§9.3 一致 |

- 结论：实现落位与 db-change rev 4 §9 一致；无 Schema 字段变更（24 Schema / 23 示例不变），无数据迁移与回填。
