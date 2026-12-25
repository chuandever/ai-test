# aitest v1 数据与工作区变更说明（db-change）

| 项 | 值 |
|---|---|
| 契约版本 | `contract-v1`（评审修订 1，r3；待 G1 复审） |
| 日期 | 2026-12-25（评审修订 1，r3） |
| 作者 | 契约与架构设计 |
| 适用 | 项目工作区（文件系统），无关系型数据库 |

**结论先行**

1. `aitest` **不使用数据库**（v0.6.0 即文件 + JSON/YAML/JSONL；保持零原生模块与 Windows 便携包）。本文件以"文件/目录 schema"替代 DDL，给出新增存储、迁移顺序、可重入回填、回滚、兼容窗口与锁/耗时评估。
2. v1 **不修改任何既有文件格式**：`project.yaml`（`aitest/project@1`）、`aitest/case@1` 语义、`case-confirmation@1`、`knowledge/<type>/*.json`、`iterations/<月>/runs/<run_id>/`、既有 CLI 产物全部保持。v1 只**新增**目录与文件（`aitest.yaml`、`inputs/`、`tasks/`、`knowledge/v1/`）。
3. 迁移为**惰性、可重入、零停机**：首次 `task start` 惰性创建 `aitest.yaml` 与 `tasks/`；旧知识库导入为显式可选命令 `aitest knowledge import-legacy`（按源文件哈希去重，不删除旧文件）。
4. 回滚安全：回滚到 v0.6.0 后新目录被忽略；**唯一注意点**：v1 确认的用例包含 v1 扩展字段，v0.6.0 的 `case_hash` 不复算这些字段，会因哈希不匹配拒绝执行（fail-safe，不会误跑）。回滚时把 v1 确认用例归档即可，旧用例与旧确认不受影响。
5. 无数据库锁风险；只有文件锁与原子写；迁移耗时与旧知识条目数线性相关（典型 < 1 秒），不阻塞既有命令。

---

## 1. 范围与现状

### 1.1 现有存储（v0.6.0，保持不变）

| 存储 | 位置 | 格式 | 证据 |
|---|---|---|---|
| 项目档案 | `<project>/project.yaml` | `aitest/project@1` | `aitest@v0.6.0:src/core/project.ts:25`、`:580` |
| 需求 | `<project>/requirements/<id>.yaml` | `aitest/requirement@1` | `src/core/requirements.ts:17` |
| 用例 | `cases/draft|confirmed/*.yaml` | `aitest/case@1` | `src/core/caseRunner.ts:874` |
| 确认记录 | `cases/confirmations/<id>.json` | `aitest/case-confirmation@1` | `src/core/caseWorkflow.ts:44`、`:611` |
| 知识库（旧） | `knowledge/<type>/<id>.json` + `index.json` | `KnowledgeEntry` | `src/core/kb.ts:26`、`:170` |
| 源码索引 | `sources/index/*.json` | `SourceIndex` | `src/indexer/indexer.ts:54` |
| 运行结果 | `iterations/<YYYY-MM>/runs/<run_id>/` | `result.json`/`report.md`/`audit.jsonl`/… | `src/core/report.ts:24` |
| 审计（全局） | `knowledge/audit/events.jsonl` | `AuditEvent` JSONL | `src/core/audit.ts:9` |
| 能力/配方/写计划 | `capabilities/`、`recipes/`、`plans` | YAML | `PROJECT_LAYOUT.md` §2 |

### 1.2 v1 新增存储总览

