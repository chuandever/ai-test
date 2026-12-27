# aitest contract-v2 · 索引、变更清单与实现任务卡（rev 8）

| 项 | 值 |
|---|---|
| 任务 | RE-1001-21（AE-1936）P2 契约与架构设计：任务级写用例编译与写阶段清理/恢复口径（Q25/Q26）；RE-1001-33（AE-1983）P2-6 取证缺陷口径修订（contract-v2 rev 6 / baseline-v4，D-092 已发布）；RE-1001-35（AE-1985）P2-6 二轮取证契约修订（contract-v2 rev 7 / baseline-v5，D-096/D-097，D-100 已发布）；RE-1001-37（AE-1992）P2-6 三轮取证契约修订（contract-v2 rev 8 / baseline-v6 待发布，D-104/D-105/D-106） |
| 依据 | 根 AE-1877 / RE-1001 baseline-v2（D-062、D-063）+ baseline-v3（D-079，2026-12-27）+ baseline-v4（D-088/D-089/D-090，2026-12-27，D-092 发布）+ baseline-v5（D-096/D-097/D-099/D-100，2026-12-27，D-100 已发布；AE-1975 round2 证据包 sha256 `c5f22ba338c559e68f2ab2df094a47669607e0c3b5315d0e0510e03364824964`）+ baseline-v6 依据（D-104/D-105/D-106，2026-12-27，待拆解员发布；AE-1975 round3 证据包 sha256 `ddc8c648bd5699894df20416df8786e10fb67fd3f9a3084d591a6db986a2e41a`）；`contract-v1`（`api-contract.md` rev 7，D-012 冻结） |
| 契约版本 | `contract-v2` rev 8 草案（现行生效基线为 rev 7 / baseline-v5 / D-100；2026-12-26 G1 通过并冻结，D-066；2026-12-27 rev 5 / baseline-v3 / D-079、rev 6 / baseline-v4 / D-088/D-089、rev 7 / baseline-v5 / D-096/D-097/D-099/D-100、rev 8 / baseline-v6 待发布 / D-104/D-105/D-106 修订，见 §2.3）；**不升 `contract-v3`** |
| 源码基线 | `github.com/chuandever/ai-test` `agent/feature/ae-1921` @ `4a2831a182ed4190935e8d8f02d302f7aa2a02cf`（PR #16，D-063）；rev 6 实核基线 `agent/feature/ae-1877` @ `d3ab500f95bcaae11ca30dc832f0a6dd0bd55f1f`（PR #22，D-087）；rev 7 实核基线 `agent/feature/ae-1877` @ `7b80f391fa726c72db34d875dd44e97819fec444`（PR #23 合并，D-094）；rev 8 实核基线 `agent/feature/ae-1877` @ `321097e60587fdc358c76f859071895e52bf8909`（PR #24 合并，D-102） |
| 适配卡 / 手册 | 适配卡 v2（doc `9e51696d-374a-49c5-92b5-ea2829d82e10` rev 4）；手册 `chuan-squad-knowledge/references/projects/aitest/README.md`（manifest 一致） |
| 文档修订 | rev 8（2026-12-27）：P2-6 三轮取证契约修订（D-104/D-105/D-106）——§2.3 增 rev 8/baseline-v6 修订索引与影响任务；§3 增 C17–C20 变更清单；§4 增 rev 8 四冻结面自检与兼容/回滚结论；§5 注明 Schema/示例无变更且既有写用例示例满足 rev 8 规则；§7 增 RE-1001-38 实现任务卡；§9.3 自检。rev 7（2026-12-27）：P2-6 二轮取证契约修订（D-096/D-097）——§2.3 增 rev 7/baseline-v5 修订索引与影响任务；§3 增 C14–C16 变更清单；§4 增 rev 7 四冻结面自检与兼容/回滚结论；§5 注明 Schema/示例无变更；§7 增 RE-1001-36 实现任务卡；§9.2 自检。G1 返工（Q63/Q64，D-099 选项 A）：Q64 统一 `readback.*` 状态路径；Q63 已按 D-099 裁决回填——维持单源映射，`legacyAdapter` 对齐共享映射并授权更新 `legacyAdapter.test.ts:314` 期望（`dom`→`data`）、`assert_json` 补入 `DATA_STEP_ACTIONS`、`legacy_import` 归一用例需重新导入（§2.3/§4/§7/§9.2）；G1 复审通过、D-100 发布 baseline-v5、RE-1001-36 合并（PR #24 / `321097e6`；D-101/D-102）。rev 6（2026-12-27）：G1 返工 Q60–Q62 已收敛（§2.3 增返工索引；§4/§5/§7/§9.1 同步示例同步范围、兼容/回滚、非写阶段归一表述）。 |
| 日期 | 2026-12-27 |
| 作者 | 契约与架构设计（本角色不提交 commit/PR；归档由后续实现任务在仓库完成） |

**结论先行**

1. P2 不改写用例 DSL、不升 `case@2`：启用 `contract-v1` 预留的 `seed_data`/`cleanup_data` 动作作为**写能力步骤**，由确定性编译器编译为 `WritePlan`（`steps[]` 主步骤 + `cleanup_steps[]` 独立清理阶段，后者在主步骤失败/取消后仍总是执行），经 `applyRunner` 在写授权/写锁/清理账本下执行；旧用例 `case_hash` 与只读语义不变。
2. `writePlanFor` 生产注入由 `task start/resume` 与 `eval run` 共用；写会话独立准备与释放；写审批增量绑定 `capability_hashes` 与项目执行环境（仅 v2 审批校验，旧审批 legacy 跳过）；`--all` 能力取「写测试点 `capability_requirements` ∪ 写用例 `requires/capability_claims`」并集。
3. 写阶段取消四组合语义明确：默认取消（无/有活动执行器）`residue==0` → `CANCELLED`（exit 0），**`residue>0` → `BLOCKED` + `blocked_irreversible`（exit 3，可 resume 重试清理，符合 §3.3）**；`--resumable`（非终态写任务执行阶段）走既有 `BLOCKED`（`checkpoint.last_safe_state=EXECUTING`，执行阶段开始即写）可恢复路径；活动执行器持锁时默认/`--resumable` 均写 `cancel.request.json` 并返回 `CANCEL_REQUESTED`（exit 3）由执行器在步骤边界收口；`CANCELLED` 仍终态，终态任务 `--resumable` 拒绝；可恢复取消 blocker 为 `blocked:tool`。
4. 清理阶段为独立 `WritePlan.cleanup_steps[]`（主步骤失败/取消仍总是执行，任一 `cleanup`/`query` 非 passed 后继续剩余步骤；`cleanup_data`/`query` 引用未登记句柄 skip passed，query skip 不计 `post_cleanup_total`；同句柄重复 cleanup 预检拒绝）；清理/回读/恢复证据由 `cleanup-ledger.json` + `write-closure.json` 固化（D-057 判据：`residue=0`、`pending=0`、`attempted==ok`、`readback.entries_passed==entries_total`、`post_cleanup_total>=1` 且全 passed；空数组不通过）。
5. B1/B2/B4/B5 以最小项目写能力（create/get/update/list + 第二账号令牌能力；`rw.articles.list` 统一按 RealWorld 支持的 `tag` 过滤，create 输入携带唯一 `tags:["e2e-${run.short}"]`；create readback `article.slug exists`）+ `expect_rejection` 负向写断言（预期 4xx 不产生账本条目；意外 2xx 走正常写回读/清理）+ eval 写夹具 `write_approval` 自动确认实现；`write_success_rate` 改按**写闭环健康**口径（不要求 verdict pass；写阶段 `readback.passed` 不参与；有账本条目要求清理完成且 `pending==0`；零条目 `expect_rejection` 要求 `completed=true` 且 `post_cleanup_total>=1` 全 passed）；B2 清理顺序先 restore `article-edit` 再 delete `article`；预期 seeded `fail` + `product_defect`、clean `pass`、`false_pass=0`、`residue=0`、`write_success_rate=1`。
6. 错误码/原因码**零新增**；Schema 20→**24**（20 个 v1 原有含 4 个修改 + 4 个新增：`cleanup-ledger`/`write-closure`/`write-plans`/`cancel-request`）；示例新增 6 个（契约示例 17→23）；旧任务/旧审批/旧账本/旧计划兼容读取，行为变更明文登记（活动执行器默认 cancel、`--resumable`、checkpoint、`write_success_rate`）。
7. 未处置 TBD：0；已知边界：B5 只断言 API 校验响应文本（DOM 提示渲染留后续）、Q30 值级脱敏/Q31 来源锚点/Q32 登出守卫维持既有登记。
8. **rev 6（RE-1001-33 / D-088/D-089，不升 `contract-v3`）**：① 句柄模板唯一口径 `${<handle>.result.<JSON 字段路径>}`（不支持 `${<handle>.<字段>}` 简写；能力文件模板 `${result.*}`/`${input.*}` 作用域区别写明）；② plan/design 能力上下文结构化（项目能力 `inputs`/`readback`/`cleanup`/`restore` 摘要 + 能力步骤契约与相位规则注入 `capability_guidance`/`constraints`；design 不依赖 `untrusted_materials`；`caseSchemaForDesign.input` 描述改正）；③ G4 与 `compileWriteCase` 统一校验边界（输入键/必填、只读 `expect` 单对象允许键、拒绝 `json` 数组/`assertions`/未知键不静默忽略、写步骤禁 `expect`、非法 `expect_rejection`、模板与 cleanup 引用；统一 `case_static_invalid`，不新增 ErrorCode/reason_code；重试耗尽 `BLOCKED/case_static_invalid`）；④ plan/design 相位一致性（`write_sandbox` 仅 `needs_write=true`、非写阶段仅 `needs_write=false`；`planBuilder` 确定性归一 + `planValidator` 校验；design 按 phase 取批）。`db-change.md` 无变更（保持 rev 4 / doc rev 5）。
9. **rev 7（RE-1001-35 / D-096/D-097，不升 `contract-v3`）**：① 只读批次（`readonly`/`api_data`/`visual_a11y`）表达项目读能力一律用只读动作（如 `http_get` + `path`/`url` + `expect`），不得生成能力步骤或给只读动作附加 `capability`/`input`/`handle`/`expect_rejection`/`idempotency_key`（仅写用例能力步骤 `seed_data`/`cleanup_data` 允许）；plan `capability_requirements` 含读能力不改写只读批次；内核不硬编码项目名/接口路径；② G4 增加动作必填字段前置校验（至少 `http_get` 需 `path` 或 `url`，其余动作与 `parseCaseDefinition` 同口径），G4 拦截并进入既有设计重试一次，仍失败 `BLOCKED/case_static_invalid`（不延迟到 auto-confirm `loadCaseFile` 的 `validation_failed`）；③ 写用例能力步骤证据门禁落实 §5.4.2 规则 7（`seed`/`query`/`cleanup` 含 `expect_rejection` 的 `api`/`data` 判定，未执行/跳过/缺状态/空回读仍判缺失、不放宽）；④ G4 增加 `evidence_plan.items[]` 与绑定步骤动作的证据类型兼容校验，与 `evidenceGate` 共用单源动作→证据类型映射（写能力步骤允许 `data`/`api`/`screenshot`/`manual`；只读动作保持 v1 口径；`data` 绑定 `http_get`、`dom`/`file` 绑定能力步骤 → G4 `case_static_invalid`）；不新增 ErrorCode/reason_code、无 Schema 字段变更、`db-change.md` 无变更保持 rev 4；兼容/回滚与理由见 §4/§9.2。
10. **rev 8（RE-1001-37 / D-104/D-105/D-106，不升 `contract-v3`）**：① 写用例 `steps[]` 中位于任一 `expect_rejection` 之后的主步骤不得被 `evidence_plan.items[]` 任意项（`required=true/false` 均禁止）以 `step_id` 引用；证据项绑定 `expect_rejection` 步骤自身、恒执行 `cleanup.steps[]`（含只读 `seed_data` 回读）或位于所有 `expect_rejection` 之前的主步骤（R3-1）；② 写用例 `cleanup.steps[]` 必须至少 1 个只读能力回读步骤（`action: seed_data` 且能力 `effect=read`）（R3-2）；以上违反 → G4/`compileWriteCase` `case_static_invalid`（设计重试一次后 `BLOCKED/case_static_invalid`），不新增错误码；不放宽 `evidence_gate@1` 公式与 §5.4.2 规则 1/7，seeded 与 clean 均须 `evidence_completeness >= 0.95`；③ `EvidenceRef` 相对路径按项目目录解析、与 CLI cwd 无关，judge 调用须传 `projectDir`（R3-3，澄清；修复与 UT 归 RE-1001-38）；④ R3-4 项目级登录态缓存跨任务污染本轮不修，登记 backlog RE-1001-39（后端研发，unstaged）；不新增 ErrorCode/reason_code、无 Schema 字段变更、`db-change.md` 无变更保持 rev 4；兼容/回滚与理由见 §4/§9.3。

