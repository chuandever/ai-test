# 变更记录

## P2 增量（contract-v2，2026-12-27）

按 `contract-v2` rev 9（baseline-v7，D-114/D-115/D-117）交付任务级写用例与写阶段清理/恢复；不升 `contract-v3`、不新增 ErrorCode/reason_code、无 Schema 字段变更（24 Schema / 23 契约示例不变），旧用例 `case_hash` 与只读语义不变。

### 写用例编译与执行

- 新增写用例确定性编译器：`seed_data` / `cleanup_data` 能力步骤编译为 `WritePlan`，清理步骤进入独立 `cleanup_steps[]` 阶段（主步骤失败/取消仍执行）；落盘 `tasks/<id>/write-plans/<case_id>.yaml` 与 `manifest.json`（`aitest/write-plans@1`）。
- `task start` / `task resume` 与 `eval run` 共同注入 `writePlanFor` 生产工厂，管理写会话生命周期与编译失败预检收口。
- G4 静态校验与编译器统一边界：句柄模板唯一口径 `${<handle>.result.<JSON 字段路径>}`、只读动作字段边界、写用例证据放置与 `cleanup_steps[]` 只读回读校验（违反报 `case_static_invalid`）。
- 写审批增量绑定可选的 `capability_hashes` 与执行环境；旧审批（无该字段）按 legacy 兼容。

### 取消 / 恢复与写闭环

- `task cancel` 四组合语义：默认取消 `residue==0` → `CANCELLED`（退出码 0），`residue>0` → `BLOCKED` + `blocked_irreversible`（退出码 3，可 resume 重试清理）；活动执行器持锁时写 `cancel.request.json` 并返回 `CANCEL_REQUESTED`（退出码 3）；支持 `--resumable` 与终态任务拒绝。
- `task resume` 复核写阶段检查点（`checkpoint.last_safe_state=EXECUTING`）并恢复执行。
- 清理账本 `cleanup-ledger.json`（`aitest/cleanup-ledger@1`）与写闭环证据 `write-closure.json`（`aitest/write-closure@1`）、`cancel.request.json`（`aitest/cancel-request@1`）落盘；`task.json` 新增 `cleanup` / `cancellation` / `artifacts.write_plans_dir` / `artifacts.write_closure`。

### 评估写夹具与 B1–B5

- `eval run` 支持写夹具（`execution_mode` / `execution` / `write_approval` 自动确认），按轮取最差覆盖/完整率门禁，报告汇总 `write_success_rate`、`evidence_completeness`、`false_pass`、`residue`。
- `write_success_rate` 按写闭环健康口径统计；rev 9 口径：零账本条目要求已执行且 `completed=true`、含 `expect_rejection`、`ledger_totals.writes === 0`、`post_cleanup_total >= 1` 且全部 `post_cleanup_readback[]` 条目已执行且有有效观测（回读断言 `passed`/`failed` 不单独决定闭环成功）。
- B1 / B2 / B4 / B5 clean 与 seeded 取证通过（分轮采集基线与证据见 `docs/iteration/2026-12-27-p2-closure.md`）。

### 证据判定与归因

- 失败步骤证据存在：写用例能力步骤 `data` 存在判定为绑定步骤已执行（`status ∈ {passed, failed}`，非 `blocked`；`readback.skipped=true` 视为跳过）且 `readback` / `assertions` 非空非占位（rev 9，D-114）。
- `expect_rejection` 失败报告与 triage 上下文：区分状态不符、状态命中但 `body_contains` 未命中与其他不符，并附响应体摘要/预览；triage `failed_steps[]` 含 `error` / assertions / `readback`（rev 9，D-115）。
- 工具构建来源 `tool_build{git_commit, artifact_sha256, source}` 写入运行元数据与评估报告；`artifact_sha256` 为入口产物 `dist/cli.js` 的 SHA-256（`dist/build-info.json`）。

### 文档与归档

- 新增 `docs/contracts/contract-v2/` 归档与 `MANIFEST.json`（4 篇冻结稿 + 24 Schema + 23 示例）；`contract-v1/` 保持只读留档；`docs/contracts/README.md` 记录归档索引、版本锚与口径。

## v0.6.0（2026-12-17）

补齐判定出口并重写 17 条只读用例；不放宽只读守卫，不新增真实写能力。

### 新增能力出口

- **`requires` 能力声明**：用例可声明 `cell_series_read`、`icon_segment_read`、`cross_source_compare`、`temporal_compare`、`trend_compare`、`export_read`；执行前对账能力注册表，缺任一能力时整条用例在第一步之前收口为 `blocked:tool / capability_missing:<code>`，不执行后续步骤；未登记能力名按校验错误拒绝。
- **`write: true` / `phase: 2` 阶段声明**：用例级或步骤级声明写动作后，只读轮在写步骤执行之前整条收口为 `blocked:tool / out_of_phase_write`，运行期仍不发出写请求；`read_only: false` 必须与写声明同时出现。
- **`assert_series_order`**：整列序列读取（含跨页合并）、`asc|desc|non-increasing|non-decreasing`、空值 `first|last|exclude`、未知档 `fail|exclude`、`value_map` 档位映射与 `compare_to` 状态多重集/换序比对；读不到整列时收口为 `capability_missing:cell_series_read`。
- **`assert_row_pattern`**：按行读取图标格数并与档位文案比对；读不到时收口为 `capability_missing:icon_segment_read`。
- **`assert_rows_in_set` / `assert_row_set`**：逐行取值集合校验与重置前后行集合比对。
- **`expect_no_request`**：交互窗口内的匹配请求计数；未开启响应捕获时按工具能力缺失收口，不用空采样证明“无请求”。

### 原因码

- 数据门禁拆分为 `data_not_backfilled`、`data_not_distinct`、`data_missing_tier`、`data_missing_threshold`；不再产出笼统的 `data_insufficient`。
- 账号来源支持 `data:<角色>#username|password`：清单缺少角色时产出 `blocked:data / data_missing_account`；`env:` 未配置仍为 `blocked:environment / credentials_missing`；清单未加载按配置错误处理，不猜成数据缺失。

### 统计与报告

- 执行期已失败时，未覆盖预期项不再推成 `primary_blocker`，改记 `verification.unverified`，`summary.unverified` 同步计数。
- `blocked_by_category` 只统计真正进入 blocked 的步骤；分类合计与 `blocked` 不一致时拒绝出报告。
- `report.md` 摘要增加“未判定”一行与未判定预期项清单。

### 用例与夹具

- `examples/r3-cases/cases/confirmed/` 重建 17 条用例（tc-01/03/04/05/06/07/08/09/10/11/12/14/15/16/17/18/19），每条声明 `expected_items` 并绑定真实步骤。
- `examples/r3-cases/expected/` 提供每条用例的本地桩页面运行结果，覆盖能力缺失、阶段外写、数据缺口与正常通过分支。
- 新增 `scripts/r3-fixtures.mjs` 与 `examples/r3-cases/server.mjs`，可在不访问内网的前提下重放夹具。

## v0.5.3（2026-12-17）

仅展示层与测试补齐，判定逻辑无行为变化；不新增原因码，不放宽守卫。

### 修复

- **CLI 运行摘要补齐两项哈希**：`case run` 的追溯行在需求驱动与外部用例两条分支上都输出 `file_sha256` 与 `case_hash`，缺哪项就省略哪项，不输出空标签；`report.md` 的追溯展示保持 v0.5.2 形态。

### 测试

- 新增「确认 → 运行门禁 → 运行」全链路用例：需求用例确认通过后，运行期产出 `blocked:tool / expected_items_missing`，覆盖此前不可达的分支组合。
- 新增夹具：`requirements` 为空且 `expected_items` 非空（tc-02 形态）的外部用例正常 `passed`，不因缺预期项门禁被阻断。

## v0.5.2（2026-12-17）

在 v0.5.1 基础上修正阻断原因码与能力产出点，使四类 `blocked` 都有可追溯的原生产出；不新增写能力，不放宽只读守卫，不改判定判据。

### 修复

- **只读守卫统一产出 `tool / write_guard`**：`caseDriver` 的点击、下拉、链接、悬停、按键、认证弹窗等所有守卫入口，以及 `caseRunner` 的链接守卫，都不再退化为通用 `blocked`。误拦与正确拦截可按同一原因码追溯，拦截行为本身不变（写操作仍被执行前拒绝）。
- **不可逆操作拒绝可分类**：写计划预检遇到未授权的不可逆/破坏性能力时，产出 `IRREVERSIBLE_DENIED`（`category=irreversible`、`reason_code=irreversible_action`），并把分类写入 blocker 与步骤错误；此前只给出 `capability_invalid` 且不带分类，`blocked:irreversible` 没有产出点。审计仍记为 `denied_by_policy`，写请求数与真实写次数均为 0。
- **下载未发生与下载失败分开**：点击触发下载在超时内没有收到下载事件时判 `blocked:tool / download_failed`，提示「下载动作未发生」；下载事件已触发但文件缺失、为 0 字节或哈希不符仍判 `failed`。空文件不再被当作下载成功，也不再进入证据目录。
- **外部用例确认与哈希可追溯**：
  - `case confirm` 不再强制 `requirement_ids`，外部用例可直接确认；需求驱动用例仍必须确认后才能执行。
  - 确认阶段不再拦截「缺 `expected_items`」等判定依据问题，改为在运行期由结果门禁产出结构化 `blocked:tool / expected_items_missing`，避免用配置错误收口；无断言用例仍在确认阶段拒绝。
  - 确认记录新增解析后用例哈希 `case_hash`；`traceability.case` 新增 `file_sha256` 与 `case_hash`，确认通过后 `hash_verified=true`，可用外部工具复算。报告同步展示两项哈希与校验结果。

### 行为差异

- 只读守卫拦截的原因码由通用 `blocked` 改为 `write_guard`；按原因码统计的历史结果需要按新码重算。
- 未授权不可逆能力的 blocker `code` 由 `capability_invalid` 改为 `IRREVERSIBLE_DENIED`，并带 `category` / `reason_code`。
- 0 字节下载从「成功落盘」改为 `failed`；如有合法的空文件导出，需要在用例中显式处理，不能依赖下载步骤的直接通过。
- 缺 `expected_items` 的需求用例此前无法确认，现在可以确认，但严格模式运行仍以 `blocked` 结束。

## v0.5.1（2026-12-15）

在 v0.5.0 基础上收紧只读策略边界、补齐环境类阻塞分类与报告追溯；不新增写能力，不改被测项目。

### 修复

