# aitest — 通用 AI 网页测试工具

一个**与具体项目无关**的本地命令行工具：在 Copilot / Codex 等 AI 助手的驱动下，只读探索网页系统、沉淀可追溯的知识库、把需求转成可确认、可执行的只读用例，并在**项目显式授权**下执行可回读、可清理的写能力。

需求链路固定为 **需求 → 生成上下文 → 用例草稿 → 人工确认 → 执行 → 报告追溯**：工具不调用大模型，由宿主 AI 依据工具输出的结构化上下文编写用例；人工确认按内容哈希绑定，确认后的用例才允许执行。

> 默认仍是只读：保存、提交、删除、发布、启停等写操作一律拒绝，并在网络层与页面点击层双重拦截、全程留审计。只有项目档案 `write_policy` 明确授权、能力声明了 `readback` 与清理/恢复方式、且通过 `aitest apply run` 执行时，才会放行**该计划内的单次请求**；任何失败、超时或中止都会执行清理并列出残留。

## 1. 交付物

| 包 | 用途 | 解压后 |
| --- | --- | --- |
| `aitest-portable-win-x64-v0.3.5.zip` | Windows 日常使用 | 内含 Node 运行时、已构建代码与生产依赖；双击/执行 `aitest.bat`，**无需安装 Node.js、无需管理员权限** |
| `aitest-source-v0.3.5.zip` | 提交到私有 Git 仓库 | 源码、测试、脚本、示例；执行 `npm install && npm run build` 后使用 |

两个包都由 `npm run package` 重新生成，输出在 `release/`。

## 2. 系统要求

- **便携包**：Windows 10/11 x64，系统自带 Microsoft Edge 或已安装 Google Chrome。
- **源码包**：Node.js ≥ 22，npm；系统 Edge / Chrome（或另行安装 Chromium）。
- 不需要任何外部大模型 API；不依赖 LLM 即可跑通「探索 → 知识 → 只读用例 → 报告」与「授权写计划 → 回读 → 清理」。

## 3. 快速开始

### 3.1 Windows 免安装包

1. 解压 `aitest-portable-win-x64-v0.3.5.zip` 到任意目录（例如 `D:\aitest`）。
2. 打开「命令提示符」，进入该目录，执行：

```bat
aitest.bat --help
```

3. 日常用法由 Copilot / Codex 代跑，见第 5 节。

### 3.2 源码包

```bash
unzip aitest-source-v0.3.5.zip
cd aitest-0.3.5

# Linux / macOS
sh scripts/install.sh

# Windows
scripts\install.bat

node dist/cli.js --help
```

也可以直接：

```bash
npm install
npm run build
node dist/cli.js --help
```

## 4. 五分钟演示（完全离线）

示例站点是零依赖本地小应用（登录、菜单、列表、详情，并带 Delete/Publish/Save 写按钮用于验证只读守卫）。

```bash
# 终端 1：启动示例站点（源码包）
node examples/demo-app/server.mjs
# 输出：示例站点已启动：http://127.0.0.1:4173

# 终端 2：创建项目并登录
export AITEST_HOME="$PWD/.demo-home"
export DEMO_USER=demo
export DEMO_PASSWORD=demo123

node dist/cli.js init demo --base-url http://127.0.0.1:4173 --read-post /api/items/query
cd demo
node ../dist/cli.js auth set \
  --username-ref env:DEMO_USER \
  --password-ref env:DEMO_PASSWORD \
  --login-path /login \
  --success-url-contains /app
node ../dist/cli.js login
node ../dist/cli.js explore --module 示例
node ../dist/cli.js kb search 示例
node ../dist/cli.js case run ../examples/demo-app/cases/items-readonly.yaml
node ../dist/cli.js report show
```

Windows 便携包对应命令（在解压目录下）：

```bat
demo.bat

aitest.bat init demo --base-url http://127.0.0.1:4173 --read-post /api/items/query
cd demo
set DEMO_USER=demo
set DEMO_PASSWORD=demo123
..\aitest.bat auth set --username-ref env:DEMO_USER --password-ref env:DEMO_PASSWORD --login-path /login --success-url-contains /app
..\aitest.bat login
..\aitest.bat explore --module 示例
..\aitest.bat kb search 示例
..\aitest.bat case run ..\app\examples\demo-app\cases\items-readonly.yaml
..\aitest.bat report show
```

**预期输出（节选）**

```text
探索完成：passed
页面：7，新增知识：6，更新知识：1，缺口：4
读取请求：46，拦截写请求：0，拦截页面动作：0

- 示例站点总览  http://127.0.0.1:4173/app  [page-...]
- 示例列表      http://127.0.0.1:4173/app/items  [page-...]
...

用例：demo-items-readonly — 示例站点：登录、列表、详情与接口回读
结果：passed（步骤 11/11 通过）
报告：iterations/2026-12/runs/case-.../report.md
```

打开 `iterations/<月份>/runs/<运行ID>/report.md` 可以看到每步状态、断言期望/实际、截图、失败原因与只读审计。

## 5. 在 Copilot / Codex 中怎么用（面向非开发使用者）

你不需要背命令。把工具目录告诉 AI，用自然语言描述目标即可。下面是可直接照抄的对话示例。

### 示例 A：第一次接入并探索一个系统

> **你：** 这个文件夹里有一个测试工具 `aitest.bat`。请帮我创建一个叫 `demo` 的项目，被测系统是 `http://127.0.0.1:4173`。登录账号放在环境变量 `DEMO_USER` / `DEMO_PASSWORD` 里，登录页是 `/login`，登录成功后会跳到 `/app`。然后帮我登录，把菜单和页面都逛一遍（只读，不要保存或删除任何东西），最后告诉我系统有哪些页面。

AI 会依次执行（它在终端里代跑，你只需要看结果）：

```text
aitest.bat init demo --base-url http://127.0.0.1:4173 --read-post /api/items/query
→ 已创建项目：demo / 状态：ready_readonly

aitest.bat auth set --username-ref env:DEMO_USER --password-ref env:DEMO_PASSWORD --login-path /login --success-url-contains /app
→ 登录配置已更新（只保存凭据引用，不保存明文）

aitest.bat login
→ 登录成功，当前地址：http://127.0.0.1:4173/app
→ 登录态已保存：...\knowledge\state\127.0.0.1.json

aitest.bat explore --module 示例
→ 探索完成：passed；页面：7；新增知识：6；缺口：4
→ 读取请求：46，拦截写请求：0
```

AI 最终会用自然语言告诉你：有哪些一级菜单、每个页面能做什么、哪些按钮属于写操作（已被跳过、列为待确认缺口）、报告在哪里。

### 示例 B：按需求验证一条只读链路

> **你：** 基于刚才的知识，帮我验证「登录后能看到示例列表，列表至少 3 条，点进详情能看到状态是 active」。写成用例执行，失败要告诉我卡在哪一步。

AI 会创建 `demo/iterations/...` 之外的用例文件（例如 `demo/cases/items.yaml`），然后：

```text
aitest.bat case validate demo\cases\items.yaml
→ 用例校验通过：demo-items / 步骤数：8

aitest.bat case run demo\cases\items.yaml
→ 结果：passed（步骤 8/8 通过）
→ 报告：iterations\2026-12\runs\case-...\report.md
```

失败时输出会明确指出步骤、期望值与实际值，例如：

```text
- [failed] list-has-rows expect_count：断言失败：期望 不少于 3，实际 0
报告：iterations\...\report.md
```

### 示例 C：按需求生成用例并人工确认

> **你：** 这份需求是「登录后示例列表至少 3 条，点进详情能看到状态」。请把它导入项目，生成测试场景和用例草稿，覆盖正常、边界和异常；我要先看过再确认执行。

AI 会执行：

```text
aitest.bat req add requirements\列表需求.md --id REQ-1
→ 已导入需求：REQ-1（v1）

aitest.bat case draft --req REQ-1 --out cases\context\REQ-1.json
→ 生成上下文：REQ-1 — 列表需求（v1）
→ 相关知识：6 / 6 条；可用能力：8 个

# AI 依据上下文在 cases\draft\ 写 5 个场景的草稿（正常 / 空列表 / 未登录 / 数量边界 / 接口异常）
aitest.bat case validate cases\draft\REQ-1-list.yaml
→ 用例校验通过：REQ-1-list / 需求关联：REQ-1

# 到这里 AI 停止：把草稿路径和校验结果交给你本人过目
```

确认必须由**你本人**执行（AI 不得代替确认，也不得代填他人姓名）：

