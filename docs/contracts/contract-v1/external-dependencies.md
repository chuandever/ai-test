# aitest v1 外部依赖探测记录与缺口清单（contract-v1 附录）

| 项 | 值 |
|---|---|
| 所属任务 | RE-1001-01（AE-1878）P0-1 技术设计与契约 |
| 契约版本 | `contract-v1`（待评审；本文件为附录，不改变端点 / DTO / 错误码 / 鉴权） |
| 探测时刻（UTC） | 2026-12-25T05:58:27Z – 2026-12-25T05:59:00Z（2026-12-25 13:58 CST） |
| 探测执行 | 契约与架构设计（只读探测；不写仓库、不触发 agent run、不读取/输出任何凭据内容） |
| 关联依据 | 父 issue AE-1877 baseline-v1；适配卡 v1（工作区 doc `9e51696d-374a-49c5-92b5-ea2829d82e10` rev 1）第 2/3/7/9 项；P0-1 任务书「必做范围」第 5 项与「交付物」 |

**结论先行**

1. **代码仓库**：`https://github.com/chuandever/ai-test` 已就绪且可达（public）；`main = 9044c27d40a74531d8ec096698eb13e3c2490db9`，`v0.6.0` tag（annotated `6740cbd6…`）指向 `6a22b5d21c509f99e71717f0bbd09676c90e71df`。**正式结论已回填（P0-3/AE-1880 验收通过，父单台账 D-015）**：工程基线 `main@9044c27`、发布锚 `v0.6.0@6a22b5d`；GAP-DEP-01 关闭。
2. **Brain 调用端点/凭据**：`aitest-brain` agent 存在、配置可读、指令通用且无工具；**平台未提供**可直接调用的通用同步 CLI/HTTP 入口，私有 agent 受 owner 门禁，专用凭据未发现。**正式结论已回填（P0-4/AE-1881 验收通过，父单台账 D-017）**：调用方式已定案并完成真实模型冒烟（导出 agent 模型/提示词配置 + 运行环境 Anthropic 兼容端点，`understand` / `design` 均通过 schema 校验）；专用凭据 / `token_ref` 与生产注入方式待定。契约已冻结 `mock` / `http` / `multica-agent` 三后端与桥接边界，外部调用方式不构成契约 TBD。
3. **RealWorld 可达性**：上游 git 可达（`HEAD = 4248dbe042138a357578c15a655a38c12abba353`）；**本地实例尚未就绪**（本机 3000/4173/8080 无监听，无本地目录；`P0-2` 状态 `todo`、无评论）。不阻塞契约冻结与 P1 开发，**阻塞 P1 A1/A2 正式验收**。
4. 三项外部依赖按任务书成立条件以「**契约 + 本地替身**」成立：G1 评审与 `contract-v1` 冻结**不依赖**真实调用/环境就绪；真实联调在 S4 补证。
5. 本次落位采用**工作区 private 文档**（doc id + revision，见交接评论与索引文档）；仓库 `docs/contracts/contract-v1/` 归档需一次 commit，按角色边界（不提交 commit / 不提 PR）由 P1/DevOps 在根分支落位，本文件末给出建议落位与版本锚。

---

## 1. 探测总表（逐项：时刻 / 读数 / 缺口 owner / 最晚定版点 / 不可判时处置）