- **POST 声明不再可放宽为“所有请求”**：`session_patterns` / `auth_post_patterns` / `read_post_patterns` 改为按 pathname 精确匹配或路径段前缀匹配；加载 `project.yaml` 时拒绝空串、通配、正则、`//`、站点根 `/` 与带查询串的声明，避免宽泛声明把真实写 POST 静默放行。
- **背景会话审计可追溯**：命中 `session` 的请求在审计中记录命中的声明原文。
- **声明地址下载逐跳校验**：每一跳发出前校验 `allowed_hosts`，最多 5 跳；越界或超跳判 `blocked:environment`（`host_not_allowed`），外部内容不落证据目录。
- **环境类失败可分类**：导航失败判 `navigation_failed`、导航被拦判 `navigation_blocked`、登录无法确认判 `login_unavailable`、登录页明确拒绝判 `credentials_invalid`、`http_get` 未声明期望状态码时的 4xx/5xx 判 `interface_not_ready`（声明了 `expect.status` 仍按断言比对）。这些错误在失败继续模式下立即停止。
- **主因与次要阻断**：`result.json` 增加 `primary_blocker` 与 `secondary_blockers[]`，主因按 `irreversible > environment > tool > data` 判定，次要项不改变主类；报告并列展示。
- **报告列出策略声明**：报告新增“本次生效的策略声明”，列出三类 POST 声明的实际取值（空列表写“无”）。
- **下载 MIME 不再自证**：优先取响应头，取不到按文件魔数嗅探，最后才用扩展名推断；`mime_source` 写入结果与 readback。服务端返回 HTML 而文件名为 `.csv` 时，`mime_contains: csv` 不再通过。
- **点击下载超限先校验后落盘**：先写临时目录，`max_bytes` 通过后才移入证据目录，超限时 `downloads/` 无残留。
- **文档解析健壮性**：解压前按中央目录校验条目数与解压大小（总量 64 MB、条目 1000、单条目 32 MB）；损坏 docx、非 zip 与畸形正文统一判 `blocked:tool`（`document_parse_failed`）。

### 迁移

- 截图默认模式自 v0.5.0 起为 `viewport`。需要整页证据的历史用例必须显式写 `mode: full`，否则升级后证据范围会静默变小。
- 检查存量用例：

  ```bash
  grep -rn "action: *screenshot" --include="*.yaml" --include="*.yml" cases examples | grep -v "mode:"
  ```

  本轮仓库内受影响的既有示例：`examples/demo-app/cases/` 下的演示用例与 `PROJECT_LAYOUT.md` 的截图步骤示例（均未写 `mode`，升级后按 viewport 截图）。外部项目需按上述命令自查并补 `mode: full`。
- 三类 POST 声明不再接受正则与子串写法（如 `/.*/`、`//`）。原有 `"/auth/"` 这类带尾斜杠的路径等价于 `"/auth"`；如使用过正则声明，请改写为明确的绝对路径。

### 变更

- `TOOL_VERSION` 升至 `0.5.1`。

## v0.5.0（2026-12-15）

在 v0.4.2 基础上补齐只读交互、下拉稳定性与交付取证能力；不实现写能力，不改被测项目。

### 新增

- **只读交互**：`hover`（悬停浮层）、`expect_value`（输入值相等/包含/正则回读，支持 `sensitive` 掩码）、`press`（Enter/Escape/Tab）、`auth_prompt`（页面内二次认证，凭据只从 `env:`/`file:` 引用读取）。
- **凭据引用注入**：`fill` 支持 `value_ref`；用例、结果与报告只保留引用、长度与掩码，引用缺失判 `blocked:environment`（`credentials_missing`）。
- **失效登录态复用**：`login` 探测已保存登录态，失效时记录并自动重新登录。
- **下拉与多选稳定性**：`select` 打开前关闭旧浮层，按当前触发器 `aria-controls`/`aria-owns` 限定可见选项；支持 `values` 多选逐项勾选（选项含复选框时勾选）；展开失败重试一次，`option_timeout_ms` 可配。
- **截图模式**：`screenshot` 支持 `viewport`（默认）/`full`/`element`，等待动画结束并记录元素 `bounding_box`，固定定位弹窗不再被整页拼接裁切。
- **失败后继续取证**：用例 `on_failure: continue_readonly` 或 `case run --continue-on-failure`，失败后继续执行只读步骤；认证失效、页面不可用、写拦截仍立即停止。
- **blocked 分类**：阻塞项增加 `tool`/`environment`/`data`/`irreversible` 分类与稳定 `reason_code`，结果与报告按分类计数。
- **背景会话审计**：项目可声明 `policy.session_patterns`，命中的 POST 记 `session` 并标 `background: true`，不计入写拦截；未声明的 POST 仍被拦截。
- **下载与文档比对**：`download`（点击或直接地址）、`expect_file`（存在/文件名/大小/哈希/MIME）、`expect_document`（文本包含、JSON 路径、CSV 与页面表格逐行比对、docx 正文抽取）。

### 变更

- `TOOL_VERSION` 升至 `0.5.0`。
- `case run` 新增 `--continue-on-failure`；`select` 支持 `values` 与 `option_timeout_ms`；`screenshot` 默认模式为 `viewport`（报告/探索截图仍为整页）。

### 测试

- 新增悬停、输入回读、按键、二次认证、下拉级联与多选、三种截图、失败继续、背景会话、下载与 CSV/docx 比对的单元与真实浏览器集成测试。
- 新增回归夹具：tc-06（单一厂家数据不足）、tc-07（组合筛选第二个下拉）、tc-08（多选勾选）、tc-11（hover 提示）、tc-17（输入边界回读）。
- 全量测试、typecheck、lint、build、通用性扫描与覆盖率见交付评论。

## v0.4.2（2026-12-14）

以 v0.4.1（`c2de4bd`）为基线的缺陷修复版本，只修筛选后读取异常被当作“行集合已变化”的假通过路径。

### 修复

- **筛选后 0 行不得判通过**：`data_probe` 在筛选后读取 `row_selector` 0 命中时，步骤与用例判 `blocked:tool`（`data_probe_unreadable`），`readback` 记录 `after_rows_total=0` 与 `after_rows_unreadable=empty`，不生成 `passed=true` 的数据区分力断言。
- **读取异常同义处理**：筛选后读取抛错时同样 `blocked:tool`，`readback` 记录 `after_rows_total=0` 与 `after_rows_unreadable=read_error`；不把异常当成“行集合已变化”。
- **合法空结果出口**：需要断言“筛选后无结果”时使用 `expect_count: 0`；不含 `data_probe` 的 `expect_count 0` 用例仍可判 `passed`，避免修复过度阻断。
- 筛选前 0 行、三类无区分力（取值不足/目标值不存在/前后行集合一致）、正例与 select/choose/click 三型行为保持不变。

### 变更

- `TOOL_VERSION` 升至 `0.4.2`。
- 测试与变更记录中的验收条目编号改为行为描述，便于脱离任务书阅读。

### 测试

- 新增筛选后为空、筛选后读取异常、click 型筛选后为空、合法空结果四组用例；既有三类反例、正例、筛选前不可读与 click 型回归全部保留。
- 全量测试、typecheck、lint、build、check:generic 通过；覆盖率与增量覆盖率见交付评论。

## v0.4.1（2026-12-14）

以 v0.4.0（`db86d3d`）为基线的返工版本，修复代码评审提出的判定与证据问题。不新增能力范围，不改写保护与只读策略。

### 修复

- **预期项逐项证据**：`verification` 新增 `expected_items_declared` 与 `expected_items[]`，每项包含 `id / description / criterion / step_ids / assertions[]（kind, expected, actual, passed）/ readback / manual_evidence / covered / reason`；`report.md` 新增「预期项证据」表，pass 时可直接读到每条预期用了什么断言、实际值多少。
- **回显不再算证据**：机器预期项的覆盖只接受 `assertions[]`；`click` 的 url、`select` 的 selected_text/value、`fill` 的 filled/value_length 等自动回显与 readback 只作诊断。`case validate` 拒绝的用例，`case run` 不再可能 passed。
- **交互证据有界归属**：交互步骤（`click`/`click_link`/`select`/`choose`/`fill`）的效果只能由其后、且中间无其他交互的第一个观测步骤承担；两个交互之间无观测时前者记 `evidence_insufficient`。导航/登录/截图不打断归属。
- **数据区分力三类判定**：筛选步骤支持 `data_probe`（`value`/`value_selector`/`row_selector`/`min_distinct`），记录筛选前值集合与行集合、筛选后行集合并判定：取值集合不足、目标值不在当前行集合、过滤前后行集合一致，三类均 `blocked:data`；筛选前数据读不到时 `blocked:tool`，不回落通过。
- **已脱敏值不再误报**：`evidence scan/pack` 对 `token=***`、`u_xxxxxxxx`、`Bearer ***` 等已脱敏值 0 命中；真实未脱敏值仍命中并拒绝打包。工具自身 `network.jsonl` 出现未脱敏凭据时直接拒绝，避免上游脱敏缺陷被带入证据包。
- **需求驱动用例必须有预期模型**：严格模式下 `requirement_ids` 非空且 `expected_items` 为空 → `blocked:tool`（原因码 `expected_items_missing`）；`--lenient` 只警告并标 `mode=lenient`；无需求关联的独立用例只给警告、不阻断。
- **迁移标记与确认门禁**：`case migrate` 输出带机器可读 `migration` 标记（schema/status/generated_at/generated_by/source_file/source_sha256），预期项描述带「迁移草稿」前缀且只映射已有断言；`case confirm` 对未显式 `--accept-migration` 的迁移草稿拒绝，确认记录保留迁移来源与确认人/时间。
- **响应不复用**：`expect_response` 只匹配当前交互窗口之后、尚未消费的响应；连续调用同一接口时不会命中上一条旧响应，匹配不到判失败。
- **探针目录隔离**：探针目录出现 `result.json`、`audit.jsonl`、`network.jsonl`、`console.jsonl`、`report.md`、`evidence.zip` 任一工具产物即拒绝打包；纯探针脚本正常收录。
- **控制台采集注释**：改为「避免把未采集误判为无错误」。

### 变更

- `TOOL_VERSION` 升至 `0.4.1`；示例需求草稿补齐 `expected_items` 与 `covers`，避免严格模式误杀。
- `case confirm` 新增 `--accept-migration`；`case migrate` 输出提示补齐遗漏子项。

### 测试

- 新增上述判定与证据问题的单元测试与回归夹具（`d4-filter-target-missing` / `d4-filter-rows-unchanged` / `d4-filter-positive`）。
- 全量测试、typecheck、lint、build、check:generic 通过；覆盖率与增量覆盖率见交付评论。

## v0.4.0（2026-12-14）