## 1. 文档落位（工作区 doc）

| 文档 | doc id | revision |
|---|---|---|
| `aitest contract-v2 草案 · api-contract.md（rev 4）` | `15e1b1f5-ac3c-4a5f-8040-69108f6b1feb` | 16（rev 8 草案，D-104/D-105/D-106，待 G1 复审） |
| `aitest contract-v2 草案 · design.md（rev 4）` | `28e539c7-d731-4c64-ad1d-e48357e8290d` | 18（rev 8 草案，D-104/D-105/D-106，待 G1 复审） |
| `aitest contract-v2 草案 · db-change.md（rev 4）` | `4e62817d-6035-4312-bd67-05c7bb6ac0ea` | 5（rev 4，无变更） |
| 本文件（索引/变更清单/任务卡 rev 8） | `6aa39c9d-7d61-403e-a1ef-2cb633b15043` | 16（rev 8 草案，D-104/D-105/D-106，待 G1 复审） |

## 2. G1 返工处理索引（Q1–Q15）

| G1 编号 | 结论 | 修订位置与要点 |
|---|---|---|
| **Q1【阻塞】** `cleanup.steps` always_run 失效 | 已修订 | api-contract §5.4.3「独立清理阶段」：`cleanup.steps` 编译为 `WritePlan.cleanup_steps[]`；主步骤失败或取消后**无条件执行**清理阶段（再 `teardownAll`）；`cleanup` 失败继续后续步骤、记残留 blocked；回读 query 失败=产品断言 fail（无残留时）；未登记句柄 skip passed；`post_cleanup_readback` 定义且空数组不通过；design §15.3/§15.4/§15.6/§15.8/§15.9 |
| **Q2【阻塞】** `expect_rejection` 句柄/清理三方冲突 | 已修订 | 唯一规则：所有 `reversible != none` 写步骤（含 `expect_rejection`）必须声明 `handle`（与 preflight 一致）；预期 4xx 不登记句柄/不产生账本/不进 `write.actions`；意外 2xx 走正常写回读并登记/清理；`cleanup_data` 可引用条件句柄，未登记时 skip passed（不触发 UNKNOWN_HANDLE）；删除 §15.13 开放问句 |
| **Q3【阻塞】** cancel 默认/`--resumable` 矛盾、退出码、兼容 | 已修订（Q16 进一步收敛残留语义） | api-contract §6.5 四组合表 + §2.3 `CANCEL_REQUESTED` 退出码（3）；默认 idle 取消无残留保持 v1 `CANCELLED`（exit 0），**残留>0 由 Q16 改为 `BLOCKED`+`blocked_irreversible`（exit 3）**；活动执行器默认改为 `CANCEL_REQUESTED`→`CANCELLED`（无残留）/`BLOCKED`（有残留）；`--resumable` 收口 `BLOCKED`（exit 3）；`CANCELLED` 终态不变；兼容矩阵/design §15.12/db-change §9.4 明文登记行为变更 |
| **Q4【阻塞】** 首用例前 `last_safe_state` 非 `EXECUTING` | 已修订 | 含写用例任务进入 execute stage、首个用例开始前即写 `checkpoint.last_safe_state=EXECUTING`；api §6.3/§5.9.2、design §15.6/§15.8、db-change §9.4 |
| **Q5【阻塞】** 零账本 `expect_rejection` 用例使 `write_success_rate=0` | 已修订（**判定 `pass` 旧口径已由 Q19 写闭环健康口径取代**；Q22/Q24 进一步收紧 pending 与空回读条件） | design §15.10 + api §6.10：零条目且计划含 `expect_rejection`、判定 `pass`、清理回读全 pass 视作成功；意外 2xx 走正常写回读使账本 `readback.passed` 为能力回读结果；`collect.computeWriteMetrics` 改造纳入 P2-3/P2-5 验收 |
| **Q6【重要】** blocker `cancelled` 违反 `blocked:<category>` | 已修订 | 恢复取消 blocker 改 `{ code: "blocked:tool", category: "tool", message: "写阶段已取消（可恢复）" }`（无 reason_code）；api §6.5/§15.11、design §15.8/§15.11 |
| **Q7【重要】** closure `cleanup.ok` 计数与 `attempted==ok` 冲突 | 已修订 | `ok = attempted=true && ok=true` 条数；`pending` 给出 `cleanup_required!==false && status="applied" && attempted=false && residue=false` 精确公式；新增 `readback` 四计数；D-057/A1 判据同步（api §5.9.2、design §15.8/§15.9、db §9.1） |
| **Q8【重要】** `write-plans@1`/`cancel-request@1` 无 Schema | 已修订 | 选项①：新增 `write-plans.schema.json`、`cancel-request.schema.json`（连同 `cleanup-ledger`/`write-closure` 共 **4 新 Schema**，总数 **24**），补 §5.9.3/§5.9.4 DTO 表与示例（6 新示例，契约示例 17→23）；README §5/§6、api §10、db §9 同步 |
| **Q9【重要】** B1 清理回读依赖未登记句柄 | 已修订 | B1/B5 清理回读改用 `rw.articles.list` 按唯一标记（`${run.short}`）过滤 `articlesCount:0`，不引用句柄；`rw.articles.create` 补 `cleanup.readback`（get→404）；B2 `article-edit` 为条件句柄由 `teardownAll` 清理；design §15.10、api §5.4.3 模板规则 |
| **Q10【重要】** `--all` 能力来源与写用例 claim 无覆盖 | 已修订 | `--all` 取「`write_sandbox` 测试点 `capability_requirements` ∪ 写用例 `requires/capability_claims`」并集；plan 指导要求列全（非阻塞 gap）；api §6.4、design §15.5/§15.7/§15.10、P2-2/P2-4/P2-5 验收 |
| **Q11【重要】** 新 environment 相等校验可能阻断旧审批 | 已修订 | 仅对含 `capability_hashes` 的 contract-v2 审批校验 environment/能力哈希；无该字段的 `contract-v1` 旧审批 legacy **跳过**，不阻断旧任务 resume；api §6.4/§6.3、design §15.7/§15.12、db §9.4 |
| **Q12【重要】** design 回归勘误/v1 时点描述 | 已修订 | design §4.3 `claim`→`generated`；§12 `19 个 Schema`→`24 个 Schema（v1 20 + v2 新增 4）`；api §0.5 baseline-v1→baseline-v2、契约负责 `contract-v2`、冻结时点 v2；§11.1 检查清单更新为 v2 待 G1 复审 |
| **Q13【建议】** `body_contains` 语义 | 已明确 | UTF-8 原始响应体全文、大小写敏感子串、不截断、不做 JSON 解析/字段定位；`preview` 不影响匹配（api §5.4.3） |
| **Q14【建议】** `--resumable` 与只读 EXECUTING 不等价 | 已收紧 | 前置 = 任务含 ≥1 写用例且 execute stage 已开始（`stages.execute.status∈{running,done,blocked}` 或 `state=EXECUTING`）；只读任务/未进入执行 → `USAGE/invalid_argument`（api §6.5、design §15.8） |
| **Q15【建议】** 中断用例 partial RunResult 与 closure 归属 | 已明确 | partial RunResult `status=blocked`、blocker `blocked:tool`，落 `runs/<run_id>/result.json`、不进 checkpoint/判定；`write-closure.cases[]` 增 `status`/`completed`，中断项 `completed=false` 保留，resume 重跑追加 `completed=true`（api §5.9.2、design §15.8） |

## 2.1 G1 复审处理索引（Q16–Q21，rev 3）

| G1 编号 | 结论 | 修订位置与要点 |
|---|---|---|
| **Q16【阻塞】** 默认取消 `residue>0` 置 `CANCELLED` 与 §3.3 冲突 | 已修订（选项①） | 默认取消（无/有活动执行器）`residue==0` → `CANCELLED`（exit 0）；`residue>0` → `BLOCKED` + `blocked_irreversible`（exit 3，可 resume 重试清理，符合 §3.3）；`cancellation.outcome="residue"`；v1→v2 行为变更登记于 api §6.5/§9、design §15.8/§15.12、db §9.4；活动执行器默认先 `CANCEL_REQUESTED` 后按残留收口 |
| **Q17【阻塞】** B2 seeded 清理顺序致 teardown restore 404 残留 | 已修订 | B2 `cleanup.steps` 改为：`seed_data get`（读回原标题）→ `cleanup_data article-edit`（restore；预期 4xx skip）→ `cleanup_data article`（delete）→ `seed_data get` 404；明确清理阶段任一 `cleanup`/`query` 非 passed 后**继续执行剩余清理步骤**（不 break）；design §15.10/§15.8、api §5.4.3、P2-3 单测点 |
| **Q18【阻塞】** B1/B5 list 不支持 title/body 过滤 | 已修订 | 统一改用 RealWorld 支持的 **`tag` 过滤**：create 输入携带 `tags: ["e2e-${run.short}"]`；`rw.articles.list` `request.query: { tag: "${input.tag}", limit: 100 }`，断言 `articlesCount:0`；删除 title/body 过滤表述；design §15.10、api §5.4.3 模板说明 |
| **Q19【阻塞】** `write_success_rate` 零条目/意外 2xx 与 seeded fail 冲突 | 已修订 | 改按**写闭环健康**口径：有账本条目 → 全部 `residue=false` 且（未尝试清理或 `cleanup.ok=true`）且清理回读（若有）`passed=true`，**写阶段 `readback.passed` 不参与**；零账本条目 → 已执行且 `completed=true`、含 `expect_rejection`、`post_cleanup_total>=1` 且全 passed（skip 不计、空集合不得成功）即成功，与 verdict 无关；有账本条目要求每条 (`cleanup_required=false && attempted=false && status=applied`) 或 (`attempted=true && ok=true`) 且 `cleanup.pending==0`（pending 不得成功）；`entrySucceeded`/`computeWriteMetrics` 改造纳入 P2-3/P2-5；B5 使用 create readback `article.slug exists`；api §6.10、design §15.10/§15.11 |
| **Q20【建议】** 文档同步遗漏 | 已修订 | design §15.3 `writePlan.ts`/`types.ts` 行补 `WritePlan.cleanup_steps[]` 与 `parseWritePlan`/preflight 校验；db §9 结论与字段同步 4 新 Schema；`task.json.cleanup` 统一为 `{ attempted, ok, residue, pending, residue_items[], readback{entries_total,entries_passed,post_cleanup_total,post_cleanup_passed}, ledger_ref, at }`（与 `cleanup_summary`/`write-closure.cleanup`+`readback` 同形，api §5.6/§6.5、db §9.1/§9.3、design §15.8）；`--resumable` 明确终态（`COMPLETED`/`FAILED`/`CANCELLED`）拒绝 `USAGE/invalid_argument`，`CANCELLED` 重复默认取消幂等 |
| **Q21【建议】** 清理回读引用未登记句柄与 `cleanup_steps` 预检 | 已修订 | 清理阶段 `query` 引用已声明未登记句柄 → skip passed（`readback:{skipped:true}`），**不计入 `post_cleanup_readback`/`post_cleanup_total`**；`parseWritePlan`/`preflight` 明确 `cleanup_steps[]` 动作白名单（`cleanup`/`query`）、能力/句柄校验、同一句柄重复 `cleanup_data` 拒绝；api §5.4.3/§5.9.2、design §15.3/§15.8/§15.14 |

## 2.2 G1 收尾复审处理索引（Q22–Q25，rev 4）