```text
<project>/
├── aitest.yaml                          # 新增：v1 配置（aitest/config@1）
├── inputs/<bundle_id>/                  # 新增：输入归一产物
│   ├── bundle.yaml                      #   InputBundle
│   └── materials/<material_id>.*        #   材料原文/抽取文本
├── tasks/<task_id>/                     # 新增：任务工作区（每任务独立）
│   ├── task.json                        #   aitest/task@1（状态/门禁/预算/审批）
│   ├── checkpoint.json                  #   断点与产物哈希
│   ├── input-bundle.yaml                #   归一后的 InputBundle
│   ├── system-model.json                #   aitest/system-model@1
│   ├── test-plan.yaml                   #   aitest/test-plan@1
│   ├── cases/draft/<case_id>.yaml       #   生成用例草稿（case@1 + v1 扩展）
│   ├── brain/calls/<request_id>.{request,response,meta}.json
│   ├── approvals/{plan,write}-<hash>.json
│   ├── validation/{report.json,coverage.json}
│   ├── runs/<run_id>/                   #   复用既有运行目录结构
│   ├── verdicts/<case_id>.json          #   aitest/verdict@1
│   ├── evidence/                        #   汇总证据（复用 evidence.pack）
│   └── delivery/                        #   固定五件套 + metrics.json
├── knowledge/v1/                        # 新增：轻量知识
│   ├── profile.yaml                     #   aitest/knowledge-profile@1
│   ├── map.json                         #   aitest/knowledge-map@1
│   ├── recipes/<recipe_id>.yaml         #   aitest/knowledge-recipe@1
│   ├── lessons.jsonl                    #   aitest/knowledge-lesson@1（每行一条）
│   ├── index.json                       #   aitest/knowledge-index@1
│   └── import-state.json                #   旧知识导入幂等状态（aitest/knowledge-import@1）
└── tasks/<task_id>/task.lock            # 任务锁（临时）
```

> 新增目录均按需（lazy）创建；旧命令不读取它们，因此未运行 v1 的项目零变化。

---

## 2. 新增存储 Schema（DDL 等价物）

### 2.1 `aitest.yaml`（`aitest/config@1`）

- 创建方式：首次 `task start` 时若不存在则写入默认配置；已存在则校验 `schema` 与字段。
- 唯一键：整个文件（单项目一份）。
- 字段约束：见 `api-contract.md` §7；`brain.token_ref` 仅 `env:`/`file:`；未知字段保留并警告。
- 索引：无。

### 2.2 `tasks/<task_id>/`（`aitest/task@1`）

| 文件 | 写入时机 | 原子性 | 说明 |
|---|---|---|---|
| `task.json` | 每次状态迁移/门禁/预算变化 | 临时文件 + rename | 唯一状态事实源 |
| `checkpoint.json` | 每阶段结束 + 每用例结束 | 临时文件 + rename | 记录 `last_safe_state` 与产物 `sha256` |
| `input-bundle.yaml` | `INTAKEN` | 原子写 | 归一后输入 |
| `system-model.json` | `MODEL_READY` | 原子写 | 模型快照 |
| `test-plan.yaml` | `PLAN_READY` | 原子写 | 计划 |
| `cases/draft/*.yaml` | `DESIGNING` | 原子写 | 用例草稿；确认时由既有 `confirmCase` 处理：`draft` 用例移入、`standalone` 用例复制到 `cases/confirmed/`（`caseWorkflow.ts:655-660`，Q21） |
| `brain/calls/*` | 每次 Brain 调用 | 追加/原子写 | 请求/响应/元数据（脱敏）；不参与状态机重放 |
| `approvals/*.json` | `task confirm` | 原子写 | `aitest/plan-approval@1`、`aitest/write-approval@1` |
| `validation/*` | `VALIDATING` | 原子写 | 静态校验与覆盖映射 |
| `runs/<run_id>/` | `EXECUTING` | 沿用既有 | 复用 `writeRunArtifacts` 目录结构 |
| `verdicts/<case_id>.json` | `JUDGING` | 原子写 | `aitest/verdict@1`；人工改判写新版本并保留历史 |
| `evidence/` | `JUDGING`/`DELIVERING` | 沿用 `packEvidence` | 汇总证据与 MANIFEST |
| `delivery/*` | `DELIVERING` | 原子写 | 五件套 + `metrics.json` |

索引：任务列表 `aitest task list` 扫描 `tasks/*/task.json`（按 `created_at` + `task_id` 排序分页）；任务数量为百级以内，无需独立索引文件；若后续增长可加 `tasks/index.json`（`aitest/task-index@1`），非 v1 必需。

### 2.3 `knowledge/v1/`（轻量知识）