```text
aitest.bat case confirm cases\draft\REQ-1-list.yaml --by <你的真实姓名>
→ 用例已确认 / 确认人：<你的真实姓名> / 内容哈希：...

aitest.bat case run cases\confirmed\REQ-1-list.yaml
→ 结果：passed（步骤 5/5 通过）
→ 追溯：需求 REQ-1 → 用例 REQ-1-list → 5 个步骤 → 1 份证据
```

未确认的草稿直接运行会被拒绝（退出码 3）；`case confirm` 的 `--by` 没有默认值，必须显式给出；确认后改动文件，旧确认自动失效，需要重新确认。

**外部用例**（没有 `requirement_ids`、从外部测试用例集录入的用例）同样可以确认，来源由用例文件路径承担；确认记录会写入文件 `case_sha256` 与解析后用案哈希 `case_hash`，运行结果的 `traceability.case` 会带上 `file_sha256` / `case_hash`，并在确认内容未变时置 `hash_verified=true`。缺 `expected_items` 的需求驱动用例可以在确认阶段通过，但严格模式运行仍以 `blocked:tool / expected_items_missing` 结束。

### 示例 D：查看与确认知识

> **你：** 把关于「示例列表」的知识找出来，告诉我每条知识的来源和可信度；没把握的先不要当成结论。

```text
aitest.bat kb search 示例
→ page-... [page/inferred/medium] 示例列表 score=8
→ entity-... [entity/inferred/medium] 示例列表 - 列表字段 score=... 

aitest.bat kb get page-...
→ 来源：[runtime] http://127.0.0.1:4173/app/items
→ 证据：[screenshot] iterations/.../screenshots/002-....png
```

确认某条知识后，AI 可以执行 `aitest.bat kb confirm <id>`，状态变为 `confirmed`。

### 示例 E：让它自己问缺失信息

> **你：** 我要测一个新系统，你先看看还缺什么，只问必要的问题。

```text
aitest.bat ask
→ 待确认问题：
  - q-... [environment][阻塞] 被测系统的访问地址是什么？（默认：http://127.0.0.1:4173）
  - q-... [auth] 登录需要哪些信息？请提供登录方式与账号凭据的引用（不要提供明文密码）。
```

回答后写入项目档案，答过的问题不会重复问：

```text
aitest.bat answer q-... --text "地址是 http://192.0.2.10，账号用环境变量 QA_USER"
→ 已回答：... / 确认人：user
```

## 6. 命令一览

| 命令 | 说明 |
| --- | --- |
| `aitest init <name> [--base-url <url>] [--dir <dir>] [--read-post <patterns>] [--template <名称或目录>] [--force]` | 创建项目目录并登记；`--template web-readonly` 使用内置项目包模板（模板只提供默认值，显式参数优先）；目标已有 `project.yaml` 时只补齐缺失文件、不写回档案；显式 `--base-url` / `--description` / `--read-post` 与既有值不一致会报错并提示直接编辑档案 |
| `aitest project list \| use <name> \| status \| validate [--dir] \| export [--out <zip>]` | 项目列表、切换、状态、项目包校验、导出 |
| `aitest project template list` | 列出内置项目包模板 |
| `aitest req add <file> [--id] [--title] [--tag]` / `aitest req list` / `aitest req show <id>` | 需求导入、列表与查看（带来源、内容哈希与版本历史；历史只保留版本元数据，旧正文不保留） |
| `aitest case draft --req <id> [--out <file>] [--limit <n>]` | 生成需求上下文包（需求正文、相关知识、能力/配方、用例 schema、约束） |
| `aitest source add --git <url> [--ref] \| --path <dir> \| --zip <file> [--name]` | 接入源码（只存引用） |
| `aitest source list \| sync [name] \| index [name]` | 源码状态、增量同步、静态索引 |
| `aitest auth set ... [--auth-post <patterns>]` | 配置登录页、选择器与凭据引用（拒绝明文）；逗号分隔声明登录 POST 接口 |
| `aitest login [--headed] [--relogin]` | 登录并按域名保存登录态；已有有效登录态默认复用并跳过表单填写，`--relogin` 强制重登 |
| `aitest explore [--module <m>]... [--max-pages] [--depth] [--budget-seconds] [--no-screenshot] [--headed] [--browser] [--relogin]` | 只读探索并生成知识；默认复用登录态，`--relogin` 强制重登 |
| `aitest kb list \| search <q> [--all] \| get <id> \| confirm <id> \| export \| add` | 知识库操作；`search --all` 跨项目检索 |
| `aitest ask [--topic/--question/...]` / `aitest answer <id> --text` | 按需提问与回答 |
| `aitest case validate <file> [--lenient]` / `aitest case confirm <file> --by <真实姓名> [--lenient] [--accept-migration]` / `aitest case list` | 用例校验（含需求/知识引用、预期覆盖、数据前提与捕获声明）；严格模式默认开启，`--lenient` 仅用于历史用例迁移；无可用项目时带需求引用的用例直接拒绝，其余仅做结构校验并明示未校验知识引用/断言目标；人工确认必须由用户本人执行，`--by` 无默认值 |
| `aitest case run <file\|用例 id> [--lenient] [--continue-on-failure]` | 只读用例执行；严格模式默认开启，预期项未被断言/回读覆盖或缺证据时只能以 `blocked` 结束；支持 `click`、`select`/`choose`（含 `values` 多选）、`fill`（`value_ref` 引用）、`hover`、`press`、`auth_prompt`、`expect_value`、`download`、`expect_file`、`expect_document`、`assert_data_distinct`、`wait_for_response`/`expect_response` 与三种截图模式；有效登录态直接复用，失效时自动重新登录；失败后可用 `--continue-on-failure` 继续只读取证 |
| `aitest case migrate <file> [--out <file>]` | 为历史用例按已有断言/回读生成 `expected_items` 迁移草稿；不覆盖已有预期项，输出文件已存在时拒绝 |
| `aitest evidence scan <dir>` | 扫描证据目录中的凭据模式；命中时返回退出码 3 并列出文件与行号 |
| `aitest evidence pack <run-dir>... [--probe-dir <dir>] [--out <file>]` | 统一打包工具运行目录与独立探针目录：键值/URL/Cookie/文件名脱敏、凭据扫描、逐文件 sha256 清单与 index；缺 `result.json`/`audit.jsonl`、混用工具产物或扫描命中时拒绝打包 |
| `aitest capability list \| validate [file] \| show <id>` | 查看能力库、校验能力文件、查看单个能力是否可执行 |
| `aitest write policy show \| set ...` | 查看/设置写授权（默认 denied；approved 需显式给出 ops/env/scope/approval-ref） |
| `aitest apply validate <plan>` / `aitest apply run <plan>` / `aitest apply status [run-id]` | 校验、执行写计划，查看生效与清理结果 |
| `aitest report list \| show [run-id] \| export [run-id]` | 运行报告 |

全局选项：`--json`（结构化输出，供 AI 解析）、`--project <名称或目录>`。

跨项目检索（需要先登记多个项目）：

```bash
aitest kb search "关键词" --all --limit 10
# 结果带 project 字段；坏项目会跳过，并在 --json 的 skipped 中列出原因
```

退出码：`0` 成功；`1` 失败/配置错误；`2` 参数错误（含显式传入的非法数字/枚举、缺参数、未知选项）；`3` 被阻塞（缺权限、写操作被守卫拦截、导航到白名单外等）或缺少必要输入（JSON 中 `code: CONFIG_MISSING_INPUT`，例如环境变量未设置，应先向用户追问）。
`--json` 模式下，参数错误与业务错误都会在 stdout 输出 `{"status":"error","code","message","hint"}`，便于宿主 AI 解析。

## 7. 只读安全模型