| G1 编号 | 结论 | 修订位置与要点 |
|---|---|---|
| **Q22【阻塞】** `write_success_rate` 把 pending 条目误判成功 | 已修订 | 有账本条目成功条件收紧：全部 `residue=false` 且每条 (`cleanup_required===false && cleanup.attempted===false && status==="applied"`) 或 (`cleanup.attempted===true && cleanup.ok===true`)，`cleanup.readback` 存在时 `passed=true`，**且该用例 `cleanup.pending===0`**；写阶段 `readback.passed` 仍不参与；api §6.10、design §15.10/§15.13/§15.14、db §9.4/§9.6；P2-3/P2-5 单测补「pending 不得计成功」 |
| **Q23【阻塞】** §2.3/§15.8 残留旧「默认取消残留仍 CANCELLED」表述 | 已修订 | api §2.3 TaskState `CANCELLED` 行与响应状态表 `CANCELLED`/`BLOCKED` 行统一；design §15.8 状态图改为 `mode=cancel && residue==0 → CANCELLED` / `residue>0（默认或 resumable）→ BLOCKED+blocked_irreversible`；全文 grep 无默认取消残留仍判 CANCELLED 的旧表述残留 |
| **Q24【建议】** 零条目成功的清理回读未要求非空 | 已修订 | 零条目成功要求 `readback.post_cleanup_total >= 1` 且 `post_cleanup_passed === post_cleanup_total`（skip 不计、空集合不得判成功）；api §6.10、design §15.10、P2-3/P2-5 单测点 |
| **Q25【建议】** 收尾文档同步 | 已修订 | README §2 Q5 历史行标注由 Q19 写闭环健康口径取代；README §9 标题更新为 rev 4；api §6.5 与 design §15.8 明确**所有取消路径（idle/活动执行器）均写 `task.json.cancellation`**（idle `requested_at=resolved_at=调用时刻`，`mode=cancel|resumable`，`outcome=cancelled|resumable_stop|residue`）；无取消不出现该字段 |

## 2.3 冻结后修订索引（rev 5 / baseline-v3，D-079；rev 6 / baseline-v4，D-088/D-089/D-090；rev 7 / baseline-v5，D-096/D-097/D-099/D-100；rev 8 / baseline-v6 待发布，D-104/D-105/D-106）

| 修订 | 位置 | 内容 |
|---|---|---|
| Q1（AE-1974 评审） | `api-contract.md` §6.10、`design.md` §15.10 | 夹具 `write_approval` 除 `task confirm --scope write --all` 外，仅在 L3、无 `plan`/`design` 待确认、且剩余待确认项均为写用例（非迁移草稿）时，以同一 `approved_by` 仅对剩余写用例执行 `task confirm --scope cases --case <id...>`（不得 `--all`）后再 `task resume`；不满足条件则保持 `AWAITING_CONFIRMATION` 按 `blocked` 计（不假通过） |
| Q2（AE-1974 评审） | `design.md` §15.10 B1 行 | B1 修订为 `rw-b1-blank-title` / 类别「非法输入仍保存」/ 提交空白标题 `" "`（与冻结验证底座 `B1-validation-missing` 一致；clean 基线无最大长度规则） |
| Q7（AE-1974 评审，D-072 范围确认） | `api-contract.md` §6.10、`design.md` §8.2 | 多 repeat 下 `acceptance_criteria_coverage`、`test_point_coverage`、`expected_source_coverage`、`evidence_completeness` 按每轮分别判定取最差轮，不跨轮求和；其余计数/比率指标沿用原聚合口径 |
| Q3/Q4（验证底座对齐，不改契约语义） | 验证底座 `B4-delete-still-visible` / `B5-validation-hint-missing` 补丁 | B4 改为「DELETE 204、详情 GET 404、列表仍展示（含 articlesCount）」；B5 改为「4xx 但响应体不含 `title` 提示文本」；由拆解员另立底座对齐小单处理（见台账 D-080） |
| Q5（Q45/Q48/Q49） | 另立独立小单（stage 8，依赖 P2-5 完成） | 后端研发工程师承接 Q45 工具构建 SHA 绑定、Q48 校验边界（含登录自包含误拦）、Q49 汇总项；不并入 P2-5 本单（见台账 D-081） |

**rev 6 / baseline-v4 修订索引（RE-1001-33，D-088/D-089/D-090，2026-12-27；baseline-v4 已由 D-092 发布）**

| 裁决 / 修订 | 位置 | 内容 |
|---|---|---|
| **D-088（G2 与夹具口径，采用选项 a）** | 夹具材料 `work/eval-suites/rw-a2-write/requirements/rw-a2-write.md`（由 RE-1001-34 补齐） | 补「页面与导航」「字段」段（对齐 RealWorld clean 底座/F2 文档）使真实 Brain understand 产出非空 `pages`/`fields`/`nav_graph` 通过 G2；**不放宽 G2 ModelGate 必需段要求、不改契约语义、不改验证底座**；不实现任务流水线运行时只读探索 |
| **D-089-1 句柄模板唯一口径** | `api-contract.md` §5.4.3；`design.md` §15.4/§15.5 item 4/§15.10；本 README §3 C10 | 唯一合法句柄字段模板 `${<handle>.result.<JSON 字段路径>}`（例 `${article.result.article.slug}`、`${article.result.article.id}`）；句柄上下文根暴露 `result`（写能力响应 JSON）、`input`、`before`（如有）；不支持 `${<handle>.<字段>}` 简写（`${article.slug}`、`${aw_created.slug}` 非法）；其余允许变量 `${run.id}`/`${run.short}`/`${env.id}`/`${env.base_url}`/`${project.id}`/`${project.name}` 不变；用例 `input`/`idempotency_key`/`expect` 禁 `${secret:...}`；能力文件模板顶层作用域 `result`/`input`/`before`（如 `${result.article.slug}`/`${input.tag}`）与用例句柄模板区分写明 |
| **D-089-2 plan/design 能力上下文** | `api-contract.md` §4.4.2/§4.4.3/§5.4.1；`design.md` §15.5 item 1–3；本 README §3 C11 | `capability_table` 项目能力结构化提供 `capability`/`available`/`summary`/`effect`/`reversible`/`scope`/`inputs`（字段名/类型/必填/默认/说明）/`readback` 摘要（declared/path/status/json_path）/`cleanup`·`restore` 摘要（declared/method/path/readback），全部从项目 `capabilities/*.yaml` 派生、内核不硬编码项目名/字段名/路径；能力步骤契约（只读 `expect` 单对象 + 允许键 `status`/`path`/`request`/`json_path`/`equals`/`exists`/`contains`/`ui`/`same_as`、不支持 `json` 数组/`assertions`；写步骤禁 `expect`；`input` 键白名单与必填；模板规范写法；`cleanup_data` 已声明句柄与恢复类先于删除类）同步注入 plan/design `capability_guidance`/`constraints`；design 不依赖 `untrusted_materials`（0 项仍可生成合法写用例）；`caseSchemaForDesign.input` 描述改为 `${<handle>.result.<path>}`；不改变 §4.4.2/§4.4.3 既有必填字段与不变量 |
| **D-089-3 G4/编译校验边界** | `api-contract.md` §5.4.3；`design.md` §5.1 G4/§15.5 item 4；本 README §3 C12 | G4 CaseStaticGate 对写用例（含只读能力回读步骤，含 `cleanup.steps[]`）校验：`input` 键 ⊆ 能力 `inputs` 且必填输入齐全；只读 `expect` 单对象且允许键集合，`json` 数组/`assertions`/未知键一律 `case_static_invalid`（**不得静默忽略**）；写步骤禁 `expect`；`expect_rejection` 仅写步骤且 `status` 400–499 非空数组、`body_contains` 非空字符串；模板仅引用已声明句柄（含 `expect_rejection` 条件句柄）与允许变量，句柄写法符合唯一口径；`cleanup_data` 引用已声明句柄、同句柄重复 cleanup 拒绝；G4 失败按既有重试语义重试，重试耗尽 `BLOCKED/case_static_invalid`（**不新增 ErrorCode/reason_code**）；错误条目含 `path`/`code`/`message`；`compileWriteCase` 预检同口径且失败不打开写驱动/不发写请求；运行期模板错误仅兜底；收紧仅限能力步骤/写用例，不改其他 v1 用例 `additionalProperties` 默认语义 |
| **D-089-4 plan/design 相位一致性** | `api-contract.md` §4.4.2/§4.4.3；`design.md` §4.3/§5.1 G3/§15.5 item 2–4；本 README §3 C13 | 不变量：`write_sandbox` 仅含 `needs_write=true` 测试点；非写阶段仅含 `needs_write=false` 测试点；`needs_write=true` 仅在 `execution_mode` 允许写时规划。`planBuilder.normalizeStrategyPhases` 确定性归一（`needs_write=false` 误入 `write_sandbox` → 移入 `readonly`；`needs_write=true` 位于任一非写阶段（`readonly`/`api_data`/`visual_a11y`）且允许写 → 移入 `write_sandbox`；不允许写却出现 `needs_write=true` → 既有写阶段限制校验错误 `plan_write_out_of_phase` 供 Brain 重试）；`planValidator` 校验归一后不变量；design 写批次 `selected_test_points` 仅 `needs_write=true`、非写批次（`readonly`/`api_data`/`visual_a11y`）仅 `needs_write=false`，`coverage_map` 必须覆盖选中测试点 |
| **D-089-5 版本与变更记录** | `api-contract.md` §0.3/§11；`design.md` 头部/§15.17；本 README §2.3/§3/§9 | 不升 `contract-v3`（属 rev 6 口径澄清/上下文加法与校验边界收紧，不改 v1/v2 既有字段语义；依据 D-088/D-089）；`db-change.md` 无变更保持 rev 4（doc rev 5）；契约归档 `docs/contracts/contract-v2/` rev 6 同步、仓库 `examples/write-case.example.yaml` 旧句柄简写改写与 `tests/contract/contract-archive.test.ts` 冻结 SHA 更新由 RE-1001-34 完成 |
| **实现差异（实核 @d3ab500f，需 RE-1001-34 收敛）** | `design.md` §15.2（rev 6 代码事实）/§15.13 | 现有实现 `writeCaseCompiler.validateTemplates` 接受 `${<handle>.<路径>}` 任意根（含 `${article.slug}` 简写）、`applyRunner.handleScope` 展开响应体顶层字段；G4 未校验输入键/`expect` 键/模板；项目能力表无结构化 inputs/readback/cleanup/restore 摘要；plan/design 相位未按 `needs_write` 归一/分批。rev 6 按 D-089 收紧，差异由 RE-1001-34 修复；相位越界复用既有 `plan_write_out_of_phase`（替代裁决文字中的泛称 `plan_incomplete`/`plan_invalid_ref`，不新增码）；G4 重试耗尽走 `BLOCKED/case_static_invalid`，Brain 调用自身重试耗尽沿用 `brain_invalid_after_retries` |
| **G1 返工 Q60–Q62（RE-1001-33）** | `design.md` §15.4/§15.12/§15.14/§15.5；`api-contract.md` §4.4.2/§9；本 README §4/§5/§7/§9.1 | Q60：仓库 `examples/write-case.example.yaml` 旧句柄简写 `${article.slug}`（:111/:121/:129）改写、`docs/contracts/contract-v2/` MANIFEST 与 `tests/contract/contract-archive.test.ts` 冻结 SHA 更新明确归 RE-1001-34（文档不再声称「无示例变更」或「与当前仓库示例对齐」）；Q61：`api-contract.md` §9 与 `design.md` §15.12 补 rev 6 校验收紧兼容/回滚行；Q62：相位归一明确覆盖任一非写阶段（`readonly`/`api_data`/`visual_a11y`） |
| **影响任务** | — | **RE-1001-34（AE-1984，后端修复）**：按 rev 6 实现缺陷修复 1–4 + 契约归档 rev 6 同步（含 `examples/write-case.example.yaml` 改写与 `contract-archive.test.ts` 冻结 SHA 更新）+ 夹具材料补 G2（D-088）；**AE-1975（P2-6）**：修复合并后按 baseline-v4 / rev 6 重跑取证；**AE-1976（P2-7 文档）**：按 rev 6 新口径同步文档；**AE-1982（P2-5c Q55–Q57）**：本次证据未命中相关边界，保持 backlog 不并入 |