| 文件 | Schema | 唯一键 | 写入策略 |
|---|---|---|---|
| `profile.yaml` | `aitest/knowledge-profile@1` | 单文件 | 原子写；人工可改；版本/验证时间必填 |
| `map.json` | `aitest/knowledge-map@1` | 单文件 | 原子写；`pages[]` 以 `page_id` 唯一；`stale` 标记 |
| `recipes/<recipe_id>.yaml` | `aitest/knowledge-recipe@1` | `recipe_id` = 文件名（`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`） | 原子写；版本递增 |
| `lessons.jsonl` | `aitest/knowledge-lesson@1` | `lesson_id` 唯一 | 追加写 + 压缩重写（见 §2.3.1）；`status=stale/retracted` 不删除 |
| `index.json` | `aitest/knowledge-index@1` | 单文件 | 由上述文件重建；可原子覆盖 |
| `import-state.json` | `aitest/knowledge-import@1` | 单文件 | 记录旧知识源文件哈希与导入结果 |

#### 2.3.1 `lessons.jsonl` 追加与重写

- **约定**：`lessons.jsonl` 始终每 `lesson_id` 仅一行当前版本（不追加多版本行）；更新时通过临时文件重写（读取全部行 → 替换 → rename），文件规模目标 ≤ 500 行 / ≤ 1 MB；超过阈值时按 `updated_at` 归档旧条目到 `lessons-archive.jsonl`（不删除）。并发由知识写锁串行化。（Q21 清理自问句）
- 可选替代：`lessons/<lesson_id>.yaml` 分文件（P3 实现时若需要可切换，但 v1 契约以 `lessons.jsonl` 为准）。

### 2.4 `inputs/<bundle_id>/`

- `bundle.yaml`：InputBundle 快照（与任务内 `input-bundle.yaml` 相同，用于跨任务复用同一 bundle）。
- `materials/<material_id>.*`：材料原文或抽取文本；`source.sha256` 记录原文件哈希。
- 不覆盖已有内容：bundle_id 基于内容哈希+时间生成；重复 `task start` 用新 `bundle_id` 或复用（`--bundle` 指向已有 bundle 时只读复用）。

### 2.5 审批记录（`approvals/`）

| 文件/格式 | Schema | 字段 |
|---|---|---|
| `plan-<hash8>.json` | `aitest/plan-approval@1`（`schemas/v1/plan-approval.schema.json`） | `schema`, `task_id`, `plan_id`, `plan_hash`, `approved_by`, `approved_at`, `scope: "plan"`, `note?` |
| `write-<hash8>.json` | `aitest/write-approval@1`（`schemas/v1/write-approval.schema.json`） | `schema`, `task_id`, `capability_ids[]`, `scopes[]`, `environment`, `approval_ref`, `approved_by`, `approved_at`, `irreversible: boolean`, `write_policy_hash`, `note?` |

> 两处审批 DTO 与 CLI 参数映射唯一口径见 `api-contract.md` §6.4（Q8）；`write-approval` 的 `capability_ids/scopes/environment/approval_ref/irreversible/write_policy_hash` 由 `task confirm --scope write` 按所选写用例/测试点与生效 `write_policy` 生成，审批与策略哈希绑定，策略变化后旧审批失效。

- 审批与产物哈希绑定（`plan_hash` 绑定 `test-plan.yaml`，`write_policy_hash` 绑定生效 `write_policy`）；产物或策略变化后旧审批失效（门禁重新检查哈希 → `CONFIG/confirmation_hash_mismatch`）。
- 不可覆盖历史：同一 `hash8` 已存在则拒绝重复写入并返回已有记录（幂等）。

### 2.6 审计（沿用并扩展）

- 既有全局审计 `knowledge/audit/events.jsonl` 与运行内 `audit.jsonl` 保持不变。
- v1 审计事件通过既有 `AuditEvent.kind` 扩展新值：`task`、`brain`、`knowledge`、`confirm`、`verdict`；`effect` 沿用 `read|write|session|metadata`；字段均向后兼容（新增可选字段）。
- Brain 调用审计：`kind=brain`，记录 `request_id`、`task`、`prompt_version`、`model`、`backend`、`context_hash`、`status`、`tokens`、`latency_ms`、`validation_errors_count`；不记录凭据/明文敏感值。