| # | 外部依赖 | 探测时刻（UTC） | 探测方式 | 读数摘要 | 结论 | 缺口 owner | 最晚定版点 | 不可判时处置 |
|---|---|---|---|---|---|---|---|---|
| D1 | 代码仓库（`github.com/chuandever/ai-test`） | 05:58:27Z（ls-remote）；05:58:57Z（隔离克隆与检视） | `git ls-remote`；只读克隆到隔离目录后 `git log` / `git tag` / `git rev-parse` / `git ls-tree` / `docs/` 清单 | 可达（public，无需凭据读取）；`main=9044c27…`（2026-12-25T05:52:52Z，"docs: 清理迭代记录中的内部任务编号"）；`tag v0.6.0`（annotated `6740cbd…`）→ commit `6a22b5d…`（05:52:13Z）；源码 v0.6.0 导入提交 `f679a12`；`docs/` 含 design/brain/validation/iteration，无 `docs/contracts/`；凭据文件 `~/.config/aitest-github-token` 存在且权限 0600（未读取内容） | **可用（Ready）**；正式结论已回填（AE-1880 验收通过，D-015） | P0-3（AE-1880） | P1 建根分支/派发编码前（T1 开工前）；契约冻结不依赖 | 回退到版本化源码包 + git bundle + sha256 交付方式，P1 分支/评审改用交付包 + patch（适配卡 #9 备选）；契约不变 |
| D2 | Brain 调用端点 / 凭据（`aitest-brain`，agent id `d26cdc67-4caf-403b-a3fc-8b1f45957212`） | 05:58:57Z | `multica agent get <id>`；`multica agent --help`；环境变量**名称**扫描；P0-4（AE-1881）状态与评论检查；未实际触发 agent run | agent 存在（model `deepseek-v4.1-flash-1214`、runtime_id `3b2c09aa-4a22-4ca7-99ff-847e50c4ca66`、runtime_bound=true、runtime_mode=local、visibility=private、status=idle、mcp_config=null）；instructions 1084 字、含"不调用任何工具"、无项目/团队/环境名词命中；CLI 无 agent invoke/run 子命令；未发现 `AITEST_BRAIN_*` 或 Brain token/base_url 环境变量；`~/.config/aitest-github-token` 仅为 GitHub 凭据；P0-4 `in_progress`、尚无评论/结论 | **部分就绪**：agent 存在且指令通用；**调用端点与凭据未定**（P0-4 在途） | P0-4（AE-1881）；DevOps 配合凭据注入（如需） | P1-T1 Brain 适配器验收前给出调用方式；**真实联调最晚 S4 前**；G1 冻结不依赖 | 用 `mock` 后端 + 录制夹具完成 P1 单测/集成；桥接按 stdin/stdout 单 JSON 契约 + fake bridge 验证；`http` 后端按 `api-contract.md` §4.5 用本地 stub 验证；真实调用推迟 S4；若最终无法提供凭据/资源，按父 issue 升级用户，外层契约不变 |
| D3 | RealWorld 验证环境（`gothinkster/realworld` 本地实例） | 05:58:57Z | `timeout 20 git ls-remote https://github.com/gothinkster/realworld`；`ss -ltn` 检查 3000/4173/8080；本地目录检查；P0-2（AE-1879）状态与评论检查 | 上游 git 可达（`HEAD=4248dbe042138a357578c15a655a38c12abba353`，多分支返回）；未克隆/未构建/未启动；本机 3000/4173/8080 无监听；无本地 realworld/conduit 目录；P0-2 状态 `todo`、无评论；版本锁定/一键起停/数据重置/账号角色/埋雷与评估脚本均未产出 | 上游可达；**本地环境未就绪**（P0-2 在途） | P0-2（AE-1879） | P1 编码启动前至少锁定选型与版本；**P1 A1/A2 验收前必须就绪**；G1 冻结不依赖 | 首选按 P0-2 任务书改用备选（Spring PetClinic、Memos）并记录原因；仍不可用则开发期降级到仓库内 `examples/demo-app` 夹具，但**不替代 A1/A2 正式验收**，正式验收缺口上报拆解员并按父 issue 升级用户 |

---

## 2. 探测明细与原始读数

### 2.1 D1 代码仓库

探测命令（只读；不打印凭据）：