以 v0.3.5（`0349479`）为基线的功能版本，实现严格判定、网络与运行时观测、证据出口统一三项能力。不包含写能力与其余 OPT 项。

### 新增

- **严格判定**：用例支持 `expected_items`（逐条预期，`criterion: machine|manual`）与 `data_preconditions`（数据前提，`min_distinct`/`dimension`）。步骤用 `covers` 绑定预期项；`case validate` / `confirm` 严格模式逐条列出未覆盖预期、无证据步骤与未探测的数据前提。
- **数据区分力断言**：新增 `assert_data_distinct`，按选择器批量读取文本并要求至少 N 个不同值；不足时步骤与整条用例判 `blocked:data`，不得用“操作成功/行数不变”代替。
- **运行结果门禁**：严格模式默认开启；预期项未覆盖、人工项缺 `manual_evidence`、通过的步骤缺断言/回读时，整条用例只能以 `blocked` 结束，原因码为 `blocked:tool`（`expected_item_uncovered` / `manual_verification_required` / `evidence_insufficient`）。交互步骤的观测可由其后紧邻的断言步骤承担。
- **迁移开关与工具**：`--lenient` 仅用于历史用例过渡（证据缺口降为警告并记录在 `verification`）；`case migrate` 按已有断言/回读生成 `expected_items` 草稿，不覆盖已有声明。
- **响应捕获**：用例新增 `capture`（`response: declared|all|none`、`max_body_bytes`、`interfaces`），默认只捕获声明接口的 JSON 响应；新增 `wait_for_response` 与 `expect_response` 动作，支持状态、JSON 路径、长度、相等与包含断言；未命中响应判失败。
- **请求体与隧道解包**：捕获声明范围内的请求体；项目档案可声明 `network.tunnel`（`path_pattern` / `body_json_path` / `method_json_path` / `params_json_path`），审计与证据同时保留隧道地址与逻辑路径。
- **控制台采集**：`console` 错误与未捕获异常写入运行目录 `console.jsonl`；无错误时保留空文件。响应证据写入 `network.jsonl`，`result.json` 只保留状态、哈希与预览。
- **证据出口**：新增 `aitest evidence pack` / `aitest evidence scan`。打包输入为一个或多个工具运行目录与单独的外部探针目录；执行键值/URL/Cookie/文件名/账号脱敏、凭据模式扫描（命中即失败并给文件行号）、逐文件 `MANIFEST.sha256` 与 `index.md`（分区标注工具产物与非工具产物、响应体/控制台缺口）。缺 `result.json`/`audit.jsonl`、探针目录混入工具产物时拒绝打包。
- **报告**：新增“判定门禁”“网络捕获”“控制台错误”段落；`result.json` 增加 `verification`、`capture`、`network_file`、`console_file` 字段。

### 变更

- `case run`、`case validate`、`case confirm` 默认启用严格判定；历史用例需先 `case migrate` 并人工确认预期项，或显式 `--lenient` 过渡。
- `TOOL_VERSION` 升至 `0.4.0`；示例新增 `examples/demo-app/cases/items-expectations.yaml`。

### 迁移说明

1. 对历史用例执行 `aitest case migrate <file>`，生成 `<id>.migrated.yaml`；
2. 人工核对生成的 `expected_items` 语义（机械映射只保证“有断言的步骤有一条预期”），补充数据前提与人工确认项；
3. 放入 `cases/draft/` 后执行 `case validate`，按未覆盖项补齐断言/回读；
4. 需要捕获接口时在用例中声明 `capture.interfaces`，并把 `http_get` 之外的关键接口改成 `wait_for_response`；
5. 过渡期可对旧用例使用 `--lenient`，但结果会标记 `verification.mode=lenient`，不能作为严格模式验收依据。

### 测试

- 新增严格门禁、预期覆盖、数据区分力、响应捕获/隧道解包/截断、控制台采集、证据打包/扫描/清单的单元与集成测试。
- 回归夹具 `tests/fixtures/regression/`：tc-04/06/07/08 的旧假通过在严格模式下不得返回 passed；01/02/10 正常用例不被误杀。
- 58 个测试文件、568 个用例全部通过；覆盖率：语句 95.93%、分支 87.87%、函数 94.12%、行 96.45%；增量行覆盖率 95.52%（469/491，对比 v0.3.5 `0349479`）；typecheck / lint 通过。

## v0.3.5（2026-12-08）

以 v0.3.4（`545bd9f`）为基线的缺陷修复版本；v0.3.4 四件套冻结不改动。只修写保护的方法门禁与交付包边界，不新增能力、不放宽只读策略。

### 修复

- **只读/认证声明增加方法门禁**：`auth_post_patterns` 与 `read_post_patterns` 仅在 `POST` 时参与判定；`PUT` / `PATCH` / `DELETE` 即使 URL 命中声明路径也一律判为 `write`，由网络守卫 abort 并记 `decision=deny`。此前命中声明路径的非 POST 请求会被判为 `read`/`session` 并真正发出，审计也记为读取。
- **单测更正**：原断言把 `PUT /auth/token` 期望为 `session`，固化了上述缺陷；已改为 `write`，并补齐两条声明下 `PUT/PATCH/DELETE` 的断言。
- **交付包边界**：源码包排除整个 `logs/` 目录，运行证据只进日志/证据包；文档与单测中的真实账号、需求号前缀改为占位符，源码包不再携带真实项目信息。

### 测试

- `tests/unit/policy.test.ts` 覆盖两条声明 × `POST`（放行）与 `PUT/PATCH/DELETE`（写请求）。
- `tests/integration/demo.test.ts` 新增浏览器定向验证：声明 `/api/items` 后，同路径 `POST /api/items/query` 放行且审计 `effect=read / decision=allow`；`PUT/PATCH/DELETE /api/items/1` 全部被网络守卫拦截、审计 `effect=write / decision=deny`，服务端数据保持 3 条不变。

### 质量

- 53 个测试文件、503 个用例全部通过；覆盖率：语句 95.97%、分支 88.17%、函数 93.88%、行 96.56%；增量行覆盖率 100%（6/6，对比 v0.3.4 `545bd9f`）；lint / typecheck / check:generic 通过。

## v0.3.4（2026-12-08）

以 v0.3.3（`06bd8ee`）为基线的缺陷修复版本；v0.3.3 四件套冻结不改动。只修「无断言用例静默通过」、证据日志口径与测试隔离，不新增功能。

### 修复

- **无断言用例不再静默通过（Q-74）**：`case validate`、`case run` 与 `case confirm` 统一要求用例至少包含一个有效断言或回读（用例级或步骤级）；仅 `goto` + `screenshot` 的用例在三个入口都被拒绝并给出明确原因，`case run` 不再执行、也不再生成空断言的 `passed` 报告。
- **示例阻塞用例补齐观测步骤**：`examples/demo-app/cases/blocked-write.yaml` 在点击 `Delete` 前先断言列表可见。该用例仍以 `blocked` 结束，用于演示只读守卫，同时满足「可执行用例必须至少有一个有效断言或回读」。

### 证据与测试

- **日志口径统一（O-8）**：`logs/test.log`、`logs/coverage.log`、`logs/coverage-summary.json` 全部来自同一次最终全量运行（53 文件 / 501 用例），不再混入早先 497/499 用例的过期结果。
- **集成用例测试隔离**：`tests/integration/demo.test.ts` 的登录复用用例自建项目、自行保存登录态，单独运行该用例不再依赖前一个用例留下的 `projectDir`。

### 质量

- 53 个测试文件、501 个用例全部通过；新增用例覆盖严格断言门禁与步骤级回读。
- 覆盖率：语句 95.97%、分支 88.17%、函数 93.88%、行 96.56%；增量行覆盖率 100%（3/3，对比 v0.3.3 `06bd8ee`）；lint / typecheck / check:generic 通过。

## v0.3.3（2026-12-08）

以 v0.3.2（`de48615`）为基线的缺陷修复版本；v0.3.2 四件套冻结不改动。只修浏览器验证发现的模板参数覆盖与登录态复用问题，不新增功能。

### 修复

- **`init --template` 不再丢弃显式参数**：初始化顺序改为「模板先落默认值 → 显式参数最后覆盖」。`--base-url`、`--description`、`--read-post` 会写入最终 `project.yaml`；模板中的同名默认值只在用户未显式提供时生效。修复带模板建项目时只读 POST 白名单被清空、查询接口被误判为写请求的问题。
- **`case run` 的 login 步骤复用已保存会话**：与 `aitest login` / `explore` 使用同一判据——打开落地页后若未被带回登录页，直接复用登录态并跳过表单填写；登录态失效时自动重新登录。
- **凭据缺失不再误判失败**：无可用登录态且账号/口令引用缺失或环境变量未设置时，`case run` 的 login 步骤判 `blocked`，原因码 `credentials_missing`，退出码 3，不再记为 `failed`。

### 质量

- 53 个测试文件、499 个用例全部通过；新增用例覆盖模板默认值/显式覆盖、登录态复用、失效重登与凭据缺失阻塞。
- 增量行覆盖率 100%（45/45，对比 v0.3.2 `de48615`）；lint / typecheck / check:generic 通过。

## v0.3.2（2026-12-07）

以 v0.3.1（`49a7c22`）为基线的补正版本；v0.3.1 四件套冻结不改动。只补齐 Q-66 冲突口径、Q-70 严格拒绝与 E-1 真实需求证据，不新增功能。

### 修复

- **Q-66 显式参数冲突改为报错**：既有 `project.yaml` 为权威档案，`init --force`（含 `--template`）只补齐缺失文件、不写回档案。显式 `--base-url` / `--description` / `--read-post` 与既有值不一致时非 0 退出并提示直接编辑 `project.yaml`；一致时视为无操作；只有新建项目才写档案。
- **Q-70 无项目时严格拒绝需求引用**：无可用项目且用例含用例级或步骤级 `requirement_ids` 时，`case validate` 非 0 退出并说明无法校验需求引用；无需求引用的用例允许仅结构校验，但明确输出「仅结构校验，未校验知识引用/断言目标」并保留 `PROJECT_MISSING` 警告。

### 证据

- 新增 `logs/e1-real-requirement/`：真实报告类需求的 6 条草稿（正常/边界/异常各 2）、`case draft` 上下文包、需求条目与逐条 `case validate` 输出；草稿按修复后的回读规则校验，每条至少一个有效断言或回读。

### 质量

- 保留 v0.3.1 的 486 个用例，新增 2 个用例覆盖 Q-66 冲突/一致与 Q-70 三类场景，共 53 个测试文件、488 个用例。
- 增量行覆盖率 100%（27/27，对比 v0.3.1 `49a7c22`）；lint / typecheck / check:generic 通过。