---

## 3. 迁移脚本与执行顺序

### 3.1 迁移原则

- **幂等可重入**：重复执行结果一致；按内容哈希/存在性判定；失败可安全重试。
- **零停机**：不修改旧文件、不需要停服务；迁移只新增文件；旧命令对新增文件无感。
- **可观测**：迁移输出报告（创建/跳过/失败清单）；`--dry-run` 可预演。
- **失败安全**：任何单文件失败不影响旧项目可用；记录错误并继续或按需中止。

### 3.2 迁移入口

| 入口 | 触发方式 | 行为 |
|---|---|---|
| M1 工作区惰性初始化 | 首次 `aitest task start`（自动） | 创建 `aitest.yaml`（若缺）、`tasks/`、`inputs/`、`knowledge/v1/`（按需）；校验 schema；不写 `project.yaml` |
| M2 旧知识导入 | `aitest knowledge import-legacy [--dry-run]`（手动/显式） | 读取 `knowledge/<type>/*.json` 与 `knowledge/index.json`，映射为 `profile/map/recipes/lessons` 候选；写入 `knowledge/v1` 与 `import-state.json` |
| M3 存量用例兼容 | 无需迁移 | v0.6.0 用例可直接执行；v1 生成用例落 `tasks/<id>/cases/draft`，确认由既有 `confirmCase` 复制到 `cases/confirmed` |
| M4 版本号升级 | 代码发版 | `package.json` / `version.ts` 同步 1.0.0；无数据变更 |

### 3.3 M1 工作区惰性初始化（伪代码）

```ts
// 幂等：已存在且合法则跳过；不覆盖用户配置
function ensureWorkspaceV1(projectDir: string, defaults: ConfigV1): MigrationReport {
  const report = { created: [] as string[], skipped: [] as string[], errors: [] as string[] };
  const configFile = path.join(projectDir, 'aitest.yaml');
  if (!exists(configFile)) writeAtomic(configFile, defaults);           // 默认配置
  else validateConfigV1(readYaml(configFile));                          // 非法则报错，不自动覆盖
  for (const dir of ['inputs', 'tasks', 'knowledge/v1', 'knowledge/v1/recipes']) ensureDir(dir);
  // 不修改 project.yaml、不建 tables、不重写任何既有文件
  return report;
}
```

- 执行顺序：加载/校验 `project.yaml`（既有 `loadProject`）→ 检查 `aitest.yaml` → 创建目录 → 更新 `checkpoint` 前的任务目录。
- 失败回滚：仅删除本次新建的 `aitest.yaml`（若由本次创建）与空目录；不触碰既有文件。

### 3.4 M2 旧知识导入（幂等回填）

映射规则（`knowledge/<type>/<id>.json` → `knowledge/v1/`）：

| 旧条目 `type` | 映射目标 | 规则 |
|---|---|---|
| `page` | `map.pages[]` + `map.nav_graph`（若 `details` 含导航信息） | 保留原 `id` 为 `legacy_ref`；生成 `PageIdentityCard` 所需字段；缺失字段标 `confidence=low`；不覆盖已有同 `page_id` 的 v1 记录（冲突进 `map.stale.reasons`） |
| `action` / `recipe`（`recipes/navigation.yaml`） | `recipes/<id>.yaml`（`kind=navigation`） | 旧 `navigation.yaml` 转为 `aitest/knowledge-recipe@1`（`version=1`，`source=legacy`） |
| `rule` / `permission` / `state` / `entity` | `lessons.jsonl`（候选，`confidence` 取原值，`status=active` 但 `validity.verify_on_use=true`）或 `profile.conventions` | 不伪装成 v1 系统模型；仅作为经验提示 |
| `gap` | `lessons.jsonl`（`status=active`，标记 `legacy_gap`） | 保留为经验，不自动关闭 |
| `knowledge/index.json` | 不直接导入 | 由导入后重建 `knowledge/v1/index.json` |