```text
date -u +%Y-%m-%dT%H:%M:%SZ                         -> 2026-12-25T05:58:27Z
git ls-remote https://github.com/chuandever/ai-test
  9044c27d40a74531d8ec096698eb13e3c2490db9  HEAD
  9044c27d40a74531d8ec096698eb13e3c2490db9  refs/heads/main
  6740cbd63c0e769042a1bf60e99b01eecb43eead  refs/tags/v0.6.0
  6a22b5d21c509f99e71717f0bbd09676c90e71df  refs/tags/v0.6.0^{}
git clone https://github.com/chuandever/ai-test <隔离目录>    # 05:58:57Z，成功
git log --oneline -8
  9044c27 docs: 清理迭代记录中的内部任务编号
  6a22b5d docs: 导入 aitest v1 设计基线、测试大脑指令与验证方案
  f679a12 docs: 版本升至 v0.6.0 并记录能力出口变化
  ...
git rev-parse v0.6.0 v0.6.0^{}
  6740cbd63c0e769042a1bf60e99b01eecb43eead
  6a22b5d21c509f99e71717f0bbd09676c90e71df
git show -s --format='%H %cI %s' main       -> 9044c27… 2026-12-25T05:52:52+00:00
git show -s --format='%H %cI %s' v0.6.0^{}  -> 6a22b5d… 2026-12-25T05:52:13+00:00
docs/ 文件：README.md、brain/aitest-brain.md、design/aitest-v1.md、
           validation/README.md、iteration/2026-12-25-kickoff.md
```

读数与说明：

- 仓库为 public，读取无需凭据；本机存在 `~/.config/aitest-github-token`（`0600`，40 字节），本次**未读取、未输出**，`git` 也不依赖它。
- **版本锚口径差异（需 P0-3 回填确认）**：拆解员/用户描述为「`main = 9044c27`、tag `v0.6.0`」；实测 tag `v0.6.0` 为 annotated tag，指向 `6a22b5d`（文档导入提交），而 `main` 已前移到 `9044c27`（清理内部任务编号）。建议明确：工程开发基线 = `main@9044c27d40a74531d8ec096698eb13e3c2490db9`；发布锚 = `v0.6.0@6a22b5d21c509f99e71717f0bbd09676c90e71df`；源码 v0.6.0 导入 = `f679a12`。本契约的源码事实引用仍以附件源码包 SHA-256 `5b2e43da…` 为准（内容对应 v0.6.0 源码，777 单测基线待 P0-3 正式回填）。
- 仓库 `docs/` 当前只有设计基线/大脑指令/验证方案/迭代记录；**无 `docs/contracts/`**，P1/DevOps 可在根分支创建 `docs/contracts/contract-v1/` 归档本交付包（建议路径与版本锚见 §4）。
- P0-3 已记录：public 仓库中 `examples/r3-cases/` 与 `CHANGELOG.md` 残留旧项目类名/历史表述需清理（P0-3 评论 05:53:09Z），属 P0-3 范围，不影响本契约（示例/测试允许，内核文档需清理）。

### 2.2 D2 Brain 调用端点 / 凭据

探测命令（只读；环境变量只列名称）：

```text
multica agent get d26cdc67-4caf-403b-a3fc-8b1f45957212 --output json
  name=aitest-brain, model=deepseek-v4.1-flash-1214,
  runtime_id=3b2c09aa-4a22-4ca7-99ff-847e50c4ca66, runtime_bound=true,
  runtime_mode=local, visibility=private, status=idle, mcp_config=null,
  instructions_len=1084, forbidden_hits=[], has_tools_claim=true("不调用任何工具")
multica agent --help      -> 子命令：archive/avatar/copy/create/env/get/list/mcp/restore/skills/tasks/update
                             无 invoke / run / message / chat 子命令
env | cut -d= -f1 | grep -iE 'brain|aitest|multica|openai|anthropic|api_key|token'
  -> 仅当前运行时通用变量（MULTICA_*, ANTHROPIC_* 等）；无 AITEST_BRAIN_*、无 Brain 专用 token/base_url
ls -la ~/.config/aitest-github-token  -> 存在，0600（GitHub 凭据，非 Brain 凭据；未读取）
P0-4（AE-1881）状态：in_progress；评论：无（05:59:00Z 检查）
```

读数与说明：