1. **网络层**：Playwright 路由拦截所有同域请求，按 `GET/HEAD/OPTIONS` 与项目声明的只读 POST 判定；其他方法直接 `abort` 并审计。域名白名单之外的请求同样拦截。
2. **重定向与最终地址**：顶层导航在每一跳校验 `Location`，并校验最终 `page.url()` 的 host 必须在 `allowed_hosts` 内；命中白名单外重定向时导航被终止，记录 deny 审计，不执行页面快照/截图/写知识。登录跳转同样受此约束。
3. **SSO / 登录域名**：SSO 或登录会跳转到的域名必须由项目 `allowed_hosts` 显式配置；工具不会因为登录流程自动放宽默认策略。
4. **页面层**：注入点击/提交守卫，命中「保存/提交/删除/发布/Delete/Save…」等文案时阻止默认行为并记录。
5. **策略层**：写能力默认关闭。只有 `write_policy.status: approved` 且操作、环境、作用域都在允许列表内时，`apply run` 内的对应请求才会被放行；`case run` 永远只读。放行是按“能力声明的 method + path”单次授予并在请求结束后立即收回，页面脚本额外发出的写请求仍会被拦截。
6. **审计**：每个请求记录 `effect/decision`，写入项目的 `knowledge/audit/events.jsonl` 与每次运行的 `audit.jsonl`；拒绝事件带 `category`（`denied_by_policy` 真安全拒绝 / `internal_error` 路由已处理或网络抖动等内部异常），正常只读请求不会产生拒绝记录；报告汇总「读取请求 / 拦截写请求 / 拦截页面动作」。
7. **脱敏**：审计、知识条目中的请求 URL、报告与结构化结果会在落盘前对查询参数脱敏；除 `token / access_token / session / password / key / ticket / secret` 等令牌外，还覆盖 `username / user / par / SAMLRequest / SAMLResponse / SigAlg / Signature / code / state`（账号、SAML 一次性票据与签名、OAuth 状态码），普通业务字段（如 `pageIndex`）保持原值。账号值统一映射为加盐的稳定不可逆 token `u_<sha256(盐+账号) 前 8 位>`（同一账号同一 token、不同账号不同；盐只存于用户配置目录，不随产物落盘），口令等其余敏感值落为 `***`；响应体与错误消息中按键出现的账号同样处理。
8. **登录流程的最小豁免**：仅在登录进行中（从登录页到成功页之间，含 SSO 页面跳转）放行登录表单的提交与提交按钮点击——判定覆盖三种情况：submitter 命中 `auth.selectors.submit`、submitter 位于登录表单内、或表单 action 命中 `auth_post_patterns` 已声明的认证接口。登录流程标记随同源页面跳转保留，登录成功或失败后立即清除；非登录流程的 `submit/save/delete` 仍拦截，默认拦截词表不删减。
9. **SSO 登录 POST（显式声明）**：必须用 `aitest auth set --auth-post /bff/sso/rest/signIn,/sso/acs` 显式声明登录接口；未声明的 POST 一律拒绝，声明之外的写 POST 仍拒绝。声明只让登录流程内的这些接口按“会话建立”放行，不会成为业务写入口。
10. **凭据与登录态**：`auth set` 只接受 `env:变量名` 或 `file:路径#键名`，拒绝明文；口令不进入日志、报告、截图或知识库。POSIX 下登录态文件写为 `0600`、目录 `0700`；Windows 依赖用户目录 ACL（工具不额外写入凭据文件，`file:` 引用请自行限制访问权限）。
11. **登录态复用**：`explore` 与 `login` 都优先复用当前 host 的 `storageState`，不会无条件重登；复用前会探测落地页，按「URL 登录模式（`/sso/login`、`/login`、`/signin` 等）」与「可见口令框」判定会话是否仍有效，任一命中即自动执行正式登录。`login` 仍可复用时以 `reused / skipped` 退出，仅在无登录态、登录态失效或显式 `--relogin` 时才填写并提交登录表单。`explore` 若最终只落到登录页，状态为 `blocked` 并给出 `login_required`，不会把登录页当作探索结果判为通过。
12. **按钮菜单与导航配方**：`explore` 使用 `explore.menu_selectors`（默认收敛到 `nav` / `aside` / `[role="navigation"]` 等导航容器内的链接、按钮与 `[role="menuitem"]` / `[role="tab"]`；页面内容区按钮默认不作为菜单候选，确需时可设 `explore.allow_content_buttons: true`）发现菜单；点击后按 URL、标题、主内容与 DOM 规模判定是否激活，写操作文案记为缺口且不点击。点击只在页面内展开子菜单或切换面板时，记为一次 `explore_menu` 激活并把新出现的菜单项排到下一层（需要 `explore.depth ≥ 2`）；隐藏的菜单项不参与点击。每次点击前按 `explore.readiness` 等待页面就绪（`auto` / `selector` / `network` / `url`），并先做可交互性预检：不可见、已禁用、被遮挡或无尺寸的项快速跳过并记录原因，不会逐个等满点击超时；元素被重渲染后按文案重新定位并重试一次。失败缺口区分「未找到 / 未就绪 / 无变化 / 超时 / 不可见 / 未悬停父项 / 未展开子菜单 / 已禁用 / 被遮挡 / 无尺寸」，报告分列点击超时与就绪超时。折叠菜单（子项只在悬停父项后才渲染）会先短暂悬停父项、按新快照把可见子项以父项关系入队再继续探索；项目判态规则识别到页面状态切换时，会丢弃切换前的候选队列、重新快照并重新悬停父项，不复用旧稳定键与可见性。悬停子项在离开页面再返回时不会被“当前快照不可见”判为失效：点击前先按父项重新悬停恢复浮层；只有父项本身不存在时才丢弃。带子菜单的父项按结构识别（`li:has(ul)`、`[aria-haspopup]`、`[aria-expanded]`），内核不依赖框架类名；悬停后重新取快照，并把 body 顶层独立浮层（portal popup）内的可见菜单项一并纳入发现；常驻固定/绝对定位操作条（overlay）按页面本体处理。浮层与操作条项都不进入普通点击/跳转队列，但完整保留在链接、按钮与写入口证据中。模块同名/前缀与结构父项优先探测，通用父项上限由 `explore.hover_probe_limit` 配置（默认 8）；自定义结构用 `explore.hover_parent_selector` 声明。需要项目级入口时，用 `recipes/navigation.yaml` 声明显式步骤（`goto/click/hover` + `text/selector/url` + 可选 `expect_url_contains`、`wait_selector`、`wait_timeout_ms`），核心不内置任何项目选择器。

只读用例支持 `click`（任意元素，页签/div/按钮）与 `select`/`choose`（原生或自定义下拉）；选择器与选项文案只来自用例文件。元素/选项文本命中写操作词直接 blocked；动作触发网络写请求会被网层中止并标记 blocked，不继续执行。

断言默认按超时轮询，异步渲染的列表不需要额外的等待动作：

```yaml
steps:
  - { id: open, action: goto, path: /reports }
  - { id: tab, action: click, selector: ".tab", text: 手动生成报告 }
  - { id: rows, action: expect_count, selector: ".record-item", min: 1, timeout_ms: 8000, poll_interval: 200 }
```

- `expect_visible` / `expect_text` / `expect_count` / `expect_url` 与 `readback` 都支持轮询：首次立即取值，未通过按 `poll_interval` 重试，默认 `timeout_ms: 5000`；`timeout_ms: 0` 表示只取一次。
- 失败信息包含选择器、期望、最后观测值、耗时与轮询次数；`--json` 的 `assertions[]` 同时带 `selector` / `attempts` / `elapsed_ms`。

验证只读拦截：

```bash
node dist/cli.js case run examples/demo-app/cases/blocked-write.yaml
# 结果：blocked（写操作链接被拒绝），退出码 3
```

### 7.1 写能力：授权、回读与清理

写能力不是“打开开关就什么都能写”。三条同时满足才会放行：

1. **项目授权**：`project.yaml` 的 `write_policy.status` 必须是 `approved`，并提供 `allowed_ops`、`allowed_environments`、`allowed_scopes`、`approval_ref`；`rollback` 不能是 `none`。可选 `window`（时间窗）、`forbidden_ops`、`max_writes_per_run`、`allow_irreversible`。
2. **能力声明**：能力文件放在项目 `capabilities/*.yaml`。写能力必须声明 `readback`，并声明 `reversible: cleanup`（删除）或 `reversible: restore`（恢复原值，需同时声明 `before`）。没有回读或没有清理/恢复声明的能力会在 `capability list` 中标记为不可执行，`apply run` 直接拒绝，**不会发出任何写请求**。
   - **回读判定**：`readback` 必须包含值断言（`equals` / `exists` / `contains`，或 `ui.text_contains`）；`ui.visible` / `ui.count` 只表示元素存在与否，不作为写成功的值断言。不能只凭 HTTP 2xx 判成功；`kind: config` 的写能力必须用 HTTP 重新读取**同一对象与同一 `json_path`**（或 `readback.same_as: before`），**readback 不接受 `ui`**；同时声明 HTTP 回读与 `ui` 时也必须以 HTTP 值判定，`ui` 不能短路回读。
   - **校验类请求只读**：`expect` / `before` / `readback` / `postconditions` / `cleanup.readback` / `restore.readback` 只允许 `GET/HEAD/OPTIONS`；声明写方法会在解析阶段报错、`apply run` 预检直接 blocked，不会发出请求。
   - **不可逆操作**：`destructive` / `irreversible` 能力**默认不可执行**；只有 `write_policy.allow_irreversible: true` 且该 operation 在 `allowed_ops` 中**逐项列名**（`*` 不覆盖不可逆操作）时才可执行，`capability list` 会显示「可执行（不可逆，无清理）」。
   - **清理句柄**：`reversible` 不为 `none` 的写步骤必须声明 `handle`（用于登记清理/恢复）；缺少 handle 时 `apply validate` 报错、`apply run` 在发请求前 blocked，避免留下无法清理的残留。
   - **路径模板**：`${input.id}` / `${result.id}` 等路径变量必须是单个路径段；含 `.`、`..`、`/`、`\`、`?`、`#` 或编码形式（如 `%2e%2e%2f`）会被拒绝，写许可绑定 `method + host + 规范化 pathname`。