幂等状态文件 `knowledge/v1/import-state.json`：

```json
{
  "schema": "aitest/knowledge-import@1",
  "updated_at": "2026-12-25T00:00:00.000Z",
  "sources": [
    { "path": "knowledge/pages/page-x.json", "sha256": "...", "imported_at": "...", "target": "knowledge/v1/map.json", "result": "imported|skipped|updated|error", "error": null }
  ]
}
```

- 去重键：`(path, sha256)`；源文件未变 → 跳过；变化 → 更新对应 v1 条目（保留 v1 已有用户修改？**策略**：v1 已存在且被人工修改（`updated_at > source imported_at`）时默认不覆盖，记录 `skipped_conflict`，需 `--force`）；旧文件永不删除。
- 可重入：中途失败重跑按 `import-state.json` 跳过已完成项；损坏源文件记录错误并继续。
- 执行顺序：`--dry-run`（只报告计划）→ 读取全部旧条目 → 写 `map.json`/`recipes`/`lessons`（各自原子写）→ 重建 `index.json` → 写 `import-state.json`。

### 3.5 建议执行顺序（发版/升级 Runbook）

1. 部署 v1 代码（tag `v1.0.0`），跑 `npm run build && npm test`（777 + v1 测试全绿）；
2. 对现有项目执行 `aitest project validate`（确认基线未被破坏）与 `aitest brain check`（配置/连通性）；
3. 选做：`aitest knowledge import-legacy --dry-run` 查看导入计划；确认后 `aitest knowledge import-legacy`；
4. 新建任务：`aitest task start --bundle <bundle.yaml> [--dry-run]`；首次自动完成 M1；
5. 验收：检查 `tasks/<id>/task.json`、`delivery/` 五件套与 `metrics.json`；执行 `eval run`（若已接 P0-2）。
6. 无需数据回填批次、无需停用旧命令。

---

## 4. 回滚

### 4.1 回滚步骤（v1 → v0.6.0）

| 步骤 | 操作 | 影响 |
|---|---|---|
| R1 | 切回代码 tag `v0.6.0`（或回退发布） | 旧 CLI/测试恢复；v1 新目录被忽略 |
| R2 | （可选）归档 v1 确认用例：把由 v1 确认、包含 v1 扩展字段的 `cases/confirmed/<id>.yaml` 移出或改名，并同步移除对应 v1 `cases/confirmations/<id>.json`（或移入 `cases/confirmations/archive/`） | 避免 v0.6.0 执行到 v1 用例时因 `case_hash` 不匹配被拒（见 §4.2） |
| R3 | （可选）保留或移走 `knowledge/v1/`、`tasks/`、`inputs/`、`aitest.yaml` | 旧版本不读取；保留便于再次升级；删除不影响旧功能 |
| R4 | 确认 `project.yaml`、旧 `knowledge/`、旧用例与旧确认未被修改（哈希核对） | 无数据丢失 |

- **回滚不修改 `project.yaml`**：v1 全程不写该文件（除既有命令自身行为外），因此旧版本加载无兼容问题。
- **任务产物**：`tasks/` 保留为审计留档；回滚后不再推进，已在执行中的任务按 `CANCELLED` 收口并确保写清理账本执行完毕。

### 4.2 兼容窗口与 fail-safe 说明

| 方向 | 行为 |
|---|---|
| v0.6.0 读取 v1 工作区 | 忽略 `aitest.yaml`、`tasks/`、`inputs/`、`knowledge/v1/`；旧命令正常工作 |
| v0.6.0 遇到 v1 生成用例（含 v1 扩展字段） | YAML 解析器接受 `schema: aitest/case@1`，但 `parseCaseDefinition` 丢弃 v1 顶层字段，`caseDefinitionHash` 与 v1 确认记录中的 `case_hash` 不一致 → `verifyRunGate`/确认校验拒绝（**安全失败，不会误执行**）；处理：归档该用例/确认（R2）或重新在 v0.6.0 确认 |
| v1 读取 v0.6.0 工作区 | 全兼容：旧用例可直接执行；旧知识只读/可选导入；旧运行结果直接可读 |
| 兼容窗口 | v1 上线后建议旧项目**只读旧数据、写入走 v1**；首个 v1 确认用例之后，回滚需执行 R2 归档；窗口长度建议 1 个迭代或在确认无 v1 用例产出后关闭 |