- `aitest-brain` 已满足契约对"纯净大脑"的约束：私有、无 MCP 工具、指令宣称不调用任何工具、指令无项目/团队/环境绑定，模型与 runtime 已固定；`docs/brain/aitest-brain.md` 为基线指令，与 `api-contract.md` §4.6 的 `prompt_version=brain.v1` 对应关系由 P0-4 核对。
- 当前 **Multica CLI 无"调用指定 agent 并同步取回一条结构化回复"的公开子命令**；`multica chat` 只作用于当前会话；`issue create --assignee-id` 会创建 issue 并触发 run（有副作用，本次未做探测调用）。因此"如何程序化调用"由 P0-4 负责验证（平台 API / 任务排队 / 导出模型配置走等价 HTTP 端点等）。
- **凭据缺口**：未配置 `AITEST_BRAIN_TOKEN` 或等价 Brain 专用凭据/env/file 引用；`api-contract.md` §3.2 已冻结鉴权形态（`multica-agent` 用本机 Multica 凭据；`http` 用 `env:`/`file:` 引用 Bearer），P0-4 只需按该契约落实现与注入。
- 契约侧已有不依赖真实后端的闭环：`mock` 后端（离线单测/夹具）、`http` 后端本地 stub、`multica-agent` 桥接接口（stdin/stdout 单 JSON）与 fake bridge。G1 可按 §4.6 独立验证协议而不依赖真实调用。

### 2.3 D3 RealWorld 可达性

探测命令（只读）：

```text
timeout 20 git ls-remote https://github.com/gothinkster/realworld | head -5
  4248dbe042138a357578c15a655a38c12abba353  HEAD
  e8b0258b13879dcb91afd7f9880447fe02a48654  refs/heads/feat/codeflow-publisher
  ...（其余分支略）
ss -ltn | grep -E ':(3000|4173|8080)\b'  -> 无输出（无本地服务）
ls -d /home/ubuntu/*realworld* /home/ubuntu/*conduit* -> 无
P0-2（AE-1879）状态：todo；评论：无（05:59:00Z 检查）
```

读数与说明：

- 上游网络可达；本次**未克隆、未构建、未启动**（环境搭建属 P0-2，不在 P0-1 范围）。
- 本地实例、固定版本、一键起停/重置、测试账号与角色、6 类闭环功能点、埋雷版本与评估脚本均未产出；这是 P0-2 的完整交付范围。
- P1 开发/单测可先用仓库 `examples/demo-app` 与本地夹具；A1/A2 正式验收必须等待 P0-2 环境（或经拆解员裁决的备选/降级方案）。

---

## 3. 缺口清单（Gap Register）

| 缺口 ID | 缺口 | 影响 | Owner | 最晚定版点 | 不可判/延期处置 | 状态（探测时） |
|---|---|---|---|---|---|---|
| GAP-DEP-01 | P0-3 尚未回填代码仓库正式结论；tag `v0.6.0` 与 `main` 锚点口径需确认；public 仓库旧项目表述待清理 | 影响 P1 建支/版本锚展示与公开文档清理；不影响契约冻结 | P0-3（AE-1880） | P1 建根分支 / T1 开工前 | 回退源码包 + git bundle + sha256 交付方式（适配卡 #9） | 已关闭（2026-12-25 07:20 UTC，AE-1880 验收 pass，D-015）；旧项目表述清理按 D-011 转 P1-T8（AE-1893） |
| GAP-DEP-02 | 平台内程序化触发/同步 API 未提供（私有 agent 受 owner 门禁）；专用凭据 / `token_ref` 与生产注入方式未定（调用方式已定案：导出 agent 模型/提示词 + 运行环境 Anthropic 兼容端点，真实模型冒烟已验证） | 不影响契约冻结与 P1 用 mock/stub 开发；影响 P1-T1 真机验收与 S4 真实联调 | P0-4（AE-1881）已完成；剩余：P1 桥接 / DevOps 凭据注入 | 平台桥接/权限路径与生产凭据最晚 S4 前定案；P1-T1 不阻塞 | P1-T1 按 mock / http stub / fake bridge 验收；真实模型输出已验证，平台桥接与生产凭据最晚 S4 前定案；无法满足则升级用户 | 部分闭环（2026-12-25 08:15 UTC，AE-1881 验收 pass，D-017） |
| GAP-DEP-03 | RealWorld 本地实例未起停、版本未冻结；选型/重置/账号/功能点/埋雷/评估脚本未产出 | 阻塞 P1 A1/A2 正式验收；不影响契约冻结与 P1 开发/单测 | P0-2（AE-1879） | P1 编码前锁定选型与版本；P1 A1/A2 验收前环境就绪 | 按 P0-2 任务书改用备选（Spring PetClinic、Memos）并记录；开发期用 `examples/demo-app`，不替代正式验收；仍不可用则上报拆解员/升级用户 | 已关闭（2026-12-25 08:35 UTC，AE-1879 验收 pass，D-021）；RealWorld（Conduit）本地底座、6 类闭环保真功能点、5 类可复现埋雷、评估脚本与 v0.6.0 基线已就绪 |