**rev 7 / baseline-v5 修订索引（RE-1001-35，D-096/D-097，2026-12-27；baseline-v5 已由 D-100 发布）**

| 裁决 / 修订 | 位置 | 内容 |
|---|---|---|
| **D-096 只读批次能力表达** | `api-contract.md` §4.4.2/§4.4.3；`design.md` §4.3/§15.5 item 3；本 README §3 C14 | 只读批次（`readonly`/`api_data`/`visual_a11y`）表达项目读能力一律用只读动作（如 `http_get` + `path`/`url` + `expect`）；不得把读能力生成为能力步骤（`seed_data`/`cleanup_data`），不得给只读动作附加 `capability`/`input`/`handle`/`expect_rejection`/`idempotency_key`（这五个字段仅允许写用例能力步骤；`expect` 为共享字段；术语「只读能力步骤」仅指写用例 `effect=read` 的 `seed_data` 回读）；plan `capability_requirements` 含读能力时只读批次仍按只读动作生成，能力步骤契约仅适用写批次；内核不得硬编码项目名/接口路径；design `capability_guidance`/`constraints`/`action_reference`/`evidence_plan_rule` 同步规则 |
| **D-096 G4 动作字段与必填校验** | `api-contract.md` §5.4.3；`design.md` §15.5 item 4；本 README §3 C14 | G4 拒绝只读动作携带上述能力字段（`case_static_invalid`）；G4 复用/对齐 `parseCaseDefinition` 步骤级必填与类型校验（至少 `http_get` 需 `path` 或 `url`；覆盖表见 api §5.4.3 rev 7）；失败进入既有设计重试（一次），重试耗尽 `BLOCKED/case_static_invalid`，不得拖到 auto-confirm `loadCaseFile` 的 `CONFIG/validation_failed`；不新增 ErrorCode/reason_code，不改 v1 动作语义/Schema 主版本 |
| **D-097 写用例证据门禁落实** | `api-contract.md` §5.4.2 规则 3/7；`design.md` §15.5 item 4；本 README §3 C15 | `evidenceGate` 对 RunResult `action` 为 `seed`/`query`/`cleanup`（含 `expect_rejection`）：`api` ⇔ 已执行且取到请求状态（`seed`/`query`：`readback.request.status`；`expect_rejection`：`readback.request.status` 或 `readback.expect_rejection.status`；`cleanup`：`readback.status` 非 `null`）；`data` ⇔ 步骤 `passed` 且 `readback`/`assertions` 非空非占位；`screenshot`/`manual` 按既有；`dom`/`file` 绑定能力步骤 → G4 `case_static_invalid`；未执行/跳过（含 `readback.skipped=true`）/缺状态/空回读仍判缺失（不放宽）；`evidence_gate@1` 计数/公式不变 |
| **D-097 G4 证据类型兼容与单源映射** | `api-contract.md` §5.4.2 规则 3/7、§5.4.3；`design.md` §15.5 item 4；本 README §3 C15 | G4 校验 `evidence_plan.items[].type` × 绑定步骤 `action` 兼容性，并与 `evidenceGate` 共用同一份动作→允许证据类型映射（写能力步骤 `data`/`api`/`screenshot`/`manual`；只读动作保持 v1 口径：`http_get`/`http_request`/`expect_response`/`wait_for_response` → `api`；`assert_*` → `data`；DOM/会话/交互 → `dom`；`expect_file`/`expect_document`/`download` → `file`；`screenshot`/`manual` 按既有）；`data` 绑定 `http_get`、`dom`/`file` 绑定能力步骤 → G4 `case_static_invalid`（设计重试改为 `api` 或拆出 `assert_*` 步骤），不得放行到 verdict 恒缺失；`legacyAdapter.inferEvidenceTypes` 随实现对齐共享映射（`assert_* → data`）；该落点与既有 UT `legacyAdapter.test.ts:303-319` 的冲突已按 **D-099 裁决选项 A** 收敛：维持单源映射（所有 `source.kind` 一致，不设 `legacy_import` 来源作用域例外），RE-1001-36 将 `legacyAdapter` 复用共享映射并授权更新 `:314` 期望 `dom`→`data`（保留 `:318` 并补替代断言，PR 按 §一.6 登记）；`assert_json` 纳入映射并同步补入 `DATA_STEP_ACTIONS`；`legacy_import` 归一用例需重新导入 |
| **D-097 版本、变更记录与兼容** | `api-contract.md` §0.3/§9/§11；`design.md` 头部/§15.11/§15.12/§15.13/§15.14/§15.17；本 README §2.3/§3/§4/§5/§9.2 | 不升 `contract-v3`：rev 7 为只读批次能力表达澄清、G4 语义校验收紧与写用例证据门禁口径落实，不改 v1/v2 既有字段语义；不新增 ErrorCode/reason_code；无 Schema 字段变更（Schema 仍 24、契约示例仍 23）；`db-change.md` 无变更保持 rev 4（doc rev 5）；契约归档 `docs/contracts/contract-v2/` rev 7 同步、`MANIFEST.json` 与 `tests/contract/contract-archive.test.ts` 冻结 SHA 更新由 RE-1001-36 完成 |
| **实现差异（实核 @7b80f391，需 RE-1001-36 收敛）** | `design.md` §15.2 rev 7 代码事实 / §15.13 | G4 当前不校验只读动作字段归属/动作必填（`http_get` 缺 `path`/`url` 可过 G4，至 auto-confirm `loadCaseFile` 才 `validation_failed`）；G4 不校验 `data`/`dom` 与绑定动作兼容（`data` 绑定 `http_get` 放行后 verdict 恒缺）；`evidenceGate` `API_STEP_ACTIONS`/`DATA_STEP_ACTIONS` 未识别运行期 `seed`/`query`/`cleanup`（写用例证据恒缺根因）；`legacyAdapter` 将部分 `assert_*` 推导为 `dom`；design 提示词未写只读批次能力表达与字段边界。**既有 UT 冲突（Q63，已按 D-099 选项 A 裁决）**：`tests/unit/design/legacyAdapter.test.ts:303-319` 以 `tc-01-aging-sort.yaml`（`assert_series_order` 步骤）断言 `expected_items` 的 `evidence_type` 均含 `dom`（`:314`）且 `validateCasesStatic(...).passed === true`（`:318`）；D-099 维持 rev 7 单源映射 `assert_* → data` 与 `dom` 绑定 `assert_*` → G4 `case_static_invalid`（所有 `source.kind` 一致，不设例外）；授权 RE-1001-36 更新 `:314` 期望 `dom`→`data`，保留 `:318` 作为替代保护并补断言 `data` 绑定 `assert_*` 通过、`dom` 绑定 `assert_*` 报 `case_static_invalid`，PR 描述按 §一.6 逐条登记；`legacyAdapter.inferEvidenceTypes` 复用共享映射、`assert_json` 同步补入 `DATA_STEP_ACTIONS`；`legacy_import` 归一输出中由 `assert_*` 覆盖的预期项 `evidence_type` 与合成 `evidence_plan.items[].type` 由 `dom` 变 `data`，历史/在途 `legacy_import` 归一用例需重新导入（影响面限历史/临时任务，P2 未发布）；详见 `design.md` §15.2/§15.13 Q63。其余差异由 RE-1001-36 按 rev 7 修复并收敛 |
| **影响任务** | — | **RE-1001-36（后端修复）**：按 rev 7 实现（G4 动作字段/必填/证据映射校验、G4↔`evidenceGate` 单源映射与写能力步骤规则 7、design 上下文/提示词、`legacyAdapter` 对齐）+ 契约归档 rev 7 同步（`MANIFEST.json`、`contract-archive.test.ts` 冻结 SHA）+ UT；**AE-1975（P2-6 第三轮重跑）**：B1–B5 clean/seeded、A1 verdict、D-057 verdict 复核（已取得的 D-057 行为证据与 A1 五件套保留）；**AE-1976（P2-7 文档同步）**：按 rev 7 新口径同步文档；**AE-1982**：保持 backlog 不并入 |

**rev 8 / baseline-v6 修订索引（RE-1001-37，D-104/D-105/D-106，2026-12-27；baseline-v6 待 G1 通过后由拆解员发布）**

| 裁决 / 修订 | 位置 | 内容 |
|---|---|---|
| **D-104（R3-1 写用例证据放置，采用方案 a）** | `api-contract.md` §5.4.2 规则 7 旁注、§5.4.3 G4/编译校验；`design.md` §4.3/§15.5 item 3/4/§15.10；本 README §3 C17 | 写用例 `steps[]` 中位于任一 `expect_rejection` 步骤之后的主步骤，不得被 `evidence_plan.items[]` 的任意项（`required=true/false` 均禁止）以 `step_id` 引用；证据项应绑定到：① `expect_rejection` 步骤自身（按 §5.4.2 规则 7 判 `api`/`data`）；② 恒执行的 `cleanup.steps[]` 中步骤（含只读 `seed_data` 回读）；③ 位于所有 `expect_rejection` 步骤之前的主步骤；违反 → G4/`compileWriteCase` `case_static_invalid`（设计重试一次后 `BLOCKED/case_static_invalid`），不新增错误码；不采纳放宽证据公式（§5.4.2 规则 1/7 不变），seeded 与 clean 均须 `evidence_completeness >= 0.95` |
| **D-105（R3-2 写用例清理回读强制）** | `api-contract.md` §5.4.3 G4/编译校验；`design.md` §15.5 item 3/4/§15.9；本 README §3 C18 | 写用例 `cleanup.steps[]` 必须至少包含 1 个只读能力回读步骤（`action: seed_data` 且能力 `effect=read`）；缺失 → G4/`compileWriteCase` `case_static_invalid`（设计重试一次后 `BLOCKED/case_static_invalid`）；不改变 `write_success_rate` 公式、`post_cleanup_*` 口径与清理阶段继续语义；不新增错误码 |
| **D-106（R3-3 证据路径 / R3-4 backlog）** | `api-contract.md` §5.4.2 规则 3；`design.md` §15.11/§15.12/§15.13/§15.14；本 README §3 C19/C20 | R3-3：`EvidenceRef` 相对路径按项目目录解析、与 CLI cwd 无关；`judgeCase`/`judgeCaseWithTriage` 调用须传 `projectDir`（修复 `engine.ts` judge 调用传 `projectDir: context.projectDir` + UT 归 RE-1001-38；不新增字段/错误码）；R3-4：项目级登录态缓存 `knowledge/state/<host>.json` 跨任务/任务内污染本轮不修，登记 backlog **RE-1001-39**（后端研发，unstaged），第四轮 seeded 补跑沿用既有隔离夹具并在证据披露，根收口前由拆解员决定提升或留作后续改进；R3-5 真实 Brain 偶发截断/重试非缺陷，不立项 |
| **版本、变更记录与兼容** | `api-contract.md` §0.3/§9/§11；`design.md` 头部/§15.12/§15.17；本 README §2.3/§3/§4/§5/§9.3 | rev 8 草案（doc rev：api-contract 16 / design 18 / README 16）；不升 `contract-v3`；不新增 ErrorCode/reason_code；无 Schema 字段变更（24 Schema / 23 示例不变）；`db-change.md` 无变更保持 rev 4（doc rev 5）；`examples/write-case.example.yaml` 与契约示例已满足 rev 8 两条规则（证据绑定 `s1–s5`/`qc1`，证据项未绑定 `expect_rejection` 之后主步骤；`cleanup.steps` 含只读 `seed_data` 回读 `qc1`），无需变更；归档 rev 8 同步（`docs/contracts/contract-v2/`、`MANIFEST.json` 与 `contract-archive.test.ts` 冻结 SHA）归 RE-1001-38；兼容/回滚：新增校验仅收紧写用例生成/手写静态边界，旧「仅试/手工」用例若触发新规则需按新口径调整，影响面限 `work/` 评估夹具与历史/临时任务，无数据迁移，回滚为代码与文档同退 |
| **实现差异（实核 @321097e6，需 RE-1001-38 收敛）** | `design.md` §15.2 rev 8 代码事实 / §15.13 | G4/`compileWriteCase` 未校验证据放置（R3-1：B1 seeded attempt1/2 completeness 0.818182/0.8、B2 seeded 0.933333 FAIL，verdict/false_pass/residue/wsr 正确）；未强制 `cleanup.steps[]` 至少 1 条只读能力回读（R3-2：B4 clean `task-20261227-fa8cdf2b` `case-f2-006-blank-title` `post_cleanup_readback=[]` → `write_success_rate` 8/9=0.8889）；`engine.ts:2105-2116` judge 调用未传 `projectDir`（R3-3：cwd≠项目目录时 required screenshot 恒缺失，`task-20261227-58e458da`）；R3-4 以「每变体独立项目副本 + state-cleaner」隔离取证 |
| **影响任务** | — | **RE-1001-38（后端修复）**：按 rev 8 实现 R3-1/R3-2/R3-3 + 契约归档 rev 8 同步 + UT；**AE-1975（P2-6 第四轮补跑）**：仅补跑 seeded B1/B2/B4/B5（clean 4/4、A1、D-057 已 pass 保留不重做）；**AE-1976（P2-7 文档同步）**：按 rev 8 新口径同步文档；**RE-1001-39（后端研发，backlog/unstaged）**：R3-4 登录态缓存跨任务污染；**AE-1982**：保持 backlog 不并入 |