## v0.3.1（2026-12-07）

以 v0.3.0（`24719ab`）为基线的缺陷修复版本；v0.3.0 四件套不改动。只修 M3 评审的阻塞缺陷与确认口径，不新增功能、不放宽只读策略。

### 修复

- **`init --force` 不再重置项目档案**：目标目录已有 `project.yaml` 时，改为以磁盘档案（`loadProject`）为基准，只补齐缺失文件；身份 ID、登录配置、环境、只读策略、写授权与问答状态全部保留。仅显式传入的 `--base-url`、`--description`、`--read-post` 覆盖对应字段，未提供时不改写档案（不再无条件重写 `project.yaml`）。`--template` 对已有档案同样只补文件、不套模板档案。
- **空回读不再产生假通过**：`readback: {}`、只有无效值的 readback、含未知名（拼写错误）的 readback 在 `case validate` 阶段即报错；`hasExpectation` 要求至少一个有效回读键。需求驱动用例必须至少有一个真实断言或回读，零观测不再判 passed。
- **步骤级需求关联纳入确认门禁**：`case confirm`、`case validate`、`case run` 门禁与 `project validate` 统一按「用例级 ∪ 步骤级」`requirement_ids` 判定。只在步骤上关联需求的用例，未确认时 `case run` 会拒绝；确认记录与用例列表展示并集。
- **确认必须真人执行**：`case confirm --by` 改为必填、不再回退到 `AITEST_OPERATOR` 或本机用户名；移除 `defaultOperator`。生成上下文与 README 改为「停下并请用户本人执行 confirm」，不再指示宿主 AI 自行确认。

### 改进

- `case validate` 在找不到项目时明确输出「仅结构校验」，并给出警告，不再显示为完整校验通过。
- `project validate` 遇到损坏的确认记录时记为错误并继续汇总其余检查；删除不可达的 `CASE_CONFIRMATION_MISSING` 分支。
- `req show` 列出历史版本明细并注明「历史仅保留元数据，不能按版本回溯正文」。
- `npm run package` 生成源码包时随附已提交的证据截图（不再按图片扩展名过滤），并校验源码包只含已提交文件，避免包内容与提交 SHA 不一致。

### 质量

- 回归基线：v0.3.0 的 477 个用例全部保持通过；新增 10 个用例覆盖上述修复与反例，移除 1 个已失效的默认操作者用例（`defaultOperator` 已删除），共 53 个测试文件、486 个用例。
- 增量行覆盖率 100%（67/67，对比 v0.3.0 `24719ab`）；lint / typecheck / check:generic 通过。

## v0.3.0（2026-12-07）

在 v0.2.20 基础上补齐「需求 → 用例草稿 → 人工确认 → 执行」闭环与第二个项目的接入机制。工具仍不调用任何大模型：宿主 AI 依据上下文包写用例，工具只做校验、确认、执行与留证。

### 新增

- **需求导入**：`aitest req add <file>` / `req list` / `req show <id>`。支持 md/markdown/txt，生成带 ID、来源、内容哈希与版本历史的需求条目；同 ID 内容变化时版本递增。
- **生成上下文包**：`aitest case draft --req <id> [--out <file>]`，输出 `aitest/case-draft-context@1`：需求正文、相关知识条目、能力/配方清单、用例 schema 与约束，供宿主 AI 编写草稿。
- **用例校验**：`case validate` 在 schema 之外校验需求/知识引用是否存在、断言与回读是否足够；未知引用拒绝执行。
- **人工确认门禁**：`case confirm <file|id> [--by]` 把草稿转为 `cases/confirmed/`，记录确认人、时间与内容哈希；草稿禁止 `case run`，确认后内容变化自动失效。
- **可追溯**：用例/步骤支持 `requirement_ids`、`knowledge_refs`；运行结果新增 `traceability`，报告输出「需求 → 用例 → 步骤 → 证据」链路与每步证据。
- **用例列表**：`case list` 查看草稿/已确认及确认状态；`case run` 支持传用例 id。
- **项目包接入**：`init --template <内置名或目录>`、`project template list`、`project validate`；新增内置 `web-readonly` 模板与变量渲染，项目包自检覆盖档案、目录、需求、知识、能力、用例与确认记录。
- 新增示例：`examples/demo-app/requirements/items-list.md` 与 5 个需求驱动用例草稿（正常/边界/异常）。

### 兼容与边界

- 未关联需求的既有独立用例保持原行为，可直接运行；需求驱动用例必须确认。
- 项目档案 schema 不变；旧项目缺少 `cases/*` 目录时首次确认会自动创建，`project validate` 以警告提示。
- 内核仍不含项目专名；需求/知识/用例全部属于项目数据；`npm run check:generic` 继续作为门禁。
- 一份真实报告类需求已导入并生成上下文与草稿；其站点执行需对应环境与账号，不代替用户浏览器验收。
- 第二个项目的真实接入（T-58/T-59）待用户指定系统后执行。

### 质量

- 53 个测试文件、477 个用例通过；lint / typecheck / check:generic 通过；覆盖率与增量覆盖率见 README（增量 97.23%）。

## v0.2.20（2026-12-07）

以 v0.2.19 为基线的缺陷修复版本；v0.2.19 四件套不改动。只修复模块页归属与审计 cookie 头脱敏，不放宽只读策略，不改变 T-21 判据。

### 修复

- **F-3 模块页归属（`--module <父项>`）**：模块命中面新增两项页面级信息——到达该页面的父项文案（`via.chain + via.text`，多级菜单按层级拼接）与页面面包屑文本。此前只匹配标题、URL、入口文案与 h1–h3，父项→二级项的页面（标题为外壳名、无 h1、二级项文案不含父项名）无法计入 `module_pages`。现在经父项悬停或点击到达的页面能按父项文案归属；不能仅靠面包屑归属的页面（例如普通链接进入、无 via）也能按页面面包屑归属。不可达模块仍为 `blocked` + `module_unreachable`，不把任意页面算作命中。
- **F-4 审计 cookie 头脱敏**：错误消息中夹带的 `cookie` / `Set-Cookie` 头统一按“值脱敏、保留键名”处理（`hi-lang=***; ds-id=***`），非 cookie 头保持原样；覆盖 Playwright 调用日志这类把请求头原样带进 `reason`/`detail` 的路径。`dssession` 等会话 cookie 仍按原敏感键规则脱敏，行为不变。

### 测试与证据

- 新增合成 fixture：一级入口 → 父项「模块 A」→ 二级项「页面 1/2/3」+ 面包屑入口；`--module 模块 A` → `module_pages ≥ 3`、`passed`、二级页 `depth=2`、零写；同一 fixture 指定不存在的模块仍 `blocked` + `module_pages=0`。
- 新增单元用例覆盖父项路径拼接、面包屑归属、不可达反例与 cookie 头脱敏（含无键值与 `Set-Cookie` 属性）。
- 示例项目 `--module 示例列表` 的既有模块深挖回归不回退。
- `logs/` 全部由 v0.2.20 CLI 重跑覆盖，运行 JSON 的 `tool_version` 为 `0.2.20`。

### 质量

- 47 个测试文件、426 个用例通过；lint / typecheck / check:generic 通过；覆盖率与增量覆盖率见 README。

## v0.2.19（2026-12-07）

以 v0.2.18 为基线的证据补全版本；v0.2.15 / v0.2.16 / v0.2.17 / v0.2.18 四件套均不改动。不改动功能，仅补齐日志一致性与反向验证证据。

### 修复

- **日志与版本一致**：重新生成 `logs/build.log`（不再残留旧版本编译头）、用本轮实际登录结果重写 `logs/login/summary.json`（对应本轮保留的 login-1/2/3、relogin 与 explore 用例，不再写旧的 10 次 run）。
- **反向验证补 vitest 形态**：新增临时对照用例，将 `src/core/redact.ts` 还原为 v0.2.15 后运行 `vitest`，RC-1 与 Q-49 各失败一条；恢复后同一用例全绿，日志见 `logs/reverse-verification-vitest.log`（临时用例不入库）。
- 账号 token 保持 v0.2.18 的加盐实现（`AITEST_REDACT_SALT` / `AITEST_HOME/.redact-salt` / 进程内随机），单测断言为「无明文 + `u_[0-9a-f]{8}` + 同账号相等 + 不同账号不等 + 口令仍 `***`」，不含固定 token 字面量。

### 测试与证据

- `logs/` 全部由 v0.2.19 CLI 重跑覆盖，运行 JSON 的 `tool_version` 为 `0.2.19`。
- 四类落盘 grep 0 命中与反向验证日志同包提供。

### 质量

- 47 个测试文件、417 个用例通过；lint / typecheck / check:generic 通过；覆盖率与增量覆盖率见 README。

## v0.2.18（2026-12-07）

以 v0.2.17 为基线的补丁版本；v0.2.15 / v0.2.16 / v0.2.17 四件套均不改动。仅补齐账号 token 的加盐要求，并补上审计落盘文件的断言，不改变探索范围与既有判据。

### 修复

- **账号 token 加盐（Q-49）**：账号值改为 `u_<sha256(盐+账号) 前 8 位>`，不再使用裸摘要，避免用常见用户名/工号字典反推。盐优先取 `AITEST_REDACT_SALT`，其次 `AITEST_HOME/.redact-salt`（权限 0600），不可写时退化为进程内随机盐；盐不写入项目目录、运行产物与日志。同一账号在 URL 查询串、对象键、纯文本三条路径得到相同 token，不同账号不同；口令等其余敏感值仍为 `***`。

### 测试与证据

- 新增盐来源优先级、盐文件生成与复用、配置目录不可写退化的用例；校验 token 不等于裸摘要、盐不出现在产物中。
- 用例级脱敏回归补 `knowledge/audit/events.jsonl` 断言，与 run `audit.jsonl`、`result.json`、`report.md` 一起做零命中检查。
- `logs/` 全部由 v0.2.18 CLI 重跑覆盖，`tool_version` 为 `0.2.18`；新增 `logs/redaction-grep.log` 四类落盘扫描与 `logs/reverse-verification.log` 反向验证记录。

### 质量

- 47 个测试文件、417 个用例通过；lint / typecheck / check:generic 通过；覆盖率与增量覆盖率见 README。

## v0.2.17（2026-12-07）

以 v0.2.16 为基线的返工版本；v0.2.16 四件套不改动。闭环 v0.2.16 复审的 Q-37–Q-42，不改变探索范围与既有判据。

### 修复