**缺口解除后的复查动作**：P0-3/P0-4/P0-2 各自回填结论时，在本 issue 线程更新本表（追加复查时刻与读数），并同步 `task.json` 中对应阻塞/解除记录；契约层无需变更。

**复查记录（2026-12-25 07:25 UTC）**：P0-3（AE-1880）验收通过（代码评审员 PASS，拆解员核对 baseline-v1）；GAP-DEP-01 关闭——权威库 `github.com/chuandever/ai-test`，`main = agent/feature/ae-1877 = 9044c27`，tag `v0.6.0` = `6740cbd → 6a22b5d`；777/777、覆盖率与打包在 `9044c27` 复跑通过（源码包 sha256 `6d3963fd25c6210f7a45c7e1c7ba89fdaf11e1cd7419e7905585d919c4037f0a`、便携包 sha256 `ac3dd6a974cdd966992838e6517666a02dc2687d1e211d4f860757c3f6198afb`）。仅状态更新，契约语义不变（D-012 不变）。

**复查记录（2026-12-25 08:15 UTC）**：P0-4（AE-1881）验收通过（代码评审员独立评审 PASS，无必修项；拆解员核对 baseline-v1 与证据）；GAP-DEP-02 转为部分闭环——调用方式已定案并完成真实模型冒烟（导出 `aitest-brain` 模型/提示词配置 1084 字符 / sha256 `983fde21…` + 运行环境 Anthropic 兼容端点，`understand` 34.8s、`design` 47.2s，schema 校验 0 错误，指令无项目/团队词，无凭据泄漏；分支 `agent/feature/ae-1881` tip `f6e4e0bc`，PR #1 未合并）；平台内程序化触发/同步 API 未提供、私有 agent 受 owner 门禁、专用凭据 / `token_ref` 与生产注入方式未定，平台桥接/权限路径与生产凭据最晚 S4 前定案；P1-T1 仍按 mock/http stub/fake bridge 验收。仅状态更新，契约语义不变（D-012 不变）。

**复查记录（2026-12-25 08:35 UTC）**：P0-2（AE-1879）验收通过（代码评审员复审 PASS，无必修项；拆解员实核交付 zip sha256 `190916d435c6b22002609db78607d928af0991717117288f0695135561d50a69`，与交付一致）；GAP-DEP-03 关闭——RealWorld（Conduit）本地验证底座就绪（`verification-base/start.sh` 一键起停、`stop.sh`、数据重置；6 类闭环功能点、5 类埋雷、评估脚本与基线指标；`explore` 3/3 fail 属 v0.6.0 基线已知能力缺口，不计底座缺陷）。仅状态更新，契约语义不变（D-012 不变）。

---

## 4. 交付物落位与版本锚

### 4.1 工作区文档（本次落位方式）

- 按角色边界（契约与架构设计不提交 commit / 不提 PR），本次将 `contract-v1` 归档为**工作区 private 文档**，共 5 篇（正文 + 索引），每篇给出 `doc id + revision`，见交接评论与索引文档 `aitest contract-v1 · 索引与版本锚（README）`。
- 文档清单：
  1. `aitest contract-v1 · api-contract.md`（唯一契约基线）
  2. `aitest contract-v1 · design.md`
  3. `aitest contract-v1 · db-change.md`
  4. `aitest contract-v1 · external-dependencies.md`（本文件）
  5. `aitest contract-v1 · 索引与版本锚（README）`（doc 清单与 revision、Schema/示例清单、zip SHA-256、仓库探测锚点）