## 3. contract-v2 变更记录（相对 contract-v1 rev 7）

| 编号 | 变更 | 位置 | 影响任务 |
|---|---|---|---|
| C1 | 启用 `data_prepare_cleanup`（P2）+ 项目能力并入能力表；`requires` 仍限内置 6 项，项目能力走 `capability_claims`（写用例 claim 覆盖写能力） | api §5.4.1/§0.3；design §15.5 | P2-2、P2-3、P2-5 |
| C2 | 写用例能力步骤字段与 `WritePlan` 映射（`seed_data`/`cleanup_data`、`handle`、`input`、`expect`、`expect_rejection`、`cleanup_steps[]` 独立清理阶段；清理阶段失败/取消仍执行、任一非 passed 继续剩余步骤、未登记句柄 query/cleanup skip、同句柄重复 cleanup 预检拒绝） | api §5.4.3；design §15.4/§15.8 | P2-1、P2-3 |
| C3 | 写步骤证据存在规则（`evidence_gate@1` 公式不变，新增 `data`/`api`/`screenshot` 判定与 `dom`/`file` 禁止；清理回读参与覆盖/证据） | api §5.4.2 第 7 条；design §15.4/§15.11 | P2-2、P2-3 |
| C4 | `writePlanFor` 生产注入、`WritePlanExecution.dispose`、写会话生命周期、编译失败预检收口；写任务执行阶段开始写 `last_safe_state=EXECUTING` | api §5.4.3/§6.3；design §15.6/§15.8；db §9.3 | P2-3、P2-4 |
| C5 | 写审批增量：`environment` 按项目环境解析（仅 v2 审批校验，旧审批 legacy 跳过）、可选 `capability_hashes`、`--all` 取测试点∪写用例能力并集、resume 复核 | api §6.4/§5.6；design §15.7 | P2-4 |
| C6 | `task cancel` 四组合（默认/`--resumable` × 无/有活动执行器；默认残留>0 → `BLOCKED`+`blocked_irreversible`，仅无残留 `CANCELLED`）、`cancel.request.json`、`CANCEL_REQUESTED` 退出码、终态 `--resumable` 拒绝、`task.json.cleanup`/`cancellation` 统一字段；`task resume` 写阶段恢复 | api §2.3/§6.3/§6.5/§5.6/§7；design §15.8/§15.12 | P2-4、P2-6 |
| C7 | `aitest/cleanup-ledger@1`（含 `cleanup.readback`）、`aitest/write-closure@1`（精确计数/`readback` 聚合/`cases[].status/completed`）、`aitest/write-plans@1`、`aitest/cancel-request@1` 四个 Schema 与 DTO 表（Schema 24） | api §5.9；design §15.8/§15.9；db §9.1/§9.3；README §5 | P2-1、P2-3、P2-4、P2-6 |
| C8 | eval 写夹具：`execution_mode`/`execution`/`write_approval`、生产写依赖注入、`write_success_rate` 写闭环健康口径、B1/B2/B4/B5 方案（tag 过滤无句柄回读、`cleanup.readback`、B2 restore 先于 delete、create readback `article.slug exists`） | api §6.10/§5.8；design §15.10 | P2-5 |
| C9 | 兼容矩阵、示例/Schema 清单（示例 6 新 1 改）、错误码零新增声明、版本常量 `contract-v2`、行为变更登记（默认取消残留阻塞、活动执行器协作取消、checkpoint、`write_success_rate` 写闭环健康口径） | api §0.3/§8/§9/§10/§11.2；db §9.4；design §15.12 | P2-1、P2-7 |
| C10（rev 6） | 句柄模板唯一口径 `${<handle>.result.<JSON 字段路径>}`；句柄上下文根暴露 `result`/`input`/`before`；不支持 `${<handle>.<字段>}` 简写；允许变量与禁 `${secret:...}` 不变；能力文件模板作用域 `${result...}`/`${input...}` 区别写明；§15.4/§15.10 旧示例修正；仓库 `examples/write-case.example.yaml` 旧简写随 RE-1001-34 改写并同步归档 | api §5.4.3；design §15.4/§15.5/§15.10 | RE-1001-34、AE-1975、AE-1976 |
| C11（rev 6） | plan/design 能力上下文：`capability_table` 项目能力结构化（capability/available/summary/effect/reversible/scope/inputs/readback/cleanup/restore，全部从项目 capabilities/*.yaml 派生，内核不硬编码项目词）；能力步骤契约与相位规则同步注入 `capability_guidance`/`constraints`；design 不依赖 `untrusted_materials`；`caseSchemaForDesign.input` 描述改 `${<handle>.result.<path>}`；不改变既有必填字段与不变量 | api §4.4.2/§4.4.3/§5.4.1；design §15.5 item 1–3 | RE-1001-34、AE-1975、AE-1976 |
| C12（rev 6） | G4/编译校验边界：能力输入键与必填；只读 `expect` 单对象与允许键（拒绝 `json` 数组/`assertions`/未知键，不静默忽略）；写步骤禁 `expect`；`expect_rejection` 形态；模板已声明句柄与唯一写法；`cleanup_data` 引用与重复；统一 `case_static_invalid`、不新增错误码；G4 重试耗尽 `BLOCKED/case_static_invalid`；`compileWriteCase` 预检同口径且不发写请求；仅限能力步骤/写用例 | api §5.4.3；design §5.1 G4/§15.5 item 4 | RE-1001-34、AE-1975、AE-1976 |
| C13（rev 6） | plan/design 相位一致性：`write_sandbox` 仅 `needs_write=true`、非写阶段仅 `needs_write=false`、`needs_write=true` 仅在允许写时规划；`planBuilder` 确定性归一 + `planValidator` 不变量；design 按 phase/`needs_write` 取批且 `coverage_map` 覆盖选中 | api §4.4.2/§4.4.3；design §4.3/§5.1 G3/§15.5 item 2–4 | RE-1001-34、AE-1975、AE-1976 |
| C14（rev 7） | 只读批次能力表达与动作字段边界：只读批次用只读动作表达读能力（`http_get` 需 `path`/`url` + `expect`；内核不硬编码项目路径）；`capability`/`input`/`handle`/`expect_rejection`/`idempotency_key` 仅允许写用例能力步骤 `seed_data`/`cleanup_data`，只读动作携带任一 → G4 `case_static_invalid`；plan `capability_requirements` 含读能力不改写只读批次；G4 动作必填字段前置校验（至少 `http_get` 需 `path` 或 `url`，与 `parseCaseDefinition` 同口径），G4 拦截并进入设计重试一次，仍失败 `BLOCKED/case_static_invalid`，不延迟到 auto-confirm `validation_failed` | api §4.4.2/§4.4.3/§5.4.3；design §4.3/§15.5 item 3/4 | RE-1001-36、AE-1975、AE-1976 |
| C15（rev 7） | 写用例证据门禁与 G4 证据类型兼容：`evidenceGate` 对写能力步骤运行期 `seed`/`query`/`cleanup`（含 `expect_rejection`）实现 §5.4.2 规则 7 的 `api`/`data` 存在判定（跳过/缺状态/空回读仍缺失）；G4 增加 `evidence_plan.items[].type` × 绑定步骤动作兼容性校验，与 `evidenceGate` 共用单源动作→证据类型映射（只读动作保持 v1 口径；`data` 绑定 `http_get`、`dom`/`file` 绑定能力步骤 → G4 `case_static_invalid`）；`legacyAdapter.inferEvidenceTypes` 对齐共享映射（D-099 选项 A：`assert_* → data`，含 `assert_json` 补入 `DATA_STEP_ACTIONS`；授权更新 `legacyAdapter.test.ts:314` 期望并按 §一.6 登记）；`evidence_gate@1` 公式/计数不变 | api §5.4.2 规则 3/7、§5.4.3；design §15.5 item 4 | RE-1001-36、AE-1975、AE-1976 |
| C16（rev 7） | 版本与兼容：不升 `contract-v3`（只读批次能力表达澄清 + G4 语义校验收紧 + 写用例证据门禁口径落实，不改 v1/v2 既有字段语义）；错误码零新增（复用 `case_static_invalid`）；无 Schema 字段变更（24 Schema / 23 示例不变）；只读 v1 动作语义/`case_hash` 不变；`db-change.md` 无变更保持 rev 4；归档 rev 7 同步归 RE-1001-36；兼容/回滚见 api §9、design §15.12、README §4/§9.2 | api §0.3/§9/§11；design 头部/§15.12/§15.17；README §4/§9.2 | RE-1001-36、AE-1975、AE-1976 |
| C17（rev 8） | 写用例证据放置生成约束（R3-1）：`evidence_plan.items[]` 不得以 `step_id` 引用位于任一 `expect_rejection` 之后的主步骤（`required=true/false` 均禁止）；可绑定 `expect_rejection` 自身、恒执行 `cleanup.steps[]`（含只读 `seed_data` 回读）或位于所有 `expect_rejection` 之前的主步骤；G4 与 `compileWriteCase` 同口径 `case_static_invalid`（设计重试一次后 `BLOCKED/case_static_invalid`）；`evidence_gate@1` 公式与 §5.4.2 规则 1/7 不变，seeded/clean 均须 `evidence_completeness >= 0.95` | api §5.4.2 规则 7 旁注、§5.4.3；design §4.3/§15.5 item 3/4/§15.10 | RE-1001-38、AE-1975、AE-1976 |
| C18（rev 8） | 写用例清理回读强制（R3-2）：`cleanup.steps[]` 至少 1 个只读能力回读步骤（`action: seed_data` 且能力 `effect=read`）；缺失 → G4/`compileWriteCase` `case_static_invalid`（设计重试一次后 `BLOCKED/case_static_invalid`）；不改变 `write_success_rate` 公式、`post_cleanup_*` 口径与清理阶段继续语义；不新增错误码 | api §5.4.3；design §15.5 item 3/4/§15.9 | RE-1001-38、AE-1975、AE-1976 |
| C19（rev 8） | judge 证据路径口径澄清（R3-3）：`EvidenceRef` 相对路径按项目目录解析、与 CLI cwd 无关；`judgeCase`/`judgeCaseWithTriage` 调用须传 `projectDir`；不新增字段/错误码；实现修复（`engine.ts:2105-2116` 传 `projectDir: context.projectDir`）与 UT 归 RE-1001-38 | api §5.4.2 规则 3；design §15.11/§15.12/§15.13 | RE-1001-38、AE-1975 |
| C20（rev 8） | 版本与兼容/backlog：不升 `contract-v3`；错误码零新增；无 Schema 字段变更（24 Schema / 23 示例不变）；`db-change.md` 无变更保持 rev 4；旧「仅试/手工」写用例若触发新规则需按新口径调整（影响面限 `work/` 评估夹具与历史/临时任务；无数据迁移；回滚为代码与文档同退）；R3-4 登记 backlog RE-1001-39（后端研发，unstaged）；归档 rev 8 同步归 RE-1001-38；兼容/回滚见 api §9、design §15.12、README §4/§9.3 | api §0.3/§9/§11；design 头部/§15.12/§15.13/§15.17；README §2.3/§4/§9.3 | RE-1001-38、AE-1975、AE-1976、RE-1001-39（backlog） |

> **版本说明（rev 6）**：`contract-v2` rev 6 属口径澄清、能力上下文加法与校验边界收紧，不改变 v1/v2 既有字段语义，**不升 `contract-v3`**（依据 D-088/D-089）；不新增 ErrorCode/reason_code；无 Schema 变更（`capability_table`/phase 规则为 Brain 上下文与校验口径，不改存储 DTO）；`examples/write-case.example.yaml` 的旧句柄简写随 RE-1001-34 改写为 `${<handle>.result.<path>}` 并同步归档 MANIFEST 与冻结 SHA；`db-change.md` 无变更保持 rev 4（doc `4e62817d-6035-4312-bd67-05c7bb6ac0ea` rev 5）。兼容/回滚见 api §9 与 design §15.12 的 rev 6 行。

> **版本说明（rev 8）**：`contract-v2` rev 8 属写用例证据放置与清理回读生成边界收紧、judge 证据路径口径澄清，不改变 v1/v2 既有字段语义，**不升 `contract-v3`**（依据 D-104/D-105/D-106）；不新增 ErrorCode/reason_code；无 Schema 字段变更（Schema 24 / 契约示例 23 不变）；`examples/write-case.example.yaml` 与契约示例已满足 rev 8 规则，无需变更；`db-change.md` 无变更保持 rev 4（doc `4e62817d-6035-4312-bd67-05c7bb6ac0ea` rev 5）。兼容/回滚见 api §9 与 design §15.12 的 rev 8 行。

## 4. 四类冻结面自检（contract-v2 增量）

| 冻结面 | 结论 | 依据 |
|---|---|---|
| 端点 | 无未处置 TBD：`task cancel` 四组合（默认/`--resumable` × 无/有活动执行器）状态/响应/退出码/`task.json` 收口明确；`task resume` 写阶段恢复与 legacy 审批明确；`eval run` 写夹具自动确认与零条目指标口径明确；无新增命令 | api §2.3/§6.3/§6.5/§6.10 |
| DTO | `task.json` `cleanup`/`cancellation`/`artifacts.write_*`、`cleanup-ledger@1`、`write-closure@1`、`write-plans@1`、`cancel-request@1`、`write-approval.capability_hashes`、`evaluation-fixture` 写字段、`test-case-v1` 步骤字段均有类型/必填/默认值/枚举，并与 `schemas/v1/` 24 个 Schema 一一对应 | api §5.4.3/§5.6/§5.9；db §9.1；README §6 |
| 错误码 | **零新增** ErrorCode / reason_code；新增场景映射表（含 `blocked:tool`、步骤级 error code 不入 registry） | api §8 注；design §15.11 |
| 鉴权 | 写授权四点、写审批、`capability_hashes`、`environment` 解析（legacy 豁免）、凭据只走能力模板 `${secret:env|file:...}`、用例输入/`idempotency_key`/`expect` 禁 secret 引用 | api §3/§6.4/§5.4.3；design §15.6/§15.7 |

> **rev 6 自检**：端点无新增/变更；DTO 无存储字段变更（新增 `capability_table` 项目能力结构化条目与 `capability_guidance` 规则属 Brain 上下文，`case_schema.input` 描述修正）；错误码零新增（新增校验统一 `case_static_invalid`，相位越界复用 `plan_write_out_of_phase`）；鉴权/凭据规则不变（句柄模板唯一写法与禁 secret 重申）。**兼容/回滚**：旧写用例含 `${<handle>.<字段>}` 简写或 `expect` 的 `json` 数组/`assertions`/未知键时，rev 6 后 G4/编译统一报 `case_static_invalid` 需改写；只读 v1 用例与 `case_hash` 不变；无 Schema/数据迁移；回滚为代码与文档同退（P2 未发布，影响面仅 `work/` 评估夹具与历史/临时任务）。

> **rev 7 自检**：端点无新增/变更；DTO 无存储字段变更（仅 G4 语义校验与 `evidenceGate` 存在判定口径；`evidence_plan.items[]` 字段未变）；错误码零新增（只读动作字段/必填/证据兼容校验统一复用 `case_static_invalid`）；鉴权/凭据规则不变。**不升 `contract-v3` 理由**：rev 7 为只读批次能力表达澄清、G4 语义校验收紧与 §5.4.2 规则 7 既有写用例口径落实，不改 v1/v2 既有字段语义、`case_hash` 或 Schema 主版本；按既有修订流程升 rev。**兼容/回滚**：旧生成/手写只读用例在只读动作上携带 `capability`/`input`/`handle`/`expect_rejection`/`idempotency_key`、`http_get` 缺 `path`/`url`、或 `evidence_plan` 类型与绑定动作不兼容（`data` 绑定 `http_get`、`dom`/`file` 绑定能力步骤）→ rev 7 后 G4 统一报 `case_static_invalid` 并进入设计重试，需改写；只读 v1 动作语义与 `case_hash` 不变；写用例能力步骤证据按规则 7 判定（不再恒缺失）；无 Schema/数据迁移；回滚为代码与文档同退（P2 未发布，影响面限 `work/` 评估夹具与历史/临时任务；`legacyAdapter` 推理映射随 RE-1001-36 对齐）。**Q63（G1 返工，D-099 裁决选项 A 已收敛）**：维持 rev 7 单源映射 `assert_* → data` 与 `dom` 绑定 `assert_*` → G4 `case_static_invalid`（所有 `source.kind` 一致，不设 `legacy_import` 来源作用域例外）；RE-1001-36 授权更新 `legacyAdapter.test.ts:314` 期望 `dom`→`data`（保留 `:318` G4 通过作为替代保护并补替代断言，PR 描述按 §一.6 逐条登记）；`assert_json` 纳入映射并同步补入 `DATA_STEP_ACTIONS`；`legacy_import` 归一输出中 `assert_*` 预期项 `evidence_type` 与合成 `evidence_plan.items[].type` 由 `dom` 变 `data`，历史/在途用例需重新导入（影响面限历史/临时任务，P2 未发布）；运行期 `evidenceGate` 的 `data` 判定已接受 `assert_*`，不回归。详见 `design.md` §15.13。

> **rev 8 自检**：端点无新增/变更；DTO 无存储字段变更（`evidence_plan.items[]` 字段未变；仅 G4/编译静态校验、judge 证据路径口径澄清与 `evidenceGate` 判定输入 `projectDir` 的既有参数传递）；错误码零新增（复用 `case_static_invalid`）；鉴权/凭据规则不变。**不升 `contract-v3` 理由**：rev 8 仅收紧写用例生成/手写静态边界并澄清既有证据路径意图，不改 v1/v2 既有字段语义、`case_hash` 或 Schema 主版本。**兼容/回滚**：旧生成/手写写用例若在 `expect_rejection` 之后主步骤绑定 `evidence_plan.items[]` 或 `cleanup.steps[]` 缺少只读能力回读 → rev 8 后 G4/`compileWriteCase` 统一报 `case_static_invalid` 并进入设计重试，需按新口径调整（旧「仅试/手工」用例同样适用）；`evidence_gate@1` 公式、§5.4.2 规则 1/7、`write_success_rate`/`post_cleanup_*`、只读用例语义与 `case_hash` 不变；无 Schema/数据迁移；回滚为代码与文档同退（P2 未发布，影响面限 `work/` 评估夹具与历史/临时任务）；R3-4 登记 backlog RE-1001-39，第四轮 seeded 补跑沿用既有隔离夹具并在证据披露。

## 5. Schema / 示例变更清单

> **rev 6 说明**：Schema 不变（24 个）；契约示例数量不变（23 个），但 `examples/write-case.example.yaml` 仍为旧句柄简写 `${article.slug}`（:111/:121/:129），随 RE-1001-34 改写为 `${<handle>.result.<path>}` 并同步 `docs/contracts/contract-v2/` MANIFEST 与 `tests/contract/contract-archive.test.ts` 冻结 SHA（G1 Q60）。

> **rev 7 说明**：Schema 不变（仍 24 个）；契约示例数量不变（仍 23 个），`examples/test-case.example.yaml` 与 `examples/write-case.example.yaml` 无需改写（`examples/` 字段结构未变）；rev 7 修订为语义校验与 Brain 上下文规则（`capability_guidance`/`constraints`/`action_reference`/`evidence_plan_rule`），不改 Schema/示例；`docs/contracts/contract-v2/` 归档 rev 7 同步、`MANIFEST.json` 与 `tests/contract/contract-archive.test.ts` 冻结 SHA 更新由 RE-1001-36 完成。

> **rev 8 说明**：Schema 不变（仍 24 个）；契约示例数量不变（仍 23 个）；rev 8 仅收紧写用例 G4/编译静态校验（证据放置、清理回读）并澄清 judge 证据路径口径，不改 Schema/示例字段。既有 `examples/write-case.example.yaml` 已满足 rev 8 两条规则：`evidence_plan.items[]` 绑定 `s1–s5` 与清理回读 `qc1`，无任何证据绑定位于 `expect_rejection`（`s5`）之后的主步骤；`cleanup.steps[]` 含只读 `seed_data` 回读 `qc1`（`capability: article.list`），`cleanup.always_run: true`。`docs/contracts/contract-v2/` 归档 rev 8 同步、`MANIFEST.json` 与 `tests/contract/contract-archive.test.ts` 冻结 SHA 更新由 RE-1001-38 完成。

**Schema（`schemas/v1/`，唯一源；20 个 v1 原有含 4 修改 + 4 新增 = 24；冻结后由 P2-1 实现并更新 MANIFEST）**

| 文件 | 类型 | 变更摘要 |
|---|---|---|
| `write-approval.schema.json` | 修改 | 可选 `capability_hashes: [{ capability_id, sha256 }]` |
| `evaluation-fixture.schema.json` | 修改 | 可选 `execution_mode`、`execution`、`write_approval: { approved_by, approval_ref? }` |
| `task-state.schema.json` | 修改 | 可选 `cleanup`、`cancellation`、`artifacts.write_plans_dir`、`artifacts.write_closure`；`version.contract_version` enum `["contract-v1","contract-v2"]` |
| `test-case-v1.schema.json` | 修改 | `$defs.step` 增加可选 `capability`/`handle`/`input`/`expect`/`expect_rejection`/`idempotency_key` 声明；`cleanup.items` 保持 object |
| `cleanup-ledger.schema.json` | 新增 | `aitest/cleanup-ledger@1`（条目含 `cleanup.readback`） |
| `write-closure.schema.json` | 新增 | `aitest/write-closure@1`（`cases[].status/completed`、`cleanup` 四计数、`readback` 四计数） |
| `write-plans.schema.json` | 新增 | `aitest/write-plans@1` |
| `cancel-request.schema.json` | 新增 | `aitest/cancel-request@1` |

- `src/contracts/constants.ts`：`SCHEMA_FILES` 20→**24**、`SCHEMA_IDS` 增 4 项；`CONTRACT_VERSION` 冻结后置 `contract-v2`；`src/contracts/types.ts`、`src/orchestrator/taskStore.ts` 同步。
- 旧 `task.json`（`contract-v1`）、旧 `write-approval`、旧 `cleanup-ledger.json`（无 `schema`）、旧 `WritePlan`（无 `expect_rejection`/`cleanup_steps`）保持合法/可读。

**示例（`examples/`，契约示例 17→23：6 新 + 1 改）**

| 文件 | 变更 | 校验 |
|---|---|---|
| `write-case.example.yaml` | 新增：写用例（能力步骤 + `expect_rejection` 说明 + cleanup 回读） | `test-case-v1` Schema + G4 |
| `cleanup-ledger.example.json` | 新增：`aitest/cleanup-ledger@1` | `cleanup-ledger` Schema |
| `write-closure.example.json` | 新增：`aitest/write-closure@1`（含 `readback`/`cancel`/`resume`/`completed`） | `write-closure` Schema |
| `evaluation-fixture-write.example.yaml` | 新增：写评估夹具（`execution_mode`/`execution`/`write_approval`） | `evaluation-fixture` Schema |
| `write-plans.example.json` | 新增：`aitest/write-plans@1` | `write-plans` Schema |
| `cancel-request.example.json` | 新增：`aitest/cancel-request@1` | `cancel-request` Schema |
| `write-approval.example.json` | 修改：增补 `capability_hashes` | `write-approval` Schema |

## 6. `test:contract` / `check:generic` 影响清单（P2-1 实现）

| 测试/脚本 | 变更 |
|---|---|
| `tests/contract/contract-archive.test.ts` | 契约归档指针切到 `docs/contracts/contract-v2/`（含 `MANIFEST.json` 与 24 Schema/23 契约示例清单）；`contract-v1/` 归档保持只读留档（不再要求其 MANIFEST 覆盖后续变化的 `schemas/v1`/`examples`，或新增独立 v1 归档校验） |
| `tests/contract/contract-text.test.ts` | `CONTRACT_FILE` 切 v2；校验 `状态` 文本、无未处置 TBD、`CASE_ACTIONS_V1` 常量不变、`check:generic` 计数（含新 Schema） |
| `tests/contract/dto-schema.test.ts` | `CONTRACT_FILE` 切 v2；新增 `CleanupLedger`/`CleanupLedgerEntry`/`WriteClosure`/`WritePlans`/`CancelRequest` 等 DTO 表规则；既有表（`TestCaseV1`/`TaskState` 等）与 v2 Schema 逐项对照 |
| `tests/contract/schema-examples.test.ts` | Schema 数 20→24；`EXAMPLE_SCHEMAS` 增 6 个新示例并更新示例目录覆盖断言；新增 `write-approval`/`evaluation-fixture` 写字段校验用例 |
| `tests/contract/error-registry.test.ts` | 切 v2 契约文本（§2.2/§8 与 v1 逐字一致，零新增码）；无需改 `errorRegistry.ts` |
| `scripts/check-generic.mjs` | 扫描新增 Schema `.json`（24 个）与契约文档；保持禁用词表不放宽；新文档/示例不得含凭据/内网地址/个人数据/项目绑定词 |

## 7. 实现任务卡（供拆解员路由；全部 L2）

| 任务 | 范围/文件 | 依赖 | 验收/证据 | 预估 | 难度与依据 | 资源 |
|---|---|---|---|---|---|---|
| **P2-1 契约层增量、Schema/示例与契约测试** | `schemas/v1/`（4 改 4 增，总 24）、`src/contracts/constants.ts`/`types.ts`、`examples/`（6 新 1 改，契约示例 23）、`docs/contracts/contract-v2/` + `MANIFEST.json`（G1 冻结后）、`tests/contract/*` | G1 通过 + contract-v2 冻结；可与 P2-2 并行 | `npm run test:contract` 全绿（24 Schema、新示例、DTO↔Schema 含 4 新 DTO、无未处置 TBD、归档 MANIFEST）；`check:generic` 0 命中；v1 归档只读留档 | 0.5–1 天 | **L2**：契约/DTO/Schema 变更 + 契约测试 | Node；无浏览器 |
| **P2-2 项目能力表、plan/design 可见性与 G4 写用例校验** | `src/plan/{capability,planBuilder,planValidator}.ts`、`src/design/{designPipeline,staticValidate,caseCompiler}.ts`、`src/execute/capabilityOutlet.ts`、`src/orchestrator/{stages,engine}.ts`、`src/contracts/types.ts` | P2-1（types/schema） | 单测：能力表合并/冲突、plan/design 上下文含项目能力、`readonly` 禁写测试点、G4 写用例通过/只读拒绝/能力 claim 校验/`expect_rejection` 句柄规则/`cleanup_data` 引用规则/`seed_data` 与 `cleanup.steps` 覆盖及证据类型；既有 1533 单测全绿；增量覆盖 ≥90% | 1 天 | **L2**：跨模块（plan/design/execute 能力表）+ 契约语义 | Node；无浏览器 |
| **P2-3 写用例解析、编译器、applyRunner 独立清理阶段与账本/指标回读** | `src/core/{caseRunner,writePlan,applyRunner}.ts`、`src/execute/{writeCaseCompiler(新),cleanupLedger,taskExecutor}.ts`、`src/types.ts`、`src/eval/collect.ts`（写闭环健康口径，可拆 P2-5） | P2-1、P2-2 | 单测：编译映射（steps/cleanup_steps 分离、`cleanup_steps` 动作白名单/能力/句柄/重复 cleanup 预检）、校验错误清单、模板/禁 secret（含 Q37）、`body_contains` 语义、旧用例哈希不变、`expect_rejection` 预期 4xx/意外 2xx 正常写回读+清理/状态不符、`cleanup_data` 与 `query` 未登记句柄 skip（query skip 不计 `post_cleanup_total`）、**主步骤失败/取消后清理阶段仍执行且任一 cleanup/query 非 passed 后继续剩余步骤**（回读进 `post_cleanup_readback`、回读失败=产品 fail、cleanup 失败=blocked 残留）、清理回读传播 `cleanup.readback`、取消步骤边界+清理+teardown；`computeWriteMetrics`/`entrySucceeded` 写闭环健康口径（若拆给 P2-5 则验收在 P2-5）；增量覆盖 ≥90% | 2–2.5 天 | **L2**：核心执行/安全/账本 + 新模块 | Node；fake write driver |
| **P2-4 生产注入 `writePlanFor`、写审批增强、取消/恢复协议与 write-closure** | `src/execute/writePlanRuntime.ts`（新）、`src/orchestrator/cancelRequest.ts`（新）、`src/commands/writeExecutionDeps.ts`（新）、`taskCmds.ts`（共享组装 + `--resumable`）、`engine.ts`（执行阶段开始写 `last_safe_state=EXECUTING`、取消四组合/`CANCEL_REQUESTED`+退出码、协作清理阶段、partial RunResult、`--all` 能力并集、legacy 审批环境规则、resume 复核、`write-closure` 含 `readback`/`completed`、`task.json.cleanup/cancellation`）、`approvals.ts`、`orchestrator/index.ts`/types | P2-3 | 单测：生产工厂（Fake session）、会话 dispose、写锁顺序、环境匹配、`capability_hashes` 不匹配、旧审批 legacy 跳过环境/哈希、resume 复核、`--resumable` 前置（无写用例/未执行/终态拒绝）与两路径、默认 cancel 无活动执行器=`CANCELLED`（residue==0）/`BLOCKED`+`blocked_irreversible`（residue>0）、活动执行器=`CANCEL_REQUESTED`→`CANCELLED` 或 `BLOCKED`、首用例前取消仍生成 closure 且 resume 成功、`write-closure` 计数公式/`cases[].completed`、`task.json.cleanup` 与 `cleanup_summary` 同形（含 `pending`/`readback`）、残留阻塞；既有 cancel/resume 测试全绿；增量覆盖 ≥90% | 1.5–2 天 | **L2**：编排状态/审批/并发/清理安全关键 | Node；fake session |
| **P2-5 eval 写夹具与 B1/B2/B4/B5 夹具/证据** | `src/eval/{runner,fixtures,collect}.ts`、`src/commands/evalCmds.ts`（`write_approval` 自动确认 `--all` 并集+resume、`computeWriteMetrics` 写闭环健康口径）、`work/eval-suites/rw-a2-write/`（4 变体 clean/seeded + suite）、`work/projects/realworld/capabilities/`（含 `cleanup.readback`、`rw.articles.list` tag 查询、create readback `article.slug exists`；非仓库）、评估报告 | P2-4 | 单测：写夹具确认/缺 `write_approval` 不假通过/`write_success_rate` 写闭环健康口径（零条目、意外 2xx 写回读、seeded 4xx 无提示、B5 缺 title）/指标门禁；真实报告 B1/B2/B4/B5：clean pass、seeded fail+product_defect、false_pass=0、residue=0、write_success_rate=1、证据 ≥0.95 | 1–1.5 天 + 真实跑数小时 | **L2**：跨评估入口/夹具/真实环境 + 判定力 | Node + RealWorld 本地底座 + Brain 端点 + 第二账号令牌 env；pids 红线 |
| **P2-6 真实联调取证：A1 写闭环五件套 + D-057 cancel/resume** | 少量修复 + RealWorld clean 任务流水线运行（含写闭环功能点）+ `task cancel --resumable` 中途取消（含首个写用例执行中场景）+ `task resume`；`work/` 证据归档 | P2-4（可与 P2-5 并行） | A1 写闭环判据（design §15.9）+ D-057 判据（design §15.8）全部满足：`COMPLETED`、`residue=0`、`attempted==ok`、`readback.post_cleanup_total>=1` 且全 passed、`write-closure` 完整（含 `completed=false/true`）、写用例 verdict pass、证据门禁 pass | 0.5–1 天 | **L2**：真实端到端 + 证据门禁 + 写安全 | Node + RealWorld + Brain；pids ≤2 重型并发 |
| **RE-1001-34（AE-1984）P2-6 取证缺陷修复与 rev 6 对齐** | 按 rev 6 实现缺陷修复 1–4：`src/plan/{capability,planBuilder,planValidator}.ts`（结构化能力条目/相位归一/不变量）、`src/design/{designPipeline,staticValidate}.ts`（能力上下文、`caseSchemaForDesign.input` 描述、G4 同口径、按 phase/needs_write 分批）、`src/execute/writeCaseCompiler.ts`、`src/core/{template,applyRunner}.ts`（句柄模板唯一写法与校验）、`work/eval-suites/rw-a2-write/requirements/rw-a2-write.md`（补 G2 必需段，D-088）、`examples/write-case.example.yaml`（旧句柄简写改写为 `${<handle>.result.<path>}`）、`docs/contracts/contract-v2/` + `MANIFEST.json`（rev 6 归档同步）、`tests/contract/contract-archive.test.ts`（`FROZEN_V2_DOC_SHAS` 冻结 SHA 随 rev 6 归档更新） | RE-1001-33（G1 通过 + baseline-v4 发布） | 单测覆盖 rev 6 全部新增校验/归一分支；`test:contract`/`check:generic` 通过；既有单测不回归；增量覆盖 ≥90%；AE-1975 按 rev 6 重跑取证 | 1–1.5 天 | **L2**：跨 plan/design/execute + 契约归档 | Node；无浏览器 |
| **RE-1001-36（rev 7 后端修复与归档对齐）** | 按 rev 7 实现：`src/core/caseRunner.ts`/`src/design/staticValidate.ts`（共享步骤必填校验与只读动作字段归属拦截）、`src/design/staticValidate.ts`/`src/judge/evidenceGate.ts`（单源动作→证据类型映射、G4 `evidence_plan` 兼容校验、写能力步骤 `seed`/`query`/`cleanup` 规则 7）、`src/design/designPipeline.ts`（只读批次能力表达、字段边界与证据映射提示词）、`src/design/legacyAdapter.ts`（按 D-099 选项 A 对齐共享映射：`assert_* → data`、含 `assert_json`、移除 `DOM_ACTIONS` 推导；所有 `source.kind` 一致；按授权更新 `legacyAdapter.test.ts:314` 期望并补替代断言）、`src/execute/writeCaseCompiler.ts`（复用写用例校验口径）、`docs/contracts/contract-v2/` + `MANIFEST.json`（rev 7 归档同步）、`tests/contract/contract-archive.test.ts`（`FROZEN_V2_DOC_SHAS` 随 rev 7 归档更新） | RE-1001-35（G1 通过 + baseline-v5 发布） | 单测覆盖 rev 7 全部新增校验/映射分支（`http_get` 缺 path/url、只读动作携带能力字段、`data` 绑定 `http_get`、写能力步骤 `api`/`data` 存在/缺失/跳过/空回读、G4↔门禁映射一致、legacy `assert_* → data`）；`test:contract`/`check:generic` 通过；既有单测不回归（按 D-099 授权更新 `legacyAdapter.test.ts:314` 期望 `dom`→`data`，保留 `:318` G4 通过断言作为替代保护，补断言 `data` 绑定 `assert_*` 通过、`dom` 绑定 `assert_*` 报 `case_static_invalid`；PR 描述按工作区 §一.6 逐条登记）；`assert_json` 纳入共享映射并同步补入 `DATA_STEP_ACTIONS`；增量覆盖 ≥90%；AE-1975 按 rev 7 重跑取证 | 1–1.5 天 | **L2**：跨 design/judge/legacy + 契约归档 | Node；无浏览器 |
| **RE-1001-38（rev 8 后端修复与归档对齐）** | 按 rev 8 实现（D-104/D-105/D-106）：`src/design/staticValidate.ts`（G4 写用例证据放置校验：`evidence_plan.items[]` 不得引用任一 `expect_rejection` 之后主步骤；`cleanup.steps[]` 至少 1 条只读能力回读）与 `src/execute/writeCaseCompiler.ts`（预检同口径、不发写请求）、`src/orchestrator/engine.ts`（judge 调用传 `projectDir: context.projectDir`，R3-3）、`docs/contracts/contract-v2/` + `MANIFEST.json`（rev 8 归档同步）、`tests/contract/contract-archive.test.ts`（`FROZEN_V2_DOC_SHAS` 随 rev 8 归档更新）；对应 UT（R3-1 证据放置合法/非法 `case_static_invalid`、R3-2 缺失清理回读 `case_static_invalid` 与含只读回读通过、R3-3 judge 证据按项目目录解析/与 cwd 无关） | RE-1001-37（G1 通过 + baseline-v6 发布） | 单测覆盖 rev 8 新增校验与 judge 路径分支；`test:contract`/`check:generic` 通过；既有单测不回归；增量覆盖 ≥90%；AE-1975 第四轮仅补跑 seeded B1/B2/B4/B5（clean 4/4、A1、D-057 已 pass 保留不重做） | 0.5–1 天 | **L2**：跨 design/execute/judge + 契约归档 | Node；无浏览器 |
| **P2-7 文档/收口支持（可并入 P2-1）** | `docs/`、README/CHANGELOG、契约索引/版本锚回填、db-change 归档同步 | P2-1..P2-6 | 文档与代码/契约一致；`test:contract`/`check:generic` 通过 | 0.25–0.5 天 | **L1**（如仅文档/配置；若含契约测试调整按 L2 并入 P2-1） | Node |

> 路由建议：G1 复审通过后先并行 P2-1、P2-2；P2-2 完成后 P2-3；P2-3 完成后 P2-4（P2-5 单测可与 P2-4 并行准备）；P2-4 后 P2-5/P2-6；最后收口。单需求在途 ≤4。所有任务单仓库 `aitest`，分支基于根分支 `agent/feature/ae-1877`，子任务 PR 目标根分支；增量覆盖率 ≥90%（对比根分支）；不删/跳过既有 UT；注释按规范自检。
>
> **rev 8 路由/backlog（D-104/D-105/D-106）**：G1 通过后先由 **RE-1001-38**（后端修复）按 rev 8 实现 R3-1/R3-2/R3-3 + 契约归档 rev 8 同步 + UT；合并后 **AE-1975（P2-6 第四轮）** 仅补跑 seeded B1/B2/B4/B5（clean 4/4、A1、D-057 已 pass 保留不重做）；**AE-1976（P2-7 文档同步）** 按 rev 8 新口径同步；**RE-1001-39**（R3-4 项目级登录态缓存跨任务/任务内污染；后端研发，backlog/unstaged）本轮不修，第四轮 seeded 补跑沿用既有隔离夹具并在证据披露，根收口前由拆解员决定提升或留作后续改进；**AE-1982** 保持 backlog 不并入。

## 8. S4 缺口（Q25/Q26/Q30/Q31/Q32）处置归属

| 缺口 | 归属 | 说明 |
|---|---|---|
| Q25/Q26 | 本任务（contract-v2）+ P2-2/P2-3/P2-4 实现 + P2-5/P2-6 取证 | 写能力步骤/编译/生产注入/能力表可见性/cancel-resume 全部关闭 |
| Q30（部分）/Q37 | P2-3 关闭 Q37（步骤 `input`/`expect`/`idempotency_key` 禁 `${secret:...}`）；Q30 值级脱敏留后续 | 不改脱敏算法；能力模板凭据引用保持 |
| Q31 | 后续（G）；非 P2 阻塞 | 维持 S4 登记 |
| Q32 | 已知限制（G）；不改只读守卫 | 写闭环夹具不依赖登出点击 |
| Q5（局部脱敏） | 后续评估；P2 沿用现有检测/拒绝逻辑 | 夹具避免敏感回读值 |

## 9. G1 自检清单（rev 4）

- [x] baseline-v2 / contract-v1 核对：输入齐全；contract-v1 rev 7 与仓库归档一致；P2 增量只做加法（旧 `case_hash` 不变、只读语义不变）；G1 返工 Q1–Q15、复审 Q16–Q21 与收尾 Q22–Q25 逐条修订（§2/§2.1/§2.2 索引）。
- [x] 四类冻结面（端点/DTO/错误码/鉴权）无未处置 TBD；错误码零新增；Schema 24 个与 4 个新文件/DTO 表一一对应。
- [x] 代码事实逐条引用 `aitest@4a2831a:path:line`（design §15.2）。
- [x] 兼容与回滚有结论（design §15.12、db-change §9.4、api §9）；行为变更（默认取消残留阻塞、活动执行器协作取消、`--resumable`、checkpoint、`write_success_rate` 写闭环健康口径含 pending=0/非空回读）明文登记。
- [x] D-057 与 A1 写闭环取证格式（含 `readback` 聚合、`completed`、未登记句柄 skip）、B1/B2/B4/B5 评估方案（tag 过滤无句柄回读、`cleanup.readback`、B2 restore 先于 delete）、实现任务卡、S4 缺口归属齐全。
- [x] 已知边界显式登记（B5 UI 渲染、Q30/Q31/Q32、eval reset/第二账号令牌），未写成已确认。
- [x] G1 代码评审员复审通过（contract-v2 rev 5 及以前）→ 拆解员发布 contract-v2 并归档 `docs/contracts/contract-v2/` → 派实现任务。

### 9.1 rev 6 自检（RE-1001-33 / D-088/D-089）

- [x] 裁决 1–4 全部落文档：句柄模板唯一口径与示例修正（C10）；plan/design 结构化能力上下文与能力步骤契约注入（C11）；G4/编译统一校验边界（C12）；plan/design 相位一致性（C13）。
- [x] 示例与正文一致：`design.md` §15.4/§15.10 已无 `${article.slug}`/`${article.id}` 写法（统一 `${<handle>.result.<path>}`）；能力文件模板 `${result.*}`/`${input.*}` 作用域区别写明。
- [x] 无未处置 TBD；不新增 ErrorCode/reason_code；不升 `contract-v3`；`db-change.md` 无变更保持 rev 4。
- [x] 实现差异已实核并登记（`design.md` §15.2/§15.13、README §2.3）：现有 @d3ab500f 接受 `${article.slug}` 简写、G4 未校验输入/`expect` 键/模板、能力表无结构化摘要、相位未归一/分批；由 RE-1001-34 收敛。
- [x] 影响任务写入 §2.3：RE-1001-34（AE-1984）、AE-1975 重跑、AE-1976 文档同步、AE-1982 保持 backlog 不并入。
- [x] G1 返工 Q60–Q62 收敛：Q60 仓库 `examples/write-case.example.yaml` 改写与 `contract-archive.test.ts` 冻结 SHA 同步归 RE-1001-34，design §15.4 不再声称与当前仓库示例对齐、README §5 不再写「无示例变更」；Q61 api §9 / design §15.12 / 上节 §4 增 rev 6 校验收紧兼容/回滚行；Q62 相位归一明确覆盖任一非写阶段（`readonly`/`api_data`/`visual_a11y`）。
- [x] 代码评审员 G1 独立复审 pass → 拆解员核对并发布 baseline-v4（D-092）→ 放行 RE-1001-34（PR #23 合并，D-094）。

### 9.2 rev 7 自检（RE-1001-35 / D-096/D-097）

- [x] 裁决 1–2 全部落文档：只读批次能力表达与动作字段边界（C14）；G4 动作必填字段前置校验与设计重试/收口（C14）；写用例能力步骤证据门禁 `api`/`data` 判定（C15）；G4↔`evidenceGate` 单源动作→证据类型映射与不兼容 G4 拦截（C15）。
- [x] 正文/示例一致：`api-contract.md` §5.4.2 规则 3/7 与 §5.4.3 动作/证据表一致；`design.md` §15.5 item 3/4 与提示词规则一致；无未处置 TBD。
- [x] 不新增 ErrorCode/reason_code；无 Schema 字段变更（24 Schema/23 示例不变）；不升 `contract-v3`；`db-change.md` 无变更保持 rev 4（doc rev 5）。
- [x] 兼容与回滚结论写入 §4/§9.2 与 `api-contract.md` §9、`design.md` §15.12；影响面限 `work/` 评估夹具与历史/临时任务。
- [x] 实现差异实核并登记（`design.md` §15.2/§15.13、§2.3）：G4 缺动作字段/必填/证据映射校验、`evidenceGate` 未识别运行期 `seed`/`query`/`cleanup`、`legacyAdapter` 将部分 `assert_*` 推导为 `dom`、design 提示词缺规则；由 RE-1001-36 收敛并同步归档 rev 7。
- [x] 影响任务写入 §2.3：RE-1001-36（后端修复）、AE-1975（P2-6 第三轮重跑）、AE-1976（P2-7 文档同步）、AE-1982 保持 backlog 不并入。
- [x] G1 返工 Q64（建议）：`api-contract.md` §5.4.2/§11.2 与 README §2.3 统一为 `readback.request.status`/`readback.expect_rejection.status` 路径。
- [x] G1 返工 Q63（重要，已按 D-099 裁决选项 A 收敛）：`legacyAdapter.test.ts:303-319` 与 rev 7 证据映射冲突已按 D-099 回填处置（`design.md` §15.2/§15.5 item 4/§15.13/§15.14、README §2.3/§4/§7）——维持单源映射、`legacyAdapter` 对齐共享映射、授权更新 `:314` 期望并补替代断言（PR 按 §一.6 登记）、`assert_json` 补入 `DATA_STEP_ACTIONS`、`legacy_import` 归一用例需重新导入；G1 复审通过、D-100 发布 baseline-v5、RE-1001-36 合并（PR #24 / `321097e6`；D-101/D-102）。
- [x] 代码评审员 G1 独立复审 pass → 拆解员核对并发布 baseline-v5（D-100）→ 放行 RE-1001-36（PR #24 合并 `321097e6`，D-101/D-102）。

### 9.3 rev 8 自检（RE-1001-37 / D-104/D-105/D-106）

- [x] 裁决 1–3 全部落文档：写用例证据放置生成约束（C17）；`cleanup.steps[]` 至少 1 条只读能力回读（C18）；judge `EvidenceRef` 相对路径按项目目录解析澄清（C19）；R3-4 登记 backlog RE-1001-39 与版本/兼容结论（C20）。
- [x] 正文/示例一致：`api-contract.md` §5.4.2 规则 3/7 旁注与 §5.4.3 G4/编译校验表一致；`design.md` §4.3/§15.5 item 3/4/§15.9/§15.10/§15.11 与提示词/G4 规则一致；`examples/write-case.example.yaml` 与契约示例已满足 rev 8 规则（无需变更）；无未处置 TBD。
- [x] 不新增 ErrorCode/reason_code；无 Schema 字段变更（24 Schema / 23 示例不变）；不升 `contract-v3`；`db-change.md` 无变更保持 rev 4（doc rev 5）。
- [x] 兼容与回滚结论写入 §4/§9.3 与 `api-contract.md` §9、`design.md` §15.12：新增 G4/编译校验仅收紧写用例生成/手写静态边界，旧「仅试/手工」用例若触发新规则需按新口径调整（影响面限 `work/` 评估夹具与历史/临时任务，无数据迁移，回滚为代码与文档同退）。
- [x] 实现差异实核并登记（`design.md` §15.2 rev 8 代码事实 @321097e6 / §15.13、§2.3）：G4/`compileWriteCase` 未校验证据放置与清理回读、`engine.ts:2105-2116` judge 调用未传 `projectDir`；由 RE-1001-38 收敛并同步归档 rev 8。
- [x] 影响任务写入 §2.3：RE-1001-38（后端修复）、AE-1975（P2-6 第四轮仅补跑 seeded B1/B2/B4/B5）、AE-1976（P2-7 文档同步）、RE-1001-39（R3-4 backlog）、AE-1982 保持 backlog 不并入。
- [ ] 代码评审员 G1 独立复审 pass → 拆解员核对并发布 baseline-v6 → 放行 RE-1001-38。