- **账号值可区分（Q-37）**：账号不再统一写 `***`，改为稳定不可逆 token `u_<sha256 前 8 位>`。同一账号在 URL 查询串、对象键、纯文本三条路径得到相同 token，不同账号不同；口令等其余敏感值仍为 `***`；重复脱敏结果不变。
- **响应体回显 SAML 参数（Q-40）**：对象键敏感集补齐 `par` / `SAMLRequest` / `SAMLResponse` / `SigAlg` / `Signature`。接口把查询参数原样回显到响应体时，`body_preview`、`result.json`、`report.md` 与审计同样落为 token / `***`；`state` 仍只按 URL 参数处理，避免误伤常见业务字段。
- **移除越界示例包（Q-39）**：`examples/sample-project/` 含真实框架类名与业务接口路径，已从仓库、源码包与便携包移除；包内对真实类名与接口路径的 grep 为 0。
- **登录页识别（Q-42）**：`login_path` 非根路径时也改为路径段序列匹配（`/en/login`、`/portal/sso/login` 命中，`/report/login-help`、`/report/sso/login-help` 不命中），不再使用子串比较。

### 测试与证据

- **测试 fixture 命名（Q-41）**：`tests/integration/button-menu.test.ts` 与 `tests/unit/explore.test.ts` 中的业务名称改为 `模块 A` / `模块 B`，与合成路由、选择器保持一致，测试语义不变。
- **本地证据重跑（Q-38）**：`logs/module-*`、`logs/login/*`、`logs/demo/*` 全部由本轮 v0.2.17 CLI 重跑覆盖（旧 `logs/t21r3-*`、`logs/module-truncated-*` 为 v0.2.14 遗留，已删除）；新增 `logs/redaction/` 四类落盘产物与 `logs/redaction-grep.log` 扫描输出。fixture 脚本随日志保存在 `logs/fixtures/`。
- 新增账号 token 一致性/可区分性、响应体回显 SAML 参数、非根路径段匹配的回归用例。
- 删除/跳过既有用例：无。

### 质量

- 47 个测试文件、413 个用例通过；lint / typecheck / check:generic 通过；覆盖率与增量覆盖率见 README。

## v0.2.16（2026-12-07）

以 v0.2.15 为基线的脱敏与识别修复版本；v0.2.15 四件套不改动。不改变探索范围、只读判据与既有写能力口径。

### 修复

- **SAML 签名参数脱敏**：URL/查询参数敏感集补充 `sigalg` / `signature`。绝对地址、相对地址与文本中的查询串三处生效；键名按大小写与百分号编码归一后识别，`SigAlg` / `SIGNATURE` / `Sig%41lg` 均会被替换为 `***`。
- **账号字段按键脱敏**：对象键敏感集补充 `username` / `user`（含嵌套与 camelCase，如 `userName`），`previewSafe`、`body_preview`、`error.message` 三条文本路径同样按键兜底；错误消息里夹带的 JSON 片段与表单键值（如 `username=alice`）也会被替换。普通业务字段（`pageIndex`、`code`、`username_ref` 等）不受影响。
- **登录页 URL 匹配收紧为路径段匹配**：`/sso/login`、`/login`、`/signin`、`/sign-in` 仍识别为登录页，`/report/login-help`、`/report/signin-guide` 等业务页不再误判。

### 测试

- 新增 `SigAlg` / `Signature` 在绝对地址、相对地址、文本查询串与编码键名下的脱敏用例。
- 新增 `username` / `user` 对象键（嵌套、camelCase）、表单文本、错误消息与业务字段不误伤的用例。
- 新增用例级回归：响应体回显账号时 `result.json`、`report.md` 与审计均无账号原文；运行产物写入路径对 `body_preview` 与 `error.message` 中的账号做按键兜底。
- 新增登录页路径段匹配用例（含 `/report/login-help`、`/report/signin-guide` 不再判登录页）。
- 测试 fixture 的名称改为合成命名（`menu-parent*`、`hover-*`），不携带任务编号或框架类名；测试语义不变。
- 删除/跳过既有用例：无。

### 质量

- 47 个测试文件、410 个用例通过；lint / typecheck / check:generic 通过；覆盖率与增量覆盖率见 README。

## v0.2.15（2026-12-07）

以 v0.2.14 为基线的缺陷修复版本；v0.2.14 四件套不改动。修复真站复验暴露的三项缺陷，并补齐示例项目包声明；探索范围与既有判据不变。

### 修复

- **悬停子项不再因队列重建被丢弃**：返回页面后重新快照时，悬停产生的子项不按“当前浮层不可见”判失效；点击前先按父项重新悬停恢复浮层，只有父项本身不存在时才丢弃与清理去重键。修复后 `--module` 可产出模块页（`module_pages ≥ 1`）。
- **失效登录态不再被当作可复用**：会话有效性同时按 URL 登录模式（`/sso/login`、`/login`、`/signin` 等）与可见口令框判定；复用后若仍停在登录页会自动执行正式登录。`explore` 只落到登录页时判 `blocked`（`login_required`），不再假通过。
- **审计 URL 账号与票据脱敏**：URL/查询参数脱敏清单补充 `username` / `user` / `par` / `SAMLRequest` / `SAMLResponse` / `code` / `state`；审计、报告与 `result.json` 共用同一套规则，普通业务字段（如 `pageIndex`）不受影响。

### 示例项目包

- 新增 `examples/sample-project/`：声明结构不可识别的折叠菜单父项（`explore.hover_parent_selector`）与查询语义的只读 POST（`policy.read_post_patterns`），README 说明“结构不可识别的菜单需项目包声明”。该示例包在 v0.2.17 已移除。

### 测试

- 新增悬停子项离开页面再返回后仍可点击的回归（还原旧逻辑即失败）、父项消失时丢弃子项的负例、失效登录态下 `login`/`explore` 重登、无 `login` 字样的登录页识别、仅登录页时 `login_required`、账号与票据脱敏等用例。
- 新增 `isHoverParentPresent` 单元用例与登录落地页判定的单元用例。
- 删除/跳过既有用例：无。

### 质量

- 47 个测试文件、403 个用例通过；lint / typecheck / check:generic 通过；增量行覆盖率 98.46%（64/65 行）。

## v0.2.14（2026-12-07）

以 v0.2.12 为基线的返工版本；v0.2.12 四件套不改动。仅修复复审提出的 Q-1 / Q-2 / Q-3，不改变探索范围与 T-21 / R25 判据。

### 修复

- **浮层入队路径一致**：页内状态切换后的链接与按钮入队同样过滤 portal / overlay 项，浮层与常驻操作条不再经该路径进入普通点击队列。
- **浮层识别与页面证据分离**：body 顶层定位容器区分 hover 浮层（portal：悬停期间新出现或带菜单语义）与常驻操作条（overlay：页面本体）。两者都保留在 `pageLinks` / `buttons` / `skipped_write_buttons` 证据中；标记只影响悬停发现与候选入队，不再从页面证据整体剔除。
- **不静默截断**：通用父项达到 `hover_probe_limit` 时记录 gap，包含跳过数量与被跳过父项文案；模块同名/前缀与结构父项仍不占通用上限。

### 测试

- 新增页内状态切换不点击固定操作条按钮的回归（移除过滤即失败）。
- 新增固定 / 静态操作条的链接、按钮与写入口证据一致性回归（重新按容器剔除即失败）；portal popup 改为 hover 时动态挂载 body 并保持通过。
- 通用父项上限用例断言「跳过 3 个」及父项文案（移除记录即失败）。

### 质量

- 46 个测试文件、391 个用例通过；lint / typecheck / check:generic 通过；增量覆盖率见交付说明。

## v0.2.12（2026-12-07）

以 v0.2.11 为基线的返工版本，只补 Q-36（Q-30 的验收口径）；v0.2.11 四件套不改动。

### 修复

- **结构优先于类名**：子菜单父项按结构识别（`li:has(ul)`、`[aria-haspopup]`、`[aria-expanded]`），内核不再写死任何框架类名；框架特有的自定义结构继续用项目级 `explore.hover_parent_selector` 声明。
- **portal popup 采集**：悬停后重新取快照，并把 body 顶层独立浮层（portal popup）内的可见可交互项纳入发现；浮层项按 portal 标记只参与悬停发现，不进入普通页面跳转队列。识别不依赖类名或 ARIA 角色。
- **父项上限不再静默截断**：`--module` 同名/前缀父项与结构选择器识别的父项优先探测且不占通用上限；通用父项上限由 `explore.hover_probe_limit` 配置（默认 8）。

### 测试

- 新增无框架类名的 `li:has(ul)` 与 `[aria-haspopup]` + 独立 portal popup 的真实浏览器集成用例；临时移除结构选择器或 portal 采集时用例失败。
- 新增模块同名父项优先、结构父项不受上限、通用上限可配置的单元用例。

### 质量

- 46 个测试文件、389 个用例通过；lint / typecheck / check:generic 通过；增量覆盖率见交付说明。

## v0.2.11（2026-12-07）

以 v0.2.9 为基线的返工版本；v0.2.9 四件套不改动。v0.2.10 已撤回，本版不复用该版本号。

### 修复

- **起始页模块计数**：起始页也参与 `--module` 匹配并计入 `summary.module_pages`；`base_url` 或导航配方直接落到模块页时 `module_pages≥1`、`status=passed`，不再误报 `module_unreachable`。
- **早停归因**：探索因 `--max-pages` 或时间预算提前结束时，模块未命中的消息与建议改为“本次未覆盖到”，并提示可调整的上限参数；不再把“本次没走到”写成“不可达”。边界截断时仍为 `blocked`，不改变 R25 判据。
- **模块页去重口径**：`module_pages` 按 `normalizeUrlKey` 去重，与页面访问去重口径一致，同页 hash 变体不再重复计数。
- **子菜单父项悬停发现**：`[aria-haspopup]`、`*submenu-title`、`li[class*=menu-submenu]` 与 `role=none` 的嵌套列表即使不在 `menu_selectors` 内也会作为悬停候选；父项与可交互后代按菜单语义处理，悬停后出现的可见子项入队继续探索。自定义结构用 `explore.hover_parent_selector` 声明；悬停失败仍按「未悬停父项 / 未展开子菜单 / 不可见 / 超时」区分。
- **`--relogin` 使用全新会话**：`login --relogin` 与 `explore --relogin` 不再加载已保存的登录态，直接以无状态上下文打开登录页；登录表单不可填写时给出明确原因与处理建议，而不是只抛超时。

### 测试

- 新增起始页命中模块的正例（单元 + 真实浏览器集成）、“页数上限导致未覆盖”的归因用例、失效候选去重键清理的正反回归（临时删除清理逻辑时用例失败）。
- 新增 `role=none` 子菜单父项与项目级 `hover_parent_selector` 的真实浏览器集成用例；新增有效登录态下 `login --relogin` 完成登录的用例（移除修复后用例失败）。