3. **执行入口**：只有 `aitest apply run <plan.yaml>` 执行授权写；`case run` 永远只读，即使项目已授权。

```yaml
# project.yaml 片段
write_policy:
  status: approved               # denied | pending_authorization | approved
  allowed_ops: [data.seed, data.update, config.save]
  allowed_environments: [local]
  allowed_scopes: [data, config]
  window:                        # 可选；省略表示不限
    from: 2026-12-07T10:00:00+08:00
    to: 2026-12-07T12:00:00+08:00
  approval_ref: "DEMO-00001 / 2026-12-07 负责人确认"
  rollback: auto                 # auto | manual | none（auto/manual 都自动执行清理/恢复；manual 结果需人工复核；none 禁止写）
  forbidden_ops: [data.delete]
  max_writes_per_run: 10
  allow_irreversible: false
```

也可以用命令修改（未提供 `--status approved` 时默认仍是 `denied`）：

```bash
aitest write policy set --status approved \
  --allow-op data.seed --allow-op data.update \
  --allow-env local --allow-scope data \
  --approval-ref "DEMO-00001 / 2026-12-07 负责人确认" \
  --max-writes 10
```

能力文件最小结构（完整示例见 `examples/demo-app/capabilities/`）：

```yaml
id: items.create
title: 创建示例记录
effect: write                    # read | write | destructive
kind: data                       # data | config（config 写必须有 before）
operation: data.seed             # 与 allowed_ops 对应
scope: data                      # 与 allowed_scopes 对应
inputs:
  name: { type: string, required: true }
request:
  method: POST
  path: /api/items
  body: { name: "${input.name}" }
readback:                        # 写能力必填：写后重新读取
  path: /api/items/${result.id}
  json_path: name
  equals: "${input.name}"
reversible: cleanup
cleanup:                         # 清理声明；清理后回读确认不存在
  method: DELETE
  path: /api/items/${result.id}
  readback:
    path: /api/items/${result.id}
    exists: false
apply:
  mode: direct                   # direct | two_phase | async_job | manual | unknown
```

写计划按顺序执行，失败即停：

```yaml
id: demo.items-write
title: 造数 → 回读 → 更新 → 回读 → 恢复 → 删除
read_only: false
environment: local
scope: data
steps:
  - { id: seed, action: seed, capability: items.create, handle: item, input: { name: "自动造数-${run.short}" } }
  - { id: read1, action: query, capability: items.get, input: { id: "${item.id}" }, expect: { json_path: name, equals: "自动造数-${run.short}" } }
  - { id: update, action: save, capability: items.update, handle: item-update, input: { id: "${item.id}", name: "自动造数-已更新" } }
  - { id: restore, action: cleanup, handle: item-update }
  - { id: delete, action: cleanup, handle: item }
```

执行语义：

- **授权闸门**：每个写步骤在执行前检查 status / approval_ref / forbidden_ops / allowed_ops / 环境 / 作用域 / 时间窗 / 写入次数；未授权返回 `blocked: no_write_auth`，越界返回 `blocked: write_scope`，都不发请求。
- **单次请求许可**：网络层只放行与能力声明完全一致的 `method + pathname`，一次后立即收回；页面上其它脚本触发的写请求仍被拦截并审计。
- **生效模型**：`direct` 直接回读；`two_phase` 先执行 `confirm` 再回读（可选 `status` 轮询）；`async_job` 轮询 `status.terminal` 直到 `success` 或超时；`manual` / `unknown` 直接返回 blocked，不冒充成功。`two_phase` 的 `confirm` 按一次写入计入 `writes`、`max_writes_per_run`、`write.actions` 与审计，超限时在发送 confirm 前 blocked。
- **回读优先**：配置写记录 `before` 与 `after`，只以重新读取同一对象的结果判定成功，不采信页面提示或接口返回文案；`before` 不一致时在写入前失败。
- **清理与回滚**：任何失败、超时、异常都会按相反顺序清理/恢复所有已打开句柄。清理失败返回 `blocked: cleanup` 并列出残留，本次运行不判通过。写计划同一项目同时只允许一个运行（`knowledge/state/write.lock`，30 分钟残留锁自动接管）。
- **审计**：每次写与清理都记录 `run_id`、授权引用、作用域、操作、方法/URL/状态码、时间、`destructive`（是否破坏性/不可逆）与回读结果（`readback.passed` + 关键值），写入运行目录 `audit.jsonl` 与项目 `knowledge/audit/events.jsonl`；`write.actions` 同样带 `destructive`。响应体预览与回读值在落盘前按键脱敏（`token` / `password` / `access_token` 等置为 `***`），不会写入明文令牌。`write policy show/set` 同样记录本机操作者、旧值/新值与 `approval_ref`；审计拒绝事件带 `category`（`denied_by_policy` / `internal_error`）；报告「写操作与清理」章节列出写入阶段（write/confirm）、回读与回滚方式。
- **回滚语义**：`rollback: auto` 与 `manual` 都会在失败或结束时自动执行声明的清理/恢复；`manual` 额外要求人工复核清理结果，`none` 不允许写。

本地完整演示（不接触内网）：

```bash
node examples/demo-app/server.mjs --port 4173
aitest init demo --base-url http://127.0.0.1:4173
cp examples/demo-app/capabilities/*.yaml demo/capabilities/
aitest auth set --username-ref env:AITEST_USER --password-ref env:AITEST_PASSWORD \
  --login-path /login --auth-post /login
aitest write policy set --status approved \
  --allow-op data.seed --allow-op data.update --allow-op data.generate --allow-op config.save \
  --allow-env local --allow-scope data --allow-scope config --approval-ref local-demo
aitest apply run examples/demo-app/plans/items-write.yaml
aitest apply status
```

## 8. 知识库与源码索引

- 知识类型：`page / action / entity / state / rule / permission / gap`。
- 每条知识包含：`status`（confirmed/inferred/stale/conflicting/version_mismatch）、`confidence`、`sources`、`evidence`、`tags`、`version_ref`。
- 运行时探索产生的知识默认 `inferred`，来源是页面 URL + 截图；人工 `kb confirm` 后升级为 `confirmed`。
- 运行结果与报告包含：`environment`（id/base_url）、`state`（`{value: edit/view/unknown, source: project_rule/unknown, evidence}`）、`version`（tool/sources/environment）、`resource_hash`（`sha256` + `snapshot+requests`）；判态仅在项目 `explore.state_rule` 命中时写 edit/view，否则 `unknown`，不臆造。旧报告缺少这些字段时显示“未知”，仍可读取。
- 探索候选项默认收敛到导航容器与显式菜单角色；页面内容区的按钮不会被当作菜单项。确需点击内容区入口时，在 `project.yaml` 设 `explore.allow_content_buttons: true`，或使用项目级 `recipes/navigation.yaml` 声明点击步骤。
- 判态规则 schema（放在项目 `project.yaml`，示例见 `examples/state-rule.example.yaml`）：

```yaml
explore:
  state_rule:
    url_regex: "/edit/"        # 命中时使用 value
    value: edit                # edit | view
    selector: ".mode-label"    # 可选：读取元素文本
    map:                       # 可选：文本 -> edit/view
      初始状态: edit
      只读状态: view
  readiness:                   # 可选：每次导航/点击前的就绪判定
    mode: auto                 # auto | selector | network | url
    selector: "nav button"     # mode=selector 时必填：等待该元素可见
    timeout_ms: 10000          # 就绪等待上限
    settle_ms: 300             # 就绪后的静默期，避开重渲染抖动
```

- `readiness.mode`：`auto` 等 DOM + 网络空闲（最多 5s）后短静默；`selector` 等指定元素可见；`network` 必须等到网络空闲；`url` 要求地址在 `settle_ms` 内保持不变。就绪超时按「页面未就绪」记录，不会笼统归为“未能激活”。

- `--module` 产出校验：探索结束按模块统计命中页面并写入 `summary.module_pages`（JSON 与报告可读）。请求了模块但 `module_pages=0` 时，追加 `module_unreachable` 阻塞项与 `MODULE_UNREACHABLE` blocked 步骤，`status=blocked`，不会报 `passed`。模块命中面为页面标题、地址、入口文案与一级小标题；全局导航里的同名菜单不会把任意页面算作模块页。