### 4.3 回滚风险

| 风险 | 说明 | 缓解 |
|---|---|---|
| v1 已写入目标系统数据 | 写操作残留 | 写操作在授权沙箱执行并带清理账本；回滚前先执行/确认清理完成；残留清单在 `task.json`/审计 |
| v1 确认用例被旧版本拒绝 | 用例不可执行 | 安全失败而非误跑；按 R2 归档；不影响旧用例 |
| 知识 v1 与新任务不一致 | 回退后知识 v1 闲置 | 旧知识库未删除；可重新导入 |

---

## 5. 兼容性与兼容窗口汇总

| 存储 | v0.6.0 可读 | v1 可读 | 迁移要求 | 回滚要求 |
|---|---|---|---|---|
| `project.yaml` (`project@1`) | 是 | 是 | 不改 | 无 |
| `aitest.yaml` (`config@1`) | 忽略 | 是 | 惰性创建 | 可保留/删除 |
| `aitest/case@1`（旧用例） | 是 | 是 | 无 | 无 |
| `aitest/case@1` + v1 扩展 | 解析可读、确认哈希拒绝 | 是 | 无需改写旧用例 | 归档 v1 确认用例/确认记录 |
| `cases/confirmations/*.json`（旧） | 是 | 是 | 无 | 无 |
| `cases/confirmations/*.json`（v1） | 哈希不匹配（安全拒绝） | 是 | 由 v1 写出 | 归档 |
| `knowledge/<type>/*`（旧） | 是 | 是（只读/导入源） | 可选导入 v1 | 无 |
| `knowledge/v1/*` | 忽略 | 是 | 惰性/导入 | 可保留/删除 |
| `tasks/*` | 忽略 | 是 | 惰性创建 | 归档保留 |
| `runs/*`（旧） | 是 | 是 | 无 | 无 |
| `iterations/*/runs/*`（旧） | 是 | 是 | 无 | 无 |
| 审计 `events.jsonl` | 可读（未知 kind 忽略） | 是 | 追加新 kind | 无 |

---

## 6. 锁、耗时与容量评估

### 6.1 锁

| 锁 | 实现 | 范围 | 粒度 | 冲突处理 |
|---|---|---|---|---|
| 项目写锁 | 复用 `aitest@v0.6.0:src/core/lock.ts:49`（`acquireWriteLock`） | 写计划/写用例执行 | 项目级 | 已有行为：拒绝并发写（`BLOCKED`），带 PID/时间便于诊断 |
| 任务锁 | `tasks/<task_id>/task.lock`（`O_EXCL` + PID + 时间戳） | `task start/resume/confirm/cancel` | 任务级 | 并发调用拒绝 `BLOCKED/task_locked`；陈旧锁（PID 不存在或超 24h）可清理，需 `--force` 或自动校验 PID |
| 知识写锁 | 复用/封装项目写锁或独立 `knowledge/v1/.write.lock` | `knowledge import/verify/update`、任务沉淀知识 | 项目级 | 短持有；写失败回滚临时文件 |
| 任务列表/状态 | 无锁（读 `task.json`，原子写保证不读半截） | 只读 | — | — |

- 无数据库锁、无长事务；所有写文件使用"临时文件 + rename"原子替换；锁持有时间仅覆盖关键写操作，不覆盖 Brain/浏览器等待。
- 死锁风险：低（锁顺序固定：任务锁 → 项目写锁 → 知识写锁；不允许反向获取）；超时自动释放/校验 PID。

### 6.2 耗时评估