- 正文文档于 2026-12-25T06:00:24Z 归档（revision 1），visibility=private；G1 返工修订（r3，评审修订 1）后更新为 revision 2 并同步索引文档。
- 配套机器可读包：`aitest-v1-design-kit-r3.zip`（G1 返工修订，含三份主文档 + 本附录 + 20 个 Schema + 17 个示例 + README + `MANIFEST.json`），SHA-256 见索引文档与交接评论；评论附件 r1（`aitest-v1-design-kit.zip`，SHA-256 `35addbf7…`）与 r2（`aitest-v1-design-kit-r2.zip`，SHA-256 `2a9b184a…`）保留为历史交付记录。r3 处理 G1 返工 Q1–Q22，端点 / DTO / 错误码 / 鉴权按评审修订闭环（见 `api-contract.md` §11.2）。

### 4.2 仓库归档锚点（建议 P1/DevOps 落位）

| 项 | 值 |
|---|---|
| 仓库 | `https://github.com/chuandever/ai-test`（public） |
| 当前工程基线 | `main = 9044c27d40a74531d8ec096698eb13e3c2490db9`（2026-12-25T05:52:52Z） |
| 发布 tag | `v0.6.0`（annotated `6740cbd63c0e769042a1bf60e99b01eecb43eead`）→ `6a22b5d21c509f99e71717f0bbd09676c90e71df`（2026-12-25T05:52:13Z） |
| 源码 v0.6.0 导入提交 | `f679a12` |
| 建议归档路径 | `docs/contracts/contract-v1/{README.md, design.md, api-contract.md, db-change.md, external-dependencies.md, schemas/v1/, examples/, MANIFEST.json}` |
| 建议落位方式 | 由 DevOps/研发在根分支 `agent/feature/ae-1877` 上新增上述目录并发起 PR（或由拆解员指定直接落 `main`）；落位后把 commit SHA 回填索引文档与根 issue |
| 版本锚 | `contract-v1` + 本包 zip SHA-256 + 落位 commit SHA；冻结后任何字段/语义变化升 `contract-v2` |

### 4.3 与适配卡 v1 的对应

| 适配卡项 | 本附录落点 | 状态 |
|---|---|---|
| #2 契约载体（未知，owner 契约与架构设计） | `contract-v1` 文档 + Schema/示例 + 工作区文档/zip | 已产出（待 G1 评审） |
| #3 契约权威源（G1 冻结） | `contract-v1` 为唯一权威源；工作区文档 id + revision + 索引 | 待 G1 |
| #7 外部依赖条件（RealWorld / Brain 端点与凭据未知） | 本文件 D1–D3 + GAP-DEP-01..03 | 探测完成；缺口已登记 owner/最晚定版点/不可判处置 |
| #9 变更集成（仓库未知，owner DevOps） | D1 探测到仓库已就绪；P0-3 回填正式结论与流程 | 部分闭环 |
| #5 消费方独立运行（Brain 本地替身 / RealWorld） | `mock` 后端 + 录制夹具；RealWorld 未就绪前用 `examples/demo-app` | 替身就绪；环境待 P0-2 |

---

## 5. 探测边界与未做事项（如实声明）

- 本次仅只读探测：未修改仓库、未提交 commit、未触发任何 agent run、未启动/克隆 RealWorld、未读取或输出任何凭据内容。
- 未验证项：`aitest-brain` 实际调用延迟/输出稳定性/成本（P0-4）；仓库 777 单测在当前 Linux runtime 的复跑（P0-3）；RealWorld 版本选型/构建/数据重置与埋雷（P0-2）。
- 复查计划：G1 评审结论出来或 P1 启动前复查 D2/D3 状态；任一 P0 子任务回填后更新本表并记录复查时间。