- 导航配方 schema（放在项目 `recipes/navigation.yaml`，示例见 `examples/navigation-recipe.example.yaml`）：

```yaml
version: 1
steps:
  - action: click
    text: 项目卡
  - action: hover
    text: 更多
  - action: click
    text: 运行
    expect_url_contains: "/run"
    wait_selector: "#run-panel"   # 可选：点击前等待该元素可见
    wait_timeout_ms: 10000        # 可选：等待超时，缺省沿用 explore.readiness.timeout_ms
```
- 知识条目 ID 只允许字母、数字、点、下划线和短横线，且不能包含 `..` 或路径分隔符；`kb add --id`、`kb get`、`kb confirm` 遇到非法 ID 直接返回参数错误。
- `kb search --all` 遍历全局注册表，结果带 `project` 字段；单个项目目录缺失/解析失败只跳过该项目，不影响其它项目，并在 JSON 的 `skipped` 中列出。
- 源码索引记录 `仓库名@提交号:文件:行号`，覆盖路由、接口调用点、字段、校验、权限码（JS/TS）；.NET / Java 等用通用符号索引兜底。
- `source sync` 检测提交/文件变化，把引用受影响文件的知识标为 `stale`，避免过期知识被当事实使用。
- 支持 Git / 本地路径 / 压缩包三种接入；源码只记录引用与索引，不把仓库副本拷进项目目录。

## 9. 项目目录

```text
demo/
  project.yaml        # 项目档案：稳定 id、环境、登录引用、只读策略、待确认问题
  runs/               # 顶层运行目录（含 README；当前运行证据在 iterations/<月>/runs/）
  requirements/       # 需求原文与 req add 生成的需求条目（<id>.yaml）
  cases/              # draft/ 草稿、confirmed/ 已确认、confirmations/ 确认记录、context/ 上下文包
  docs/               # 接口文档、设计说明
  knowledge/          # 知识条目、索引、证据、登录态、审计
  sources/            # 源码引用（*.yaml）与索引（index/*.json）
  iterations/         # 每次运行的 result.json / report.md / 截图 / audit
  recipes/            # 关键链路配方
  capabilities/       # 能力库（读写原子能力，写能力受 write_policy 约束）
```

### 9.1 项目包与第二个项目接入

一个项目包 = 一个项目目录：`project.yaml` + `requirements/` + `knowledge/` + `capabilities/` + `recipes/` + `cases/`。
换系统时只替换这些项目数据，**不修改工具内核**；判定标准是同一版本、同一组命令能跑通，内核 `src/` 零改动。

```bash
aitest init project-b --template web-readonly --base-url https://example.internal
aitest project validate        # 档案、目录、需求、知识、能力、用例、确认记录逐项自检
```

- 内置模板：`web-readonly`（通用 Web 系统只读接入骨架）；`aitest project template list` 查看。
- 自定义模板目录：包含 `template.yaml`（schema `aitest/project-template@1`）与可选的 `project.template.yaml`，
  变量 `${name}`、`${base_url}`、`${description}`、`${project_id}`、`${created_at}` 在初始化时渲染；其余文件按目录复制。
- 第二个项目的真实接入（T-58/T-59）仍需要用户指定项目 B 后执行；本轮交付的是接入机制、模板与校验。
- 已有项目的目录重跑 `init --force`（含 `--template`）时，以磁盘上的 `project.yaml` 为权威：只补齐缺失文件，
  身份 ID、登录配置、环境、只读策略、写授权与问答状态都保留，档案不会被写回。
  显式传入的 `--base-url`、`--description`、`--read-post` 与既有值一致时视为无操作；不一致时直接报错，请编辑 `project.yaml`。

详细结构见 `PROJECT_LAYOUT.md`。

## 10. 质量与自检

```bash
npm run typecheck                    # TypeScript 类型检查
npm run lint                         # ESLint
npm test                             # 全部测试（单元 + 集成）
npm run coverage                     # 覆盖率门槛检查
npm run coverage:diff -- HEAD~1      # 本次提交的增量行覆盖率（需先生成 lcov）
npm run check:generic                # 内核与构建产物通用性自检（禁止项目专有名词）
npm run package                      # 生成源码包与 Windows 便携包
```

当前结果（2026-12-15，Node 24.22.2 / Linux）：

- 测试：65 个测试文件、684 个用例全部通过（含示例站点、重定向安全、SSO 登录与会话失效重登、登录页守卫、按钮菜单与悬停子菜单、模块页归属、异步断言、只读声明方法门禁、需求导入/上下文/确认门禁/追溯、项目包模板与校验、写能力校验与授权回归、配置写回读、审计与响应体脱敏、写计划清理、严格判定与预期覆盖回归夹具、响应捕获/隧道解包/控制台采集、证据包脱敏与清单、悬停/输入回读/按键/二次认证、级联下拉与多选、三种截图模式、失败继续取证、下载与 CSV/docx 比对）。
- 覆盖率：**语句 95.80%、分支 88.25%、函数 92.84%、行 96.42%**（阈值：行/语句/函数 ≥90%，分支 ≥85%）。
- 增量行覆盖率：v0.5.0 相对 v0.4.2（`76ba7a7`）**95.20%（654/687 行）**。
  - 浏览器页面上下文中的注入脚本（`addInitScript`、`page.evaluate` 回调）无法被 Node 端覆盖率采集，已用 `/* v8 ignore */` 标注并在测试中通过真实浏览器验证行为。
- 通用性：`npm run check:generic` 扫描 `src/` 与 `dist/` 的核心/构建文件（含 CLI 帮助与错误文案），0 命中。
- 示例站点集成链路：`init → auth set → login → explore → kb search → case run → report`；写链路：`写授权 → 造数 → 回读 → 更新 → 回读 → 恢复 → 删除 → 确认不存在 → 清理`，并验证未授权/越界/清理失败/手动生效方式均被拒绝且服务端数据符合预期。
- 另覆盖：网络层拦截 DELETE 与命中只读/认证声明的 PUT/PATCH/DELETE、外域/多跳/子资源重定向拦截、登录提交按钮豁免、SSO POST 流程内外差异、`login` 复用有效登录态与失效后自动重登、`--relogin` 强制重登、按钮菜单/悬停子菜单与导航配方、跨状态候选重建、模块不可达阻断、判态规则、运行元数据、页面层拦截 Delete 点击；写侧覆盖 check 请求只读、令牌绑定、配置写同对象回读、句柄强制、路径注入、不可逆口径与 two_phase 确认计数。

### 覆盖率未覆盖项的类别说明

| 类别 | 位置示例 | 原因 |
| --- | --- | --- |
| 浏览器进程与页面上下文 | `browser.ts` 启动全部失败、非 HTTP 请求、`route.fetch` 失败回退；`addInitScript`/`page.evaluate` 回调 | 需要特定环境故障或运行在页面上下文，Node 端无法采集；页面守卫行为由真实浏览器集成测试验证 |
| 探索中的登录失败包装 | `explore.ts` 登录步骤异常分支 | `performLogin` 的失败路径已单独测试；`exploreProject` 的外层包装未构造真实登录失败环境 |
| CLI 人读输出分支 | `kbCmds.ts` 人读条目的证据/标签格式、`projectCmds.ts` 源码展示、`exploreCmd.ts`/`caseCmds.ts` 部分输出组合 | 参数错误与 JSON 分支已覆盖；纯展示的排列组合未逐条枚举 |
| 压缩包边界 | `zip.ts` ZIP64/4GB 限制、异常压缩方式、损坏条目 | 不可在常规测试中构造超大/恶意输入；已覆盖非法压缩方式与 CRC 失败 |
| 内部错误兜底 | `commands/index.ts` 非 AitestError/CommanderError 的兜底 | 需要注入未预期异常，避免为覆盖率伪造错误路径 |

无「删除测试、跳过断言、放宽阈值」用于凑覆盖率。

## 11. 打包

```bash
npm run build
npm run package
```

`scripts/package.mjs` 会：

1. 执行通用性自检；
2. 生成 `release/aitest-source-v0.3.5.zip`（排除 `node_modules`、`dist`、`release` 与整个 `logs/`；运行证据只进日志/证据包，源码包不携带）；打包前校验源码包只含已提交文件，避免包内容与提交 SHA 不一致（确需临时打包可设 `AITEST_ALLOW_UNCOMMITTED=1`）；
3. 下载并校验 Windows x64 便携 Node 运行时（默认 `v22.20.0`，可用 `AITEST_NODE_VERSION` 或 `AITEST_NODE_WIN_ZIP` 覆盖），生成 `release/aitest-portable-win-x64-v0.3.5.zip`；
4. 若拿不到 Windows 运行时，仍生成源码包并提示改用 `scripts/install.bat` 一键安装 Node。