### 质量

- 46 个测试文件、384 个用例通过；lint / typecheck / check:generic 通过；增量覆盖率见交付说明。

## v0.2.9（2026-12-07）

以 v0.2.8 为基线的返工版本；v0.2.8 的两个包与 bundle 不改动。

> 交付更正：13:50 的 v0.2.9 构建（提交 `cc4f8d6`）未包含 R25，已作废，其 sha256 不再复用；期间按“递增版本”口径产出的 v0.2.10 构建同样撤回。本版为唯一有效的 v0.2.9，替代 13:50 交付。

### 修复

- **折叠菜单悬停发现**：探索时对当前页面的非链接菜单项做一次短暂悬停探测，悬停后才渲染的二级项按“父项关系”入队；点击前按稳定键重新悬停父项，恢复已折叠的子菜单。
- **跨状态候选重建**：项目判态规则识别到页面状态切换（含正反向）时，丢弃切换前的候选队列与稳定键缓存，按新快照重新入队并重新悬停父项；不再复用切换前的键与可见性。
- **换页菜单入队**：换页后按新快照把该页菜单项入队一次（按页面与稳定键去重），新页面的一级图标按钮不再永远停留在候选之外。
- **失效候选重入队**：丢弃失效候选时同步清理去重键，页面恢复后同键候选可再次入队。
- **失败原因细分**：新增「未悬停父项」「未展开子菜单」，与「不可见」「超时」等区分；悬停父项失败时跳过对应子项并记录缺口。
- **登录态复用**：`aitest login` 先探测已有 `storageState` 与落地页，有效时直接以 `reused / skipped` 退出（exit 0），不再重复填写登录表单；新增 `--relogin` 强制重登，登录态失效时自动回到正式登录。
- **模块产出校验**：探索结束后按 `--module` 统计命中页面并写入 `summary.module_pages`；命中面纳入页面标题、地址、入口文案与一级小标题。
- **模块不可达不再假成功**：指定了模块但未产出模块页时，追加 `module_unreachable` 阻塞项与 `MODULE_UNREACHABLE` blocked 步骤，`status=blocked`，消息写明模块名。

### 质量

- 46 个测试文件、376 个用例通过；lint / typecheck / check:generic 通过；增量覆盖率见交付说明。

## v0.2.8（2026-12-07）

以 v0.2.7 为基线的返工版本；v0.2.7 及更早版本的两个包与 bundle 不改动（superseded）。

### 修复

- **截断预览脱敏**：`case run` 的 `body_preview` 改为先按键脱敏再截断；`redactText` 对截断或非法 JSON 增加按字段名的兜底，敏感键值不再以原文写入结果与报告。
- **页面守卫归一化**：注入守卫与语义层统一为 NFKC → 小写 → 删除全部空白（含 NBSP 与全角空格），「启 用」这类实测文案也会被页面层拦截。
- **凭据 Key 后缀**：`accessKey` / `secretAccessKey` / `privateKey` / `authKey` 等后缀纳入脱敏，`idempotency_key` 与状态码字段不误伤。
- **运行标识唯一**：`run_id` 精确到毫秒，同一秒内连续运行不再复用目录并覆盖 `result.json` / `audit.jsonl`。
- **证据完整性**：源码包附 `logs/coverage-diff.log`。

### 质量

- 46 个测试文件、367 个用例通过；lint / typecheck / check:generic 通过；增量覆盖率见交付说明。

## v0.2.7（2026-12-07）

版本号重发版本：内容与 v0.2.5 代码基线（提交 `542ce2c`）一致，仅同步版本号、包名与文档，并为 URL 片段脱敏补三条回归断言，不改运行代码。两套 v0.2.5 与 v0.2.6 均作废。**该版本已被 v0.2.8 取代。**

### 变更

- 版本号升级至 0.2.7；`package.json`、`TOOL_VERSION`、便携包 `app/package.json`、README 包名与 CHANGELOG 同步。
- 新增 URL 片段脱敏回归：仅片段、查询+片段、相对路径片段文本三种写法均断言密钥值不落盘。
- 审计仍保持两类口径（`denied_by_policy` / `internal_error`）。

### 质量

- 45 个测试文件、363 个用例通过；lint / typecheck / check:generic 通过；增量覆盖率见交付说明。

## v0.2.6（已作废）

该版本已交付但内容超出稳定重发范围，整体作废，不作为评审输入。

## v0.2.5（2026-12-07）

v0.2.4 复审返工版本；v0.2.4 两个已发布包不改动。**该版本已被 v0.2.7 取代；两套同名 v0.2.5 包均作废，内容不再作为评审输入。**

### 修复

- **动作文案归一化**：`isBlockedActionText` 使用独立归一化（NFKC + 小写 + 删除全部空白，含全角/不换行空格），页面实际文案 `启 用`、`启　用` 均能命中词表；共享 `normalizeText` 语义不变，URL/模式匹配不受影响。`运行` 与登录 `submit` 豁免保持。
- **键名脱敏归一化**：响应体键、URL 查询参数名、`json_path` 段统一按“解码 + NFKC + 小写 + 去非字母数字”归一化，覆盖 `accessToken` / `refreshToken` / `sessionToken` / `X-Auth-Token` / `data.accessToken` / `?accessToken=`；`key` 在 body 中也脱敏，`code` 仅 body 排除。
- **审计分类修正**：`denied_by_policy` 只用于策略引擎真实拒绝；cleanup/restore 回读不一致、teardown 网络/配置异常、写后回读校验失败记 `internal_error`；不再出现无 `category` 的 deny。
- 版本号升级至 0.2.5；README / CHANGELOG 同步。

### 质量

- 45 个测试文件、362 个用例通过；lint / typecheck / check:generic 通过；增量覆盖率见交付说明。

## v0.2.4（2026-12-07）

取代已发布的 v0.2.3 两个包；v0.2.3 包内容不再改动（标记 superseded），v0.2.2 两个已发布包同样不改动。默认只读与写授权边界保持不变。

### 修复

- **配置写回读不再被页面可见性短路**：readback 同时声明 `request` / `path` / `same_as` 与 `ui` 时，必须先执行 HTTP 回读并以服务端值为准，`ui` 只作附加断言；`kind: config` 的 readback 不再接受 `ui`，`apply run` 预检判不可执行且不发请求。
- **便携包使用说明路径**：`使用说明.txt` 的 Windows 路径反斜杠恢复（`..\aitest.bat`、示例用例/能力/计划路径、`%USERPROFILE%\.aitest\registry.json`）；打包后自动解包回读校验，出现 `..aitest.bat` 等丢失反斜杠的写法即打包失败。
- **审计与结果脱敏**：写/清理审计、`write.actions` 与 `result.json` 落盘前按键脱敏；`body_preview` 为 JSON 时先解析再处理，`json_path` 末段命中 `token` / `password` / `access_token` 等键时回读值记为 `***`。
- **destructive 标记**：写与清理审计事件、`write.actions` 增加 `destructive`（写取授权判定，清理显式为 true）。
- **值断言口径**：`ui.visible` / `ui.count` 不再算作写成功的值断言；数据写必须提供 `equals` / `exists` / `contains` 或 `ui.text_contains`。
- **超时统计**：`summary.timeouts` 统计点击与就绪超时，并分列 `timeouts_click` / `timeouts_ready`。
- **测试标题**：改为行为描述，不再携带验收条目编号。
- **导航请求单次结算**：每个 route 只 fulfill / abort / continue 一次；导航竞态或页面关闭导致的重复结算不再抛未捕获异常并让进程以 exit 1 结束，改记元数据；拒绝事件增加 `category`，区分 `denied_by_policy` 与 `internal_error`，只读请求不再因结算竞态被误记为 deny。
- **探索候选收敛与队列失效**：默认 `menu_selectors` 去掉裸 `button`，只认导航容器/菜单角色内的项；页面内容区按钮默认不参与，确需时设 `explore.allow_content_buttons: true`。返回页面后重新快照，按稳定键丢弃已失效候选；同一页连续点击/就绪超时达 3 次即熔断剩余候选并记录原因。点击/悬停前仍做可交互性预检（不可见/禁用/被遮挡/无尺寸），命中即快速跳过。项目级 `recipes/navigation.yaml` 支持按文案 `click`/`hover`（如项目卡 → 运行 → 更多）进入目标页面，`goto` 只作对照，核心不内置项目选择器。
- **写动词拦截**：默认 `blocked_action_texts` 补充 启用 / 停用 / 激活 / 备份 / 还原 / 配置；报告列出因写词表跳过的按钮，登录 submit 的既有豁免不受影响。
- **交付文档去项目化**：README / PROJECT_LAYOUT / CHANGELOG 中的真实项目键、内网地址与项目业务状态词替换为中性示例词；`check:generic` 分列内核、文档、示例与测试的扫描文件数与命中数。

### 质量

- 45 个测试文件、361 个用例通过；lint / typecheck / check:generic 通过。
- 增量行覆盖率见下方版本记录；未在真实环境执行写操作。

## v0.2.2（2026-12-07）

在 v0.2.1（R8–R10）基础上修复 v0.2.0 写能力的 3 个阻塞缺陷与 4 项基线不符（R11–R18），并落实 R9 验收补充（R9-a/R9-b）。v0.2.1 已交付包不改动。

### 修复