| 操作 | 复杂度 | 预计耗时 | 备注 |
|---|---|---|---|
| M1 惰性初始化 | O(目录数) | < 50 ms | 仅建目录/写默认配置 |
| M2 旧知识导入 | O(旧知识条目数) | 100 条 < 0.5 s；1000 条 < 3 s | 单文件读写 + 哈希；失败按项记录 |
| 任务状态读写 | O(1) | < 10 ms | 原子写 |
| 任务列表 | O(任务数) | 100 任务 < 100 ms | 每任务读 `task.json` |
| `lessons.jsonl` 重写 | O(行数) | 500 行 < 20 ms | 超阈值归档 |
| 任务执行 | 由探索/浏览器/用例决定 | 分钟级 | 受 `max_seconds_per_task` 约束 |
| 证据打包 | O(证据文件大小) | 取决于截图/下载 | 复用 `packEvidence`；已有大小/文件数处理 |

### 6.3 容量与保留

| 数据 | 增长 | 上限/保留策略 |
|---|---|---|
| `tasks/<task_id>/` | 每任务一份（含证据/截图/Brain 调用记录） | 建议默认保留最近 N 个任务；P3 实现 `aitest task prune`（不在 v1 强制）；`delivery/` 与 `verdicts/` 优先保留 |
| `brain/calls/` | 每调用 3 文件 | 可配置只保留元数据/摘要（`brain.retain_calls: full|meta`），默认 `full`（脱敏） |
| `knowledge/v1/lessons.jsonl` | 每次任务少量 | ≤500 行/1MB 后归档；`index.json` 控制在数十 KB |
| `inputs/` | 每 bundle 一份 | 可按 `bundle_id` 引用复用；不清空 |
| 旧 `knowledge/<type>/` | 不变 | v1 不写入、不删除 |
| 磁盘风险 | 截图/下载/证据较大 | 证据包扫描与导出沿用既有 `exportFiles`/`evidence` 限制；任务预算限制页面/用例数；报告记录体积 |

---

## 7. 回填（Backfill）汇总

| 回填项 | 是否必需 | 方式 | 可重入 | 失败处理 |
|---|---|---|---|---|
| `aitest.yaml` 默认配置 | 否（惰性） | 首次 `task start` 检查并写默认 | 是（存在则跳过/校验） | 报错不覆盖用户配置 |
| `knowledge/v1/map.json` 从旧 `page` 条目 | 否（显式） | `knowledge import-legacy` | 是（源哈希去重） | 单条失败记入 `import-state.json`，继续 |
| `knowledge/v1/recipes/*` 从旧 `recipes/navigation.yaml`/`action` | 否（显式） | 同上 | 是 | 同上；不覆盖用户修改（除非 `--force`） |
| `knowledge/v1/lessons.jsonl` 从旧 `rule/permission/state/entity/gap` | 否（显式） | 同上 | 是 | 同上 |
| `knowledge/v1/index.json` | 否 | 导入/写入后重建 | 是 | 失败可由源文件重建 |
| 旧用例 → v1 | 否 | 不改写；执行时按 `case@1` 兼容 | — | — |
| 既有运行结果/审计 | 否 | 不动；只读兼容 | — | — |

---

## 8. 验收与取证

| 检查 | 命令/方式 | 通过标准 |
|---|---|---|
| 既有项目零改动 | 对比升级前后 `project.yaml`、`knowledge/<type>/`、`cases/confirmed/`（旧）哈希 | 无变化 |
| M1 幂等 | 连续两次 `task start --dry-run` / 删除新建文件重试 | 第二次不重复创建/不覆盖；`created`/`skipped` 正确 |
| M2 幂等 | `knowledge import-legacy` 连续两次；修改源文件一次再跑 | 第二次全部 skipped；源变更仅更新对应项；损坏源不阻塞其余 |
| 回滚 | 在测试项目执行 v1 后切回 v0.6.0 跑旧单测与旧命令 | 旧测试 777 全绿；旧命令可用；v1 确认用例按预期安全拒绝；R2 后无影响 |
| 锁 | 并发两个任务写同一项目/同一任务 resume | 一个成功、一个得到 `BLOCKED/task_locked` 或写锁拒绝；无半写文件 |
| 容量 | 生成 100 条 lessons / 50 个任务 | `lessons.jsonl` 重写在 20ms 级；任务列表 < 200ms；无损坏 JSON |