便携包结构：

```text
aitest/
  aitest.bat          # 双击或命令行入口（内置 node.exe）
  aitest.ps1
  demo.bat            # 启动本地示例站点
  使用说明.txt
  runtime/node.exe    # Windows x64 Node 运行时
  app/dist/           # 已构建代码
  app/node_modules/   # 仅生产依赖（commander / yaml / playwright / playwright-core）
  app/examples/       # 示例站点与用例
  app/*.md
```

## 12. 并发使用约束

只读命令（探索、用例、索引）仍建议**同一项目目录、同一时间只运行一个命令**：运行目录、知识索引与审计文件共享项目目录，并发可能互相覆盖。

写计划有额外保护：`apply run` 会在项目 `knowledge/state/write.lock` 上获取独占锁，同一项目同时只允许一个写计划；锁超过 30 分钟视为残留并可接管。锁只防止写计划互相清理数据，不替代对共享测试环境的授权与时间窗。

## 13. 已知限制与验收边界

- **不做**：MCP 适配层、平台 UI、多用户审批、内置大模型调用。需求→用例由宿主 AI 依据 `case draft` 上下文编写，工具只负责校验、确认、执行与留证。
- **项目 B 未接入**：第二个项目的真实接入需要用户指定系统、源码与环境；本轮已交付模板、校验与接入文档，T-58/T-59 保持待执行。
- **真实需求用例的站点执行**：本轮已用一份真实报告类需求完成导入、上下文生成与草稿校验；其站点执行需要对应环境与账号，由用户/浏览器验收安排，本轮不代替真站验收。
- 写能力只覆盖能力文件中声明的 HTTP 原子操作；页面上的任意点击保存仍不在写计划内，不能靠 `click` 绕过写守卫。
- 写计划要求目标系统提供可读取的回读接口；只有页面提示、没有可回读对象的写能力会被判为不可执行。
- 只读探索默认全菜单浅逛 + 指定模块深挖；不遍历全部分页，不做任意 URL 爬取。
- 若系统使用 SSO 或跨域登录，必须把登录相关域名加入 `allowed_hosts`；重定向到未声明域名会被拦截并终止运行。
- 浏览器优先系统 Edge → Chrome → 内置 Chromium；便携包不带浏览器，若机器两者都没有，会提示安装 Chromium。
- 在仅能访问内网的环境里，`source add --git` 需要本机 Git 与仓库访问权限；没有 Git 时可用 `--path` / `--zip`。
- **Windows 验收边界**：本包在 Linux 构建环境完成构建、自动化测试与打包，便携包内含 Windows x64 Node 运行时与全部生产依赖；受当前环境限制，未在真实 Windows 机器上实机执行。请在目标机解压后执行 `aitest.bat --help` 与第 4 节演示确认；如遇启动异常，请保留完整命令行输出。
- 浏览器验证（登录、探索、用例、写计划）已在 Linux 上以系统 Chrome 完成；Windows 上浏览器行为需按同一流程复验。
- 真实测试环境的写验证必须在用户明确授权的项目/节点/时间窗内由人工安排；本包只对本地示例站点执行写操作。

## 14. 故障排查

| 现象 | 处理 |
| --- | --- |
| `无法启动浏览器` | 安装 Microsoft Edge 或 Google Chrome；或执行 `npx playwright install chromium` 后用 `--browser chromium` |
| `登录未成功` | 检查 `auth set` 的登录路径、选择器与 `success_url_contains`；确认环境变量已设置 |
| `未识别到菜单链接或菜单按钮` | 在 `project.yaml` 调整 `explore.menu_selectors`（默认已含 `button` / `role=menuitem` / `role=tab`），或确认登录态有效 |
| 每次 explore 都要求重新登录 | 检查 `knowledge/state/<host>.json` 是否存在且有效；有效态下默认不重登，`--relogin` 才会强制重登 |
| `页面存在写操作入口` 缺口 | 正常现象：探索不点击写按钮；写操作要单独声明能力与授权后用 `apply run` 执行 |
| `blocked: no_write_auth` | 写授权未开启或操作/时间窗/审批引用不匹配；执行 `aitest write policy show` 核对 |
| `blocked: write_scope` | 环境、作用域或写入次数越界；核对 `write_policy.allowed_*` 与计划中的 `environment/scope` |
| `blocked: cleanup` | 清理/恢复失败，报告会列出残留；先按残留清单人工处理，再修复能力文件的 `cleanup/restore` |
| `能力 ... 不可执行` | 写能力缺 `readback`，或缺 `cleanup`/`restore`；补齐后再运行 `capability validate` |
| `case run` 返回 3 | 被只读守卫拦截（如尝试点击 Delete）；按提示改用例或等待写能力阶段 |
| 知识条目为 `stale` | 源码或环境已变化；执行 `source index` / `explore` 复核后再使用 |
| Windows 下中文乱码 | 使用 Windows 10/11 自带终端；`install.bat` 首行与便携 `aitest.bat` 均设置 `chcp 65001`，`install.ps1` 保存为 UTF-8 BOM |

## 15. 目录导航

- `QUICKSTART.md`：非开发使用者的最短路径与对话模板。
- `PROJECT_LAYOUT.md`：源码结构、项目工作区、文件格式与扩展点。
- `CHANGELOG.md`：版本变更记录。
- `examples/demo-app/`：离线示例站点、三条示例用例（通过/失败/被拦截）与需求驱动用例样例。
- `templates/web-readonly/`：内置项目包模板（接入新项目时只填项目数据）。
## 16. 严格判定、响应捕获与证据包（v0.4.2）

本版把「通过」从“已写的断言都通过”收紧为“用例声明的预期都有可复核证据”，并补齐接口响应、控制台与统一证据出口。三项能力分别是严格判定、响应捕获与统一证据出口。

### 16.1 严格判定

用例可以显式声明预期项与数据前提：

```yaml
expected_items:
  - id: e-high
    description: 高档图标可见
  - id: e-mid
    description: 中档图标可见
  - id: e-visual
    description: 视觉舒适（人工确认）
    criterion: manual
    manual_evidence:
      confirmed_by: <确认人>
      confirmed_at: 2026-01-01T00:00:00Z
      evidence: review/visual.png
data_preconditions:
  - id: d-vendor
    description: 至少存在两个不同生产厂家
    min_distinct: 2
    dimension: 生产厂家
steps:
  - id: high
    action: expect_visible
    selector: .icon-high
    covers: [e-high]
  - id: vendors
    action: assert_data_distinct
    selector: td.vendor
    min_distinct: 2
    data_precondition: d-vendor
    covers: [e-vendor]
  - id: filter
    action: select
    selector: '#vendor'
    value: 甲
    data_precondition: d-vendor
    data_probe:
      value: 甲
      value_selector: td.vendor
      row_selector: '#rows tr'
      min_distinct: 2
    covers: [e-vendor]
```

- 每个机器预期项必须被步骤的 `covers`（或预期项上的 `step_ids`）绑定到至少一个带**断言**的步骤；`click` 的 url、`select` 的 selected_text/value、`fill` 的 value_length 等自动回显与显式 readback 只作为诊断信息，不能作为预期项覆盖证据。`case validate` / `case confirm` 严格模式会逐条列出未覆盖项，`case run` 与 `validate` 结论保持一致。
- `criterion: manual` 的预期项必须提供 `manual_evidence`；否则运行结果为 `blocked`，原因码包含 `manual_verification_required`。工具不代替人工判定。
- 交互步骤（`click`/`click_link`/`select`/`choose`/`fill`）的效果只能由其后、且中间没有其他交互步骤的第一个观测步骤承担；两个交互之间没有观测时，前者记 `evidence_insufficient`。导航、登录、截图不打断归属。
- `assert_data_distinct` 要求选择器命中至少 `min_distinct` 个不同文本。筛选步骤可绑定 `data_probe`：记录筛选前的值集合/行集合与筛选后的行集合，判定“取值集合不足”“目标值不在当前行集合”“过滤前后行集合一致”三类无区分力，均判 `blocked:data`；筛选前 0 行、筛选后 0 行或读取异常均判 `blocked:tool`（`data_probe_unreadable`），不生成通过的区分力断言。合法的“筛选后无结果”用 `expect_count: 0` 显式断言，`data_probe` 不承担判空职责。
- **需求驱动用例**（`requirement_ids` 非空）在严格模式下必须声明 `expected_items`；没有预期模型时整条 `blocked`，原因码 `expected_items_missing`。`--lenient` 下降为警告；无需求关联的独立用例只给警告、不阻断。
- `case run` 默认严格；历史用例可用 `case migrate` 生成 `expected_items` 草稿（带 `migration` 机器可读标记：草稿状态、生成时间/生成者、源文件 hash）。迁移只映射已有断言，不保证覆盖需求全部子项；`case confirm` 对未显式 `--accept-migration` 的草稿直接拒绝，确认记录保留迁移来源与确认人/时间。`--lenient` 仅用于过渡：证据缺口降为警告并在结果中记录，生产默认不使用。