- **R11 校验类请求只读**：`expect` / `before` / `readback` / `postconditions` / `cleanup.readback` / `restore.readback` 只允许 GET/HEAD/OPTIONS；声明写方法在解析阶段报错、`apply run` 预检 blocked，不会发出请求。写驱动不再自行授予许可，只接受调用方签发的一次性写令牌（绑定 method + host + 规范化 pathname，用后即废）。
- **R12 回读判定收紧**：`kind: config` 必须用 HTTP 重新读取同一对象与同一 `json_path`（或 `readback.same_as: before`），`ui` 回读不用于配置写成功判定；数据写 `readback` 必须包含值断言（equals/exists/contains 或 UI 值检查），不能只凭 2xx 判成功。
- **R13 可逆写必须有句柄**：`reversible !== 'none'` 的写步骤未声明 `handle` 时，`apply validate` 报错、`apply run` 在发请求前 blocked（`handle_required`），避免产生无法清理的残留。
- **R14 路径变量与令牌绑定**：`${input.*}` / `${result.*}` 路径值必须是单个路径段，拒绝 `.`、`..`、`/`、`\`、`?`、`#` 及 `%2e%2e%2f` 等编码形式；写令牌绑定 method + host + 规范化 pathname。
- **R15 写授权与回读审计**：`write policy show/set` 记录操作者、旧值/新值、`approval_ref` 与时间；写与清理审计补 `readback`（passed + 关键值），两处审计文件双写一致。
- **R16 便携包说明**：`使用说明.txt` 改为「默认只读 + 显式授权写」，补充写能力最小演示与授权前置说明。
- **R17 不可逆能力口径**：不可逆/破坏性能力默认不可执行；只有 `allow_irreversible: true` 且该 operation 在 `allowed_ops` 中逐项列名（`*` 不覆盖）才可执行，`capability list` 显示「可执行（不可逆，无清理）」，审计记录 destructive。
- **R18 two_phase 确认计数**：`confirm` 请求按一次写入计入 `writes`、`max_writes_per_run`、`write.actions`（`phase: confirm`）与审计；预检按「主写 + confirm」计两次写并提前拦截。
- **R9-a 菜单候选与定位**：枚举菜单时过滤不可见、禁用与被遮挡项；重渲染后按稳定键（文案 + DOM 结构路径哈希）重新定位，不再使用固定 `nth(index)`；单步点击超时缩短到 3s。
- **R9-b 变化判定不截断**：去掉 `innerText.slice(0, 1000)`，改用主内容全文哈希 + DOM 节点数/交互元素数判定，失败信息说明比较依据。

### 变更

- 探索结果 `summary.timeouts` 统计点击/就绪超时步骤，报告展示耗时与超时次数（R9-c 证据）。
- `write.rollback_mode` 写入运行结果与报告；文档明确 `auto`/`manual` 都自动执行清理/恢复、`manual` 需人工复核。
- `check:generic` 在缺 `dist/` 时只扫描 `src`，不再抛 ENOENT；README 示例私网地址改为文档保留地址；非法 `base_url` 归一为配置错误。
- 版本号升级至 0.2.2；README / QUICKSTART / PROJECT_LAYOUT 同步写能力判定口径。

### 质量

- 45 个测试文件、339 个用例通过；四个示例写计划（items-write / settings-write / async-job / two-phase）各自独立执行通过，清理无残留，服务端数据回到初始状态。
- 覆盖率：语句 95.28%、分支 87.06%、函数 92.86%、行 95.94%；增量行覆盖率 **93.91%（432/460）**（对比 v0.2.0 源码包重建基线，`src/` 文件与其提交内容逐字节一致）。
- 未在真实环境执行写操作；真站复验由浏览器验证角色执行。

## v0.2.1（2026-12-07）

在 v0.2.0 基础上修复浏览器复验发现的 3 类缺陷（R8–R10）。不改变已交付的 v0.2.0 包内容，默认仍为只读，未放宽写授权。

### 修复

- **R8 登录守卫放行 SSO 表单提交**：登录流程标记改为「页面 window 标志 + 同源 sessionStorage」，跨页跳转（如登录页 → SSO 自动提交页）后仍能识别“登录进行中”。登录流程内的 `submit` 与提交按钮点击在三种情况下放行：submitter 命中 `auth.selectors.submit`、位于登录表单内、或表单 action 命中 `auth_post_patterns` 已声明接口；登录结束（成功或失败）立即清除标记。默认 `blocked_action_texts` 不删减，非登录流程的 `Submit` 仍拦截。`success_url_contains` 命中后豁免立即失效。
- **R9 探索就绪与菜单激活**：
  - 新增 `explore.readiness`（`auto` / `selector` / `network` / `url`，含 `timeout_ms`、`settle_ms`）与导航配方步骤级 `wait_selector`、`wait_timeout_ms`；导航与点击前统一等待页面就绪，就绪超时单独报「页面未就绪」。
  - 菜单点击改为按文案优先定位，元素被重渲染时重新定位并重试一次，单次点击超时上限 5s，不再挂满 30s。
  - 激活判定从「URL 或标题或正文」扩展为「URL / 标题 / 主内容 / DOM 规模」，并区分未换页的页内激活。
  - 支持 hover 子菜单：点击未换页但展开出新的可见菜单项时，记为 `explore_menu(submenu)` 并把下层菜单项排入队列（`explore.depth ≥ 2` 时继续探索），子项点击前自动悬停父项恢复展开；隐藏菜单项不再参与点击。
  - 失败缺口按原因分类：未找到 / 未就绪 / 无变化 / 超时，并附带阶段与菜单选择器。
- **R10 断言超时轮询**：`expect_visible` / `expect_text` / `expect_count` / `expect_url` 与 `readback` 全部改为轮询（首次立即取值，`poll_interval` 默认 100ms，`timeout_ms` 默认 5000ms，`timeout_ms: 0` 只取一次）。失败信息包含选择器、期望、最后观测值、耗时与轮询次数；`assertions[]` 增加 `selector` / `attempts` / `elapsed_ms`。

### 变更

- 版本号升级至 0.2.1；README / QUICKSTART 增补就绪配置、配方 `wait_selector` 与异步断言说明。
- `examples/navigation-recipe.example.yaml` 补充 `wait_selector` 示例。

### 质量

- 45 个测试文件、321 个用例通过；新增真实浏览器集成用例：SAML 表单自动提交（跨页）、登录流程内非认证表单仍拦截、异步列表 600ms 延迟断言成功/超时失败、就绪选择器等待异步菜单、hover 子菜单两层探索、菜单失败原因分类。
- 覆盖率：语句 95.48%、分支 87.10%、函数 92.86%、行 96.20%；增量行覆盖率 95.61%（218/228 行），新增 `poll.ts` 100%、`readiness.ts` 98.07%。
- `typecheck` / `lint` / `check:generic` 通过；未删除或跳过任何既有测试。
- 未在真实测试环境执行任何写操作；真站复验由浏览器验证角色执行，本轮不声明真站通过。

## v0.2.0（2026-12-07）

在 v0.1.3（只读能力）基础上实现写能力与写授权。默认仍为只读；写操作需要项目显式授权、能力声明回读与清理/恢复、并通过 `apply run` 执行。

### 新增

- **能力模型**：`capabilities/*.yaml` 声明 `effect=read/write/destructive`、`kind=data/config`、`operation`、`scope`、`inputs`、`before`、`readback`、`postconditions`、`cleanup`/`restore`、`apply`、`evidence`。写能力必须有 `readback`，且必须有 `cleanup` 或 `restore`；缺失的能力在 `capability list` 中标记不可执行，执行时直接拒绝，不发出写请求。
- **写授权**：`write_policy` 扩展为 `status`、`allowed_ops`、`allowed_environments`、`allowed_scopes`、`window`、`approval_ref`、`rollback`、`forbidden_ops`、`max_writes_per_run`、`allow_irreversible`。未授权返回 `blocked: no_write_auth`，环境/作用域/次数越界返回 `blocked: write_scope`。新增 `aitest write policy show|set`。
- **数据操作**：`seed`/`save`/`invoke`/`query`/`cleanup` 步骤；句柄传递（`${item.id}`）、幂等键（`Idempotency-Key`）、作用域校验、清理声明。不可逆操作默认拒绝，需 `allow_irreversible` 且在 `allowed_ops` 中逐项列名。
- **配置写**：`kind: config` 的写能力必须声明 `before`，执行时记录 `before`/`after`，只以重新读取同一对象的结果判定成功；`before` 不一致时写入前失败。
- **生效模型**：`direct` / `two_phase` / `async_job` / `manual` / `unknown`；`async_job` 轮询到终态或超时，失败即停；`manual`/`unknown` 返回 blocked，不冒充成功。
- **清理与回滚**：任何失败、中止、异常都按相反顺序执行 teardown；清理失败返回 `blocked: cleanup` 并列出残留，本次运行不判通过。
- **写审计**：`run_id`、授权引用、作用域、操作、方法/URL/状态码、时间、回读与清理结果写入运行 `audit.jsonl` 与项目 `knowledge/audit/events.jsonl`；报告新增「写操作与清理」章节，`apply status` 可查看。
- **网络层单次许可**：只放行能力声明的 `method + pathname`，请求结束立即收回；页面脚本额外发出的写请求仍拦截。域名白名单、重定向校验与登录态策略继续生效。
- **项目写锁**：同一项目同时只允许一个 `apply run`（`knowledge/state/write.lock`，30 分钟残留锁可接管）。
- **示例项目**：`examples/demo-app` 新增可写接口（记录增改删、配置读写、异步任务、两阶段草稿提交、幂等键）与 `capabilities/`、`plans/`；四个示例计划覆盖 direct、config、async_job、two_phase。

### 变更

- `case run` 保持只读；移除“项目一旦授权写就拒绝运行只读用例”的限制，只读用例在已授权项目中仍可运行。
- 版本号升级至 0.2.0；README / QUICKSTART / PROJECT_LAYOUT 增补写授权、能力 schema、写计划、清理与审计说明。

### 上一轮复审跟进

- 增加 `CONFIG_MISSING_INPUT` 错误码（退出码 3）：环境变量等必要输入缺失时与“配置写错”区分，宿主 AI 可据此向用户追问。
- 写计划增加项目级文件锁；只读命令仍按文档串行，避免共享项目目录被并发覆盖。
- v0.1.3 的 Q1–Q9、Q12 与 R1–R5/R7/T-05 行为由全量回归测试保持。

### 质量

- 43 个测试文件、294 个用例通过（含写计划真实浏览器端到端：造数→回读→更新→回读→恢复→删除→确认不存在，未授权/越界/清理失败/人工生效方式）。
- 覆盖率：语句 95.12%、分支 86.65%、函数 91.13%、行 96.03%。
- `typecheck` / `lint` / `check:generic` 通过；写计划增量行覆盖率 96.66%（1100/1138 行）。
- 未在真实测试环境执行任何写操作；仅在本地示例站点验证。

## v0.1.3（2026-12-07）

追加 R7：只读用例页签/下拉交互。v0.1.3 = v0.1.2（R1–R5、T-05）+ R7；为避免与已交付的 v0.1.2 同名包内容不一致，版本号递增。

### 新增

- **`click` 动作**：按 `selector`（可选 `text` 过滤）点击任意元素，不再限定 `<a>`；支持 `button`、`div` 页签等。
- **`select` / `choose` 动作**：`selector` + 选项 `text` 或 `value`，支持原生 `<select>` 与自定义下拉（默认 `[role="option"]`、`[role="menuitem"]`、`li`、`option`，可用 `option_selector` 指定项目自己的弹层选择器）。
- 两个新动作均走只读守卫：元素/选项文案命中 `blocked_action_texts` 直接 blocked；动作后新增网络写拦截或缺页守卫 violation 时 blocked，不继续；项目选择器/文案只放在用例文件，核心不写死项目名词。
- 本地真实浏览器 fixture：页签切换、自定义下拉、原生下拉、写文案点击、选项触发写请求。