结果与报告新增 `verification` 字段：判定模式、`expected_items_declared`、逐项 `expected_items[]`（id/描述/判据类型/绑定步骤/断言与实际值/readback/人工确认记录）、预期覆盖（total/covered/uncovered）、缺证据步骤、是否因门禁强制改为 blocked。报告同时输出「预期项证据」表，可直接看到每条预期用了什么断言、实际值多少。

### 16.2 响应捕获与控制台

用例声明要捕获的接口，默认只抓声明接口的 JSON 响应；全量捕获必须显式 `capture.response: all`：

```yaml
capture:
  response: declared     # declared | all | none
  max_body_bytes: 262144
  interfaces:
    - id: items-query
      method: POST
      url_contains: /api/items/query

steps:
  - id: query
    action: wait_for_response
    interface: items-query
    expect:
      status: 200
      json_path: $.items
      min_length: 3
  - id: check
    action: expect_response
    interface: items-query
    expect:
      json_path: $.total
      equals: 3
```

- `wait_for_response` 等待匹配响应并断言；未命中判失败，不会静默通过。`expect_response` 只匹配**当前交互窗口**（最近一次点击/填写/选择之后）收到、且尚未被消费的响应；同一接口连续调用时不会复用上一条旧响应，匹配不到判失败。
- 响应与请求体在落盘前按键脱敏；超过 `max_body_bytes` 时只记录 `truncated` 与 sha256，不写入整包。
- 项目档案可声明隧道解包规则（属于项目知识，内核不内置具体路径）：

```yaml
network:
  tunnel:
    path_pattern: /bff/example/rest/proxy
    body_json_path: origin_req_path
    method_json_path: origin_method
```

审计与证据同时保留隧道地址与还原后的逻辑路径，便于核对“到底调了哪个接口”。

- 页面控制台错误与未捕获异常写入运行目录的 `console.jsonl`；无错误时保留空文件，报告会明确“未采集到错误”。响应证据写入 `network.jsonl`，完整响应体不进入 `result.json`（只保留状态、哈希与预览）。

### 16.3 统一证据出口

```bash
aitest evidence pack iterations/2026-01/runs/case-xxx --out evidence.zip
aitest evidence pack iterations/.../run-a iterations/.../run-b \
  --probe-dir probes/2026-01-01 --out evidence.zip
aitest evidence scan iterations/2026-01/runs/case-xxx
```

- 工具运行目录必须包含 `result.json` 与 `audit.jsonl`，缺失即拒绝打包；外部探针必须是独立目录，若其中出现 `result.json`、`audit.jsonl`、`network.jsonl`、`console.jsonl`、`report.md` 或 `evidence.zip` 视为混用并拒绝。
- 打包前对 JSON/JSONL/文本/文件名做键值、URL、Cookie 头与账号脱敏，再做凭据模式扫描；已脱敏值（`***`、`u_xxxxxxxx`、`Bearer ***`）0 命中，未脱敏值命中即失败并列出文件与行号，不产出 zip。工具自身产出的 `network.jsonl` 若出现未脱敏凭据，视为上游脱敏缺陷直接拒绝。
- 包内生成 `index.md`（工具产物 / 非工具产物分区、每个运行的 run_id/状态、是否有响应体与控制台证据）与 `MANIFEST.sha256`（逐文件哈希）。
- 输出契约保持“只含用例结果与证据”：不写代码修改建议、需求建议或产品根因。


## 17. 只读交互补齐、稳定性与交付（v0.5.0）

### 17.1 悬停、按键、输入回读与页面内二次认证

```yaml
steps:
  - id: hover
    action: hover
    selector: "#save-button"
    tooltip_selector: "#tooltip"     # 可选；浮层文本只作运行记录
  - id: tip
    action: expect_text
    selector: "#tooltip"
    contains: 当前状态不可保存       # 是否满足需求由断言承担

  - action: fill
    selector: "#page-size"
    value: "100"
  - action: expect_value
    selector: "#page-size"
    equals: "100"                    # 也可用 contains / regex
  - action: expect_value
    selector: "#password"
    equals: "..."                    # sensitive: true 时结果只记录掩码

  - action: press
    key: Enter                       # 只支持 Enter / Escape / Tab
    selector: "#search"
```

- `hover`、`press`、`auth_prompt` 属于交互步骤：效果必须由紧随其后的第一个观测步骤承担，两个交互之间没有观测仍记 `evidence_insufficient`。
- `fill` 支持 `value_ref: env:变量名` 或 `value_ref: file:路径#键名`；运行时解析，用例文件、结果、报告只保存引用与长度，不保存明文。引用的环境变量缺失判 `blocked:environment`（`credentials_missing`），不判失败。
- 页面内二次认证用 `auth_prompt`，凭据只能来自引用：

```yaml
  - action: auth_prompt
    container: "#auth-dialog"        # 可选
    username_selector: "#auth-user"
    password_selector: "#auth-pass"
    submit_selector: "#auth-submit"
    username_ref: env:AITEST_TEST_USER
    password_ref: env:AITEST_TEST_PASS
    success_selector: "#auth-ok"     # 二者至少声明一个
    failure_selector: "#auth-denied"
    expect_outcome: success          # success / failure / either
```

- `login` 步骤会先探测已保存的登录态：有效则复用；失效时记录 `login.reuse_invalid` 并自动重新登录，而不是直接判失败。

### 17.2 下拉与多选稳定性

```yaml
  - action: select
    selector: "#model-trigger"
    text: 型号2
    option_selector: '[role="option"]'
    option_timeout_ms: 5000
  - action: select
    selector: "#asset-trigger"
    values: [低压区域, 中压区域]      # 多选逐项勾选
    option_selector: '[role="option"]'
```

- 打开下拉前先关闭上一个浮层，并优先按当前触发器的 `aria-controls` / `aria-owns` 限定可见选项，避免级联筛选时读到旧下拉残留选项。
- 选项内如有 `input[type=checkbox]` 则勾选复选框；否则点击选项，并在 `aria-selected` 仍为 false 时补点一次。
- 选项展开失败重试一次，仍失败给出可读的失败原因；等待时长由 `option_timeout_ms` 控制。

### 17.3 截图模式

```yaml
  - action: screenshot
    mode: element                    # viewport（默认）/ full / element
    selector: "#fixed-modal"
    name: modal
```

- `viewport` 只截当前视口，避免固定定位弹窗在整页拼接时被裁切或错位；`full` 保留整页；`element` 截指定元素。
- 截图前等待动画结束（`animations: disabled`），元素截图记录 `bounding_box`；报告可核对截图模式与元素边界。

### 17.4 失败后继续取证

```yaml
on_failure: continue_readonly
```

或命令行 `case run --continue-on-failure`：失败后继续执行后续只读步骤并取证，整条仍判 `failed`。认证失效、页面不可用、只读守卫拦截等不可恢复错误仍立即停止。

### 17.5 blocked 分类与稳定原因码

每个阻塞项记录 `category`（`tool` / `environment` / `data` / `irreversible`）与 `reason_code`（如 `data_insufficient`、`credentials_missing`、`write_guard`、`expected_item_uncovered`），`result.json` 的 `summary.blocked_by_category` 与报告摘要按分类计数。旧结果没有分类时显示“未分类”，不猜测。

多个阻断并存时，`result.json` 的 `primary_blocker` 是主因、`secondary_blockers[]` 是其余项；主因按 `irreversible > environment > tool > data` 现场判定，次要项不改变主类。报告同时展示主因与次要阻断。

环境类失败的稳定原因码包括：`navigation_failed` / `navigation_blocked`（页面打不开、重定向越界）、`login_unavailable`（登录结果无法确认）、`credentials_invalid`（登录页明确提示账号或口令错误）、`interface_not_ready`（`http_get` 未声明期望状态码时返回 4xx/5xx）。这些错误在 `continue_readonly` 模式下会立即停止，不在空白页或登录页继续取证。

### 17.6 背景会话请求

```yaml
policy:
  session_patterns:
    - /hub/negotiate
```

- 只有项目显式声明的 POST 才判为 `session`，审计记 `background: true` 与命中的声明原文，报告单列“背景会话请求”，不计入写拦截；未声明的 POST 仍是写请求并被拦截。
- 会话声明只对 POST 生效，PUT/PATCH/DELETE 不会被放宽。
- `session_patterns`、`auth_post_patterns`、`read_post_patterns` 都按 **pathname 精确匹配或路径段前缀匹配**（`/api/session/negotiate` 命中自身与子路径）。空串、`*` 通配、正则写法（如 `/.*/`）、`//`、站点根 `/` 与带查询串的声明会在加载 `project.yaml` 时直接报配置错误，不允许静默放行。
- 报告“本次生效的策略声明”会列出三类声明的实际取值（为空写“无”）。

### 17.7 下载与文档内容比对

```yaml
  - id: export
    action: download
    selector: "#export-button"        # 或 url: /api/report.docx
    name: report.csv
    max_bytes: 20971520
  - action: expect_file
    file_from: export                # 或 path: files/report.csv（项目目录内）
    filename_contains: report
    min_size: 1
    sha256: <64 位十六进制>
    mime_contains: csv
  - action: expect_document
    file_from: export
    format: csv                      # auto / csv / json / text / docx
    contains: [示例报告]
    not_contains: [草稿]
    table_selector: "#report-table"  # CSV 与页面表格逐行比对
    has_header: true                 # CSV 首行是表头时跳过
```

- 下载文件写入本次运行证据目录的 `downloads/`，记录文件名、MIME、`mime_source`（`header` 响应头 / `sniffed` 文件魔数 / `inferred` 扩展名）、大小与 sha256；`expect_file` / `expect_document` 通过 `file_from`（下载步骤 id）或项目内 `path` 引用。
- 直接地址下载按跳校验 `allowed_hosts`，最多 5 跳；越界或超跳判 `blocked:environment`（`host_not_allowed`），不写入证据目录。
- 点击触发的下载先落临时目录，校验 `max_bytes` 通过后才移入证据目录；超限文件不会出现在 `downloads/`。
- 下载动作没有发生（超时内未收到下载事件）判 `blocked:tool / download_failed`，提示「下载动作未发生」；已触发但文件缺失、为 0 字节或哈希不符仍判 `failed`，空文件不写入证据目录。
- zip/docx 解压前按中央目录累计大小与条目数，超过上限（总量 64 MB、条目 1000、单条目 32 MB）直接拒绝；损坏或非 zip 文件判 `blocked:tool`（`document_parse_failed`）。
- CSV 逐行逐列比对，不一致时指出行列；docx 用内置 zip 读取 `word/document.xml` 抽取正文；不支持的格式（如 xlsx）判 `blocked:tool`（`document_format_unsupported`），不伪装通过。
- 报告生成本身仍依赖写能力（下一版本），本轮只实现下载与只读比对。

## 18. P2 写用例与写闭环（contract-v2）

P2 以 `contract-v2` 增量启用写用例与写阶段清理/恢复（归档与版本锚见 `docs/contracts/README.md`；Schema 与示例以仓库根 `schemas/v1/` 与 `examples/` 为唯一源，共 24 个 Schema、23 个契约示例）。

### 18.1 写用例编译

- 写用例在 `aitest/case@1` 中声明 `write: true` / `phase: 2`，使用 `capability_claims` 引用项目 `capabilities/` 的写能力；步骤动作使用预留的 `seed_data` / `cleanup_data`。
- 确定性编译器将写用例一对一编译为 `WritePlan`：主步骤与独立 `cleanup_steps[]` 清理阶段（主步骤失败或取消后仍执行清理）；编译产物落盘 `tasks/<id>/write-plans/<case_id>.yaml` 与 `tasks/<id>/write-plans/manifest.json`（`aitest/write-plans@1`）。
- G4 静态校验与编译器统一边界：句柄模板统一为 `${<handle>.result.<JSON 字段路径>}`，只读动作不得携带写步骤专属字段，证据放置与清理回读约束在生成/校验期拦截（`case_static_invalid`）。

### 18.2 `writePlanFor` 生产注入

- `task start` / `task resume` 与 `eval run` 共用注入的 `writePlanFor` 生产工厂（`src/commands/writeExecutionDeps.ts`），负责写会话生命周期、编译失败预检与清理执行器注入。
- 写审批（`aitest/write-approval@1`）支持 `capability_hashes` 绑定项目能力指纹与执行环境；旧审批（无该字段）按 legacy 兼容跳过环境相等校验，不阻断旧任务 resume。
- 写任务进入执行阶段、首个用例开始前即写 `checkpoint.last_safe_state=EXECUTING`，首用例中断后可恢复。

### 18.3 写阶段取消 / 恢复与写闭环

- `task cancel` 四组合：默认 / `--resumable` × 无 / 有活动执行器。默认取消 `residue==0` 为 `CANCELLED`（退出码 0），`residue>0` 为 `BLOCKED` + `blocked_irreversible`（退出码 3，可 resume 重试清理）；活动执行器持锁时写入 `cancel.request.json` 并返回 `CANCEL_REQUESTED`（退出码 3），由执行器在步骤边界收口；终态任务 `--resumable` 拒绝。
- `task resume` 复核写阶段检查点、重试残留清理并继续执行。
- 清理账本 `cleanup-ledger.json`（`aitest/cleanup-ledger@1`）与写闭环证据 `write-closure.json`（`aitest/write-closure@1`）固化清理、回读与恢复结果；`task.json` 同步 `cleanup` / `cancellation` 与 `artifacts.write_plans_dir` / `artifacts.write_closure`。
- `write_success_rate` 按写闭环健康口径统计：有账本条目要求每条 `residue=false` 且清理完成、`pending=0`；零账本条目（含 `expect_rejection`）按 rev 9 口径判定：已执行且 `completed=true`、含 `expect_rejection`、`ledger_totals.writes === 0`、`post_cleanup_total >= 1` 且全部 `post_cleanup_readback[]` 条目已执行且有有效观测（`result ∈ {passed, failed}`、非 `blocked`、`readback.skipped !== true`、`readback` / `assertions` 非空非占位），回读断言 `passed` / `failed` 不单独决定零账本闭环成功。

### 18.4 评估写夹具与 B1–B5

- `eval run` 支持写夹具：`evaluation-fixture` 的 `execution_mode` / `execution` / `write_approval`，写审批自动确认；评估报告汇总 `write_success_rate`、`evidence_completeness`、`false_pass`、`residue` 等指标与门禁。
- 验证侧在 RealWorld 本地底座上完成 B1（校验缺失仍保存）、B2（越权编辑）、B4（删除后仍展示）、B5（校验提示缺失）的 clean / seeded 取证；分轮采集基线与 P2 收口结论见 `docs/iteration/2026-12-27-p2-closure.md`。

### 18.5 rev 9 证据与判定口径

- 失败步骤证据存在：写用例能力步骤 `data` 证据存在判定为绑定步骤已执行（`status ∈ {passed, failed}`，非 `blocked`；`readback.skipped=true` 视为跳过）且 `readback` / `assertions` 非空非占位，不再要求 `status=passed`；`evidence_gate@1` 计数/公式与「未执行/跳过/空观测判缺失」不放宽。
- `expect_rejection` 失败报告：失败时 `error.message` 与 assertion `actual` 区分状态不符、状态命中但 `body_contains` 未命中与其他不符，并附响应体摘要/预览；triage 上下文 `failed_steps[]` 含 `error` / assertions / `readback`（不新增错误码，仍为步骤级 `EXPECTED_REJECTION_NOT_MET`）。

### 18.6 构建来源与 Brain 配置口径

- `tool_build.artifact_sha256` 为入口产物 `dist/cli.js` 的 SHA-256，由 `scripts/write-build-info.mjs` 在 `npm run build` 时与 `git_commit` 一并写入 `dist/build-info.json`；不是 `dist/` 全量产物清单摘要。解析顺序：环境变量 `AITEST_BUILD_COMMIT` / `AITEST_BUILD_ARTIFACT_SHA256` → `dist/build-info.json` → git HEAD / `dist/cli.js` sha256，取不到如实写 `unknown` / `source=none`。
- Brain 桥接超时与输出上限（推荐复跑配置）：设置 `AITEST_BRAIN_TIMEOUT_MS=900000`、`AITEST_BRAIN_MAX_TOKENS=131072` 或 `65536`，与 `aitest.yaml` 的 `brain.timeout_ms: 900000` 一致；桥接默认输出上限低于思考模型需求（默认 `32768` 量级），未调高可能因输出上限被截断。仓库默认配置未改。
- 契约版本按用途区分：Brain 适配器协议与 HTTP 头使用 `contract-v1`（`BrainBackendInfo.contract_version`、`X-Aitest-Contract`），仓库契约版本常量与新建任务使用 `contract-v2`（`CONTRACT_VERSION`、`task.json.version.contract_version`、`aitest brain check --json`）。