### 质量

- 34 个测试文件、203 个用例通过；覆盖率：语句 94.70%、分支 85.47%、函数 90.37%、行 95.77%。
- R7 diff 增量行覆盖率 95.35%（82/86）。
- 源码包与 Windows 便携包重新生成。

## v0.1.2（2026-12-07）

按评审复核意见收敛 R1–R5 与 T-05（原“R6 脚手架”更名为 T-05；R6 为 T-43 环境数据，不修代码）。

### 修复

- **R1 登录提交豁免**：登录 submit 选择器进入 `addInitScript` 守卫配置；仅登录激活标志置位且元素匹配该选择器时，click/submit 放行；结束清除。默认 `submit` 仍保留在词表，普通 Submit 仍拦截。
- **R2 登录 POST 显式声明**：移除登录流程内自动放行；`auth set --auth-post <逗号分隔>`（可重复）写入 `policy.auth_post_patterns`，去重；未声明 POST 仍 deny，声明之外的写 POST 仍 deny；拦截提示带声明命令。
- **R3 登录态复用**：有效 `storageState` 且落地页非登录页时跳过登录，记录 `login` 步骤为 `skipped` 并回读 URL；无态/过期态自动登录；`--relogin` 强制重登。
- **R4 菜单与导航配方**：新增 `explore.menu_selectors` 与 snapshot `menuItems`，默认覆盖 `button` / `role=menuitem` / `role=tab`；非链接项激活后校验 URL/标题/主内容，写文案记 gap 不点击；新增项目级 `recipes/navigation.yaml`（goto/click/hover + expect），支持 hover 子菜单与目标页面入口。
- **R5 运行元数据**：`state` 改为 `{value: edit/view/unknown, source, evidence}`，由项目级 `explore.state_rule`（URL 正则/选择器映射）判定；新增 `version`（tool/sources/environment）与 `resource_hash`（sha256/snapshot+requests，含规范化快照与去重请求）；旧报告兼容。
- **T-05 项目结构**：脚手架新增顶层 `runs/` 与 `runs/README.md`；`identity.id` 使用 `project-<shortHash(name+created_at)>`，旧项目缺失时在 normalize/load 阶段生成并回写。

### 质量

- 33 个测试文件、197 个用例通过；覆盖率：语句 95.05%、分支 85.61%、函数 92.43%、行 95.79%。
- 本轮 diff 增量行覆盖率 91.58%（185/202）。
- `typecheck` / `lint` / `check:generic` 通过；Windows 便携包与源码包重新生成。

## v0.1.1（2026-12-07）

返工版本：只修缺陷与安全加固，不增加写能力、MCP、代码平台连接或需求→用例生成。

### 修复（真站只读验收追加项 R1–R6）

- **R1 登录提交豁免**：登录流程只对 `auth.selectors.submit` 的一次点击豁免页面动作守卫；其它页面的 Submit/Save/Delete 仍拦截。
- **R2 登录 POST**：登录流程内的 POST 按会话请求临时放行，流程结束恢复；新增 `auth set --auth-post-pattern` 持久声明 SSO 登录接口；流程外同一接口仍拒绝。
- **R3 登录态复用**：`explore` 优先复用 host 的 `storageState`，无有效态或落到登录页才自动登录；新增 `--relogin` 强制重登。
- **R4 按钮菜单**：支持 `button` / `[role="menuitem"]` / `[role="button"]` 菜单项，点击后校验 URL/标题/主内容变化；写按钮跳过；默认菜单选择器包含按钮。
- **R5 运行元数据**：run 结果与报告写入 environment、state/判态、tool_version、resource_hash；旧报告缺失字段显示“未知”。
- **R6 项目结构**：脚手架新增顶层 `runs/`；项目生成稳定 `identity.id`，旧项目读取时缺失则生成一次并落盘。

### 修复（Q 返工项）

- **跨项目检索**：`aitest kb search <query> --all [--limit N]`，遍历全局注册表；结果带 `project`，坏项目跳过并出现在 JSON `skipped` 中；`--limit` 为全局上限。
- **重定向安全**：顶层导航逐跳校验 `Location`，并校验最终 `page.url()` 的 host 在 `allowed_hosts` 内；命中白名单外重定向/最终地址时终止该步与运行、记录 deny 审计，不执行快照/截图/写知识。覆盖 explore、case goto/click、login 跳转；SSO 域名需显式配置。
- **知识条目 ID 校验**：拒绝空串、`..`、`/`、`\` 及不符合 `^[A-Za-z0-9][A-Za-z0-9._-]*$` 的 ID；在 `entryFile`、`upsert`、`get`、`confirm`、过期标记链路生效。
- **参数错误与退出码**：所有子命令递归 `exitOverride`；缺参/未知选项/非法数字与枚举统一退出码 2；`--json` 下输出 `{status:"error",code:"USAGE",message}`；不再静默回退默认值。
- **导出与打包去凭据**：源码包与 `project export` 排除 `.env*`、`*.local`、`.npmrc`、`.pypirc`、`.netrc`、`.git-credentials` 等；优先按 `git ls-files --cached --others --exclude-standard` 过滤，无 git 时使用内置名单。
- **可复现 zip**：条目时间戳固定（默认 `2020-01-01T00:00:00Z`，可由 `SOURCE_DATE_EPOCH` 覆盖）；同内容重复打包 sha256 一致。
- **日志级别**：打包脚本中的 `console.warn` 全部改为 `console.error` / Info 输出；`src` 与 `scripts` 不再出现 warn/trace/fatal/verbose/critical。
- **提示与笔误**：`source add` 成功提示改为 `aitest source index <name>`；`source list` 描述修正。
- **Windows 脚本编码**：`install.bat` 首行 `chcp 65001 >nul` 并保存为 CRLF；`install.ps1` 保存为 UTF-8 BOM。
- **脱敏与文件权限**：审计、知识条目中的请求 URL、报告与结构化结果对 `token/access_token/session/password/key/ticket/secret` 等查询参数脱敏；POSIX 下登录态文件 `0600`、目录 `0700`。
- **通用性检查范围**：`check:generic` 扩展到 `dist/`（含 CLI 帮助与错误文案）。
- **文档**：示例目录 `recipes/README.md` 明确“预留、不执行”；README 写明同一项目单命令的并发约束与覆盖率未覆盖类别。

### 质量

- 新增跨项目检索、重定向安全、ID 校验、参数错误、导出凭据过滤、脱敏与脚本编码测试。
- 31 个测试文件、182 个用例通过；覆盖率：语句 95.45%、分支 86.35%、函数 93.95%、行 96.01%。
- 本次返工（Q + R）diff 的增量行覆盖率 92.11%（140/152）。
- 保持原分支历史，追加提交；版本号与包名升级为 `0.1.1`。

## v0.1.0（2026-12-07）

阶段一：通用 AI 网页测试工具的可用骨架与只读能力闭环。

### 新增

- **项目脚手架与管理**
  - `aitest init <name>` 生成 `project.yaml`、`requirements/`、`docs/`、`knowledge/`、`sources/`、`iterations/`、`recipes/` 与 `.gitignore`。
  - `aitest project list | use | status | export`；全局注册表 `~/.aitest/registry.json` 只存元数据，项目间数据隔离。
- **项目档案与渐进式接入**
  - 档案记录环境、登录引用、范围、只读策略、待确认问题与知识统计。
  - `aitest ask` / `aitest answer`：稳定问题 ID，答过不再问；`auth set` 会自动关闭对应待确认问题。
- **源码接入与索引**
  - `source add --git | --path | --zip`，源码只存引用；Git/本地/压缩包缓存位于全局缓存目录。
  - `source sync` 检测提交或文件变化，把受影响知识标为 `stale`。
  - `source index` 索引 JS/TS 的路由、接口调用、字段、校验、权限码；.NET/Java 等通用符号索引兜底；每条记录带 `仓库@提交:文件:行号`。
- **登录与会话**
  - `auth set` 只接受 `env:` / `file:` 凭据引用，拒绝明文。
  - `login` 使用 Playwright 登录并保存 `storageState`，按域名分文件。
- **只读探索**
  - `aitest explore`：读取菜单、浅逛一级菜单、`--module` 深挖、页面截图、接口记录、页面特征。
  - 产出 `page` / `entity` / `gap` 知识条目与待确认清单；每条带来源、证据、置信度。
  - 页面上限、时间预算、菜单白名单、排除退出链接等范围控制。
- **知识库**
  - `kb list | search | get | confirm | export | add`；文件 + `index.json`，无原生模块。
  - 状态：`confirmed / inferred / stale / conflicting / version_mismatch`；置信度：`high / medium / low`。
- **只读用例执行**
  - `case validate` / `case run`：步骤 + 断言 + 回读；失败给出步骤、期望/实际、截图与建议。
  - 动作：`goto / login / click_link / fill / expect_visible / expect_text / expect_count / expect_url / http_get / screenshot`。
- **报告**
  - 每次运行生成 `result.json`、`report.md`、`audit.jsonl`、截图。
  - `report list | show | export`，含步骤、断言、证据、失败原因、blocker 与只读审计统计。
- **只读安全**
  - 网络层：方法分类 + 项目声明的只读 POST + 域名白名单；写请求直接中止并审计。
  - 页面层：注入点击/提交守卫，拦截写操作文案。
  - 凭据不写入日志、报告、截图。
- **示例与交付**
  - `examples/demo-app`：零依赖本地站点（登录/菜单/列表/详情/写按钮）。
  - 三条示例用例：通过、失败、写操作被拦截。
  - 源码包 + Windows x64 免安装便携包（内置 Node 运行时与生产依赖）。
  - 安装/启动脚本（`.sh` / `.bat` / `.ps1`），`npm run package` 重新打包。
  - 内核通用性自检 `npm run check:generic`。

### 质量

- 24 个测试文件、139 个用例通过（单元 + 真实浏览器集成）。
- 覆盖率：语句 95.77%、分支 85.54%、函数 95.86%、行 96.15%。
- `npm run typecheck`、`npm run lint`、`npm run check:generic` 通过。

### 已知限制

- 不实现写能力、MCP 适配层、需求到用例的 AI 生成、平台 UI、多用户与审批。
- 只读探索不做全量分页遍历或任意 URL 爬取。
- Windows 便携包在 Linux 构建环境完成打包与结构校验，尚未在真实 Windows 机器上实机执行；需按 `QUICKSTART.md` 做一次目标机确认。
- 浏览器依赖系统 Edge/Chrome；便携包不内置浏览器。