# 项目结构说明

## 1. 源码结构

```text
aitest/
├── src/
│   ├── cli.ts                     # 进程入口（仅转发参数与退出码）
│   ├── commands/                  # CLI 命令注册与输出
│   │   ├── index.ts               # 构建 commander 程序、统一错误处理/退出码
│   │   ├── context.ts             # 运行上下文（cwd/home/env/输出/退出码）
│   │   ├── projectCmds.ts         # init / project list|use|status|validate|template|export
│   │   ├── sourceCmds.ts          # source add|list|sync|index
│   │   ├── authCmds.ts            # auth set / login
│   │   ├── exploreCmd.ts          # explore
│   │   ├── kbCmds.ts              # kb list|search|get|confirm|export|add
│   │   ├── askCmds.ts             # ask / answer
│   │   ├── reqCmds.ts             # req add|list|show
│   │   ├── caseCmds.ts            # case draft|validate|confirm|list|run
│   │   ├── reportCmds.ts          # report list|show|export
│   │   ├── capabilityCmds.ts      # capability list|validate|show
│   │   ├── writeCmds.ts           # write policy show|set
│   │   └── applyCmds.ts           # apply validate|run|status
│   ├── core/
│   │   ├── project.ts             # project.yaml 解析/校验/解析当前项目
│   │   ├── scaffold.ts            # aitest init 目录与模板
│   │   ├── registry.ts            # ~/.aitest/registry.json（仅元数据）
│   │   ├── questions.ts           # 项目档案中的待确认问题
│   │   ├── policy.ts              # 只读分类：HTTP 方法、声明只读 POST、链接与文案
│   │   ├── browser.ts             # Playwright 会话、网络拦截、点击守卫、登录、storageState
│   │   ├── explore.ts             # 只读探索编排：菜单、浅逛、模块深挖、缺口
│   │   ├── exploreDriver.ts       # 探索所需的页面快照适配器
│   │   ├── capability.ts          # 能力文件解析/校验/加载与可执行性判定
│   │   ├── checkSpec.ts           # 回读/后置条件解析
│   │   ├── specParse.ts           # 能力与请求结构的通用解析
│   │   ├── writeAuth.ts           # 写授权闸门（ops/env/scope/window/审批/上限）
│   │   ├── writePlan.ts           # 写计划解析与校验
│   │   ├── applyRunner.ts         # 写计划执行：句柄、回读、生效模型、清理/回滚
│   │   ├── writeDriver.ts         # 授权写请求驱动（单次许可、页面上下文 fetch）
│   │   ├── template.ts            # 计划模板变量渲染
│   │   ├── lock.ts                # 项目写锁（防止并发写计划）
│   │   ├── kb.ts                  # 文件 + index.json 知识库（检索/确认/过期/导出）
│   │   ├── sources.ts             # 源码接入（Git/本地/压缩包）、同步、过期标记
│   │   ├── audit.ts               # JSONL 审计（全局 + 每次运行）
│   │   ├── caseRunner.ts          # 用例解析/校验/步骤执行/断言/回读
│   │   ├── caseWorkflow.ts        # 需求/知识引用校验、人工确认、执行门禁、追溯链
│   │   ├── caseDraft.ts           # 需求驱动的用例生成上下文包
│   │   ├── requirements.ts        # 需求条目导入/版本/查询
│   │   ├── projectTemplate.ts     # 项目包模板解析与初始化
│   │   ├── projectValidate.ts     # 项目包自检（档案/目录/需求/能力/用例/确认）
│   │   ├── caseDriver.ts          # Playwright 用例驱动（只读动作/批量文本/响应捕获）
│   │   ├── networkCapture.ts      # 响应捕获、BFF 隧道解包、控制台与证据落盘
│   │   ├── assertions.ts          # 纯断言函数与 JSONPath
│   │   ├── report.ts              # result.json / report.md 生成与查询
│   │   ├── evidence.ts            # 证据脱敏扫描、MANIFEST 与统一打包
│   │   ├── navigationRecipe.ts    # 项目级导航配方（recipes/navigation.yaml）
│   │   ├── stateRule.ts           # 项目级判态规则
│   │   ├── runMeta.ts             # 运行元数据：环境、资源 hash
│   │   ├── version.ts             # 工具版本常量
│   │   ├── status.ts              # project status 汇总
│   │   ├── secrets.ts             # env:/file: 凭据引用解析（拒绝明文）
│   │   ├── exportFiles.ts         # 导出/打包文件过滤（本地凭据、git 可见文件）
│   │   ├── redact.ts              # URL 敏感参数脱敏
│   │   ├── zip.ts                 # 纯 JS zip 读写（无原生模块，支持 Windows）
│   │   ├── fsx.ts                 # 文件、哈希、路径、遍历
│   │   ├── brain.ts               # 大脑最小契约、agent 档案解析与 HTTP 适配器
│   │   ├── brainSchema.ts         # 大脑输出用最小 JSON Schema 校验器
│   │   ├── config.ts              # 全局数据目录
│   │   └── errors.ts              # 错误码与退出码
│   ├── indexer/
│   │   ├── indexer.ts             # 源码索引编排、技术栈识别、索引文件
│   │   └── jsAnalyzer.ts          # JS/TS 正则分析；其他语言通用索引
│   └── types.ts                   # 共享类型
├── tests/
│   ├── helpers.ts                 # 临时项目、Fake 驱动
│   ├── unit/                      # 单元测试
│   └── integration/               # 示例站点真实浏览器端到端（只读 + 写计划）
├── templates/
│   └── web-readonly/              # 内置项目包模板（template.yaml + project.template.yaml + 项目文件）
├── examples/
│   ├── README.md
│   ├── brain/                     # 大脑档案、冒烟 schema 与假数据
│   │   ├── agent-profile.json     # 导出的 agent 模型与提示词配置
│   │   ├── schemas/               # understand / design 最小输出 schema
│   │   └── fixtures/              # 对应上下文假数据
│   └── demo-app/                  # 零依赖本地示例站点
│       ├── capabilities/          # 示例能力（造数/更新/配置/异步任务/两阶段/人工）
│       ├── plans/                 # 示例写计划
│       ├── requirements/          # 示例需求原文
│       └── cases/                 # 只读与失败示例用例；drafts/ 为需求驱动用例样例
├── docs/
│   ├── design/                    # v1 设计基线
│   ├── brain/                     # 大脑指令与集成说明（集成说明含调用方式与冒烟）
│   ├── validation/                # 开源验证方案
│   └── iteration/                 # 迭代记录
├── scripts/
│   ├── package.mjs                # 生成源码包与 Windows 便携包
│   ├── check-generic.mjs          # 内核通用性 grep 自检
│   ├── export-brain-profile.mjs   # 从 Multica 导出大脑 agent 配置
│   ├── brain-smoke.mjs            # 大脑 understand/design 冒烟与证据落盘
│   ├── install.sh|.bat|.ps1       # 安装脚本
│   └── start.sh|.bat|.ps1         # 启动脚本
├── README.md / QUICKSTART.md / PROJECT_LAYOUT.md / CHANGELOG.md
├── package.json / package-lock.json
├── tsconfig.json / tsconfig.build.json / vitest.config.ts / eslint.config.js
├── .gitignore
├── aitest.sh / aitest.bat         # 源码目录快捷入口
```

**依赖原则**：运行时只依赖 `commander`、`yaml`、`playwright`；知识库使用 JSON 文件 + 索引，不使用 SQLite/原生模块，保证 Windows 解压即装。

## 2. 项目工作区（一个项目 = 一个目录）

```text
<project>/
├── project.yaml                    # 项目档案（唯一的状态与配置入口）
├── runs/                           # 顶层运行目录（含 README；实际证据在 iterations/<月>/runs/）
├── requirements/                   # 需求原文；req add 生成 <需求ID>.yaml（来源/哈希/版本历史）
├── cases/
│   ├── draft/                      # 宿主 AI 生成的草稿，禁止直接执行
│   ├── confirmed/                  # 人工确认后的可执行用例
│   ├── confirmations/              # 确认记录（确认人/时间/内容哈希/需求与知识关联）
│   └── context/                    # case draft --out 生成的需求上下文包
├── docs/                           # 接口文档、设计说明
├── knowledge/
│   ├── index.json                  # 检索索引（id/类型/标题/状态/标签/更新时间）
│   ├── pages/   actions/   entities/   states/   rules/   permissions/   gaps/
│   ├── evidence/                   # 需要长期保留的证据文件（截图通常在 runs 下）
│   ├── state/<host>.json           # 登录态（storageState），gitignore
│   └── audit/events.jsonl          # 全局审计，gitignore
├── sources/
│   ├── <name>.yaml                 # 源码引用与版本
│   └── index/
│       ├── <name>.json             # 静态索引（路由/接口/字段/校验/权限/符号）
│       └── <name>.manifest.json    # 本地源码文件哈希清单（增量同步用）
├── iterations/
│   └── <YYYY-MM>/runs/<run-id>/
│       ├── result.json             # 结构化运行结果
│       ├── report.md               # 人可读报告
│       ├── audit.jsonl             # 本次运行审计
│       ├── network.jsonl           # 捕获的请求/响应（脱敏，按需生成）
│       ├── console.jsonl           # 控制台错误与未捕获异常（无错误时为空文件）
│       └── screenshots/
├── recipes/                        # 关键链路配方（导航）
└── capabilities/                   # 能力库：读/写原子能力（写能力受 write_policy 约束）
```

源码缓存（Git clone / zip 解压）放在 `~/.aitest/cache/<project>/<source>/`，**不放进项目目录**。

## 3. 关键文件格式

### 3.1 project.yaml（节选）

```yaml
schema: aitest/project@1
identity:
  id: project-0123456789ab        # project-<shortHash(name+created_at)>，旧项目缺失时自动补写
  name: demo
  description: 示例项目
  created_at: 2026-12-07T00:00:00.000Z
status: ready_readonly
environments:
  - id: local
    base_url: http://127.0.0.1:4173
    allowed_hosts: [127.0.0.1]
    tls: default
auth:
  enabled: true
  login_path: /login
  selectors: { username: '#username', password: '#password', submit: '#submit' }
  success_url_contains: /app
  username_ref: env:DEMO_USER      # 只存引用
  password_ref: env:DEMO_PASSWORD  # 只存引用
  storage_state_dir: knowledge/state
policy:
  read_post_patterns: [/api/items/query]   # 声明为查询语义的 POST
  auth_post_patterns: [/bff/sso/rest/signIn]  # 登录接口（可用 auth set --auth-post-pattern 写入）
  blocked_action_texts: [save, delete, 保存, 删除, ...]
  exclude_link_texts: [logout, 退出登录, ...]
explore:
  menu_selectors:
    - 'nav a[href]'
    - 'nav button'
    - 'nav [role="menuitem"]'
    - 'nav [role="tab"]'
  # 项目级补充：不在通用规则内的子菜单父项（悬停后展开二级菜单）。
  # 通用规则已覆盖 [aria-haspopup]、*-submenu-title、li[class*=menu-submenu]
  # 与 role=none 的嵌套列表；自定义结构的父项在此声明即可参与悬停探测。
  hover_parent_selector: ''
  # 通用按钮父项的悬停探测上限；模块同名/前缀与结构父项不受此限。
  hover_probe_limit: 8
  state_rule:
    url_regex: "/edit/"
    value: edit
    selector: ".mode-label"
    map:
      初始状态: edit
      只读状态: view
  allow_content_buttons: false   # 默认只把导航容器/菜单角色内的按钮当候选
  readiness:            # 导航/点击前的就绪判定
    mode: auto          # auto | selector | network | url
    selector: "nav button"   # mode=selector 时必填
    timeout_ms: 10000
    settle_ms: 300
  max_pages: 20
  depth: 1          # 指定 --module 时至少为 2
  budget_ms: 600000
  screenshots: true
browser:
  channel: auto     # auto | msedge | chrome | chromium
scope: { modules: [], out_of_scope: [] }
sources: [src]
write_policy:
  status: denied              # denied | pending_authorization | approved
  allowed_ops: []
  allowed_environments: []
  allowed_scopes: []
  window: { from: null, to: null }   # 可选
  approval_ref: null
  rollback: auto              # auto | manual | none
  forbidden_ops: []
  max_writes_per_run: 10
  allow_irreversible: false
questions:
  open: []
  answered: []
```

### 3.2 知识条目（`knowledge/<类型>/<id>.json`）

```json
{
  "id": "page-1a2b3c4d",
  "type": "page",
  "project": "demo",
  "title": "示例列表",
  "summary": "/app/items：示例列表",
  "details": {
    "url": "http://127.0.0.1:4173/app/items",
    "route": "/app/items",
    "buttons": [{ "text": "Delete", "disabled": false, "tag": "button" }],
    "write_buttons": ["Delete"],
    "tables": [{ "headers": ["编号", "名称"], "rowCount": 3 }],
    "requests": [{ "method": "POST", "url": "http://127.0.0.1:4173/api/items/query" }]
  },
  "status": "inferred",
  "confidence": "medium",
  "sources": [{ "kind": "runtime", "locator": "http://.../app/items", "captured_at": "..." }],
  "evidence": [{ "kind": "screenshot", "path": "iterations/.../screenshots/002-....png", "captured_at": "..." }],
  "relations": [],
  "tags": ["示例列表"],
  "version_ref": "local",
  "created_at": "...",
  "updated_at": "..."
}
```

源码来源写作 `仓库名@提交号:相对路径:行号`，例如 `app@9f3c2a1:src/routes.ts:12`。

### 3.3 用例 YAML

```yaml
id: demo-items-readonly
title: 登录后查看列表与详情
read_only: true
steps:
  - id: open-login
    action: goto
    path: /login

  - id: login
    action: login
    readback: { url_contains: /app }

  - action: click_link
    text: 示例列表

  - action: expect_visible
    selector: '#items-table'

  - action: expect_text
    selector: h1
    contains: 示例列表

  - action: expect_count
    selector: '#items-table tbody tr'
    min: 3

  - action: expect_url
    contains: /app/items

  - action: http_get
    path: /api/items
    expect:
      status: 200
      json_path: $.items
      min_length: 3
      contains: 示例记录

  - action: screenshot
    name: items
```

支持的动作：

| action | 必填 | 说明 |
| --- | --- | --- |
| `goto` | `url` 或 `path` | 打开页面（相对地址按环境 base_url 解析） |
| `login` | — | 使用项目档案中的登录配置 |
| `click_link` | `text` | 只点击 `<a>` 链接；文案命中写操作词会被拒绝 |
| `click` | `selector`（可选 `text`） | 点击任意元素（页签/div/按钮），文案命中写操作词拒绝；对任意元素生效 |
| `select` / `choose` | `selector` + `text` 或 `value`（可选 `option_selector`） | 下拉选择；原生 `<select>` 或自定义下拉（默认通用 `[role=option]` 等，可在用例中指定 `option_selector`） |
| `fill` | `selector`、`value` | 填输入框，不提交 |
| `expect_visible` | `selector` | 元素可见 |
| `expect_text` | `selector` + `contains`/`equals`/`regex` | 读取元素文本后断言 |
| `expect_count` | `selector` + `equals`/`min`/`max` | 匹配元素数量 |
| `expect_url` | `contains` 或 `equals` | 当前地址 |
| `http_get` | `url` 或 `path` | 经页面上下文发起 GET（受只读守卫约束） |
| `screenshot` | `name`（可选） | 保存整页截图 |

页签/下拉示例（选择器只在用例文件中，不需要写进内核）：

```yaml
- action: click
  selector: '[role="tab"]'
  text: 手动生成报告
- action: select            # choose 等价
  selector: '.area-select'
  text: 选项二
  option_selector: '[role="option"]'
```

通用 `readback`（每个步骤可选，动作后重新取值）：

```yaml
readback:
  url_contains: /app
  visible: '#table'
  text_contains: { selector: '#title', contains: 列表 }
  count: { selector: 'tbody tr', min: 1 }
```

`http_get.expect` 支持：`status`、`json_path`、`exists`、`equals`、`contains`、`min_length`。

需求驱动用例在上面的结构上增加关联字段（步骤未声明时继承用例级）：

```yaml
schema: aitest/case@1
id: REQ-1-list-normal
title: 正常场景：列表可见
read_only: true
requirement_ids: [REQ-1]          # 必须存在于 requirements/<id>.yaml
knowledge_refs: [page-list]       # 必须存在于知识库
steps:
  - id: visible
    action: expect_visible
    selector: '#list'
    requirement_ids: [REQ-1]
    knowledge_refs: [page-list]
```

- 需求驱动用例至少有一个断言或回读；
- 未确认、确认后内容变化、确认记录与用例不匹配时，`case run` 拒绝执行；
- 执行结果写入 `traceability`，报告输出「需求 → 用例 → 步骤 → 证据」。

### 3.4 运行结果元数据

`result.json` 与 `report.md` 包含：

```json
{
  "run_id": "case-...",
  "status": "passed",
  "state": { "value": "view", "source": "project_rule", "evidence": "url_regex /run/" },
  "environment": { "id": "local", "base_url": "http://127.0.0.1:4173" },
  "verification": {
    "mode": "strict",
    "expected_coverage": { "total": 3, "covered": 3, "uncovered": [] },
    "evidence_gaps": [],
    "warnings": [],
    "forced_status": false
  },
  "capture": { "mode": "declared", "captured": 1, "interfaces": ["items-query"] },
  "network_file": "iterations/.../network.jsonl",
  "console_file": "iterations/.../console.jsonl",
  "version": {
    "tool": "0.4.0",
    "sources": [{ "name": "app", "commit": "abc123" }],
    "environment": "http://127.0.0.1:4173"
  },
  "resource_hash": {
    "algorithm": "sha256",
    "scope": "snapshot+requests",
    "value": "0123456789abcdef..."
  }
}
```

- `state.value` 为 `edit / view / unknown`，由项目级 `explore.state_rule` 判定；未命中为 `unknown`；
- `environment` 取项目档案的第一个环境；缺失时为 `null`，报告写“未知”；
- `version.tool` 来自工具版本常量，`sources` 来自已接入源码的提交号；
- `resource_hash` 对规范化快照（url/title/headings/tables + 去重 method/url/status）取 sha256；无可用值时为 `null`；
- 旧版本报告缺少字段时按“未知”渲染，仍可读取。

### 3.5 导航配方（`recipes/navigation.yaml`）

仅在项目包中声明，核心不内置任何项目选择器：

```yaml
version: 1
steps:
  - action: click       # goto | click | hover
    text: 项目卡        # 与 selector 二选一
  - action: hover
    text: 更多
  - action: click
    text: 运行
    expect_url_contains: "/run"
```

配方在登录后、探索前执行；最终地址作为本次探索的起始页。命中 `blocked_action_texts` 的步骤会被拒绝并停止探索。

### 3.6 审计事件（`knowledge/audit/events.jsonl`）

```json
{"ts":"2026-12-07T...","run_id":"case-...","kind":"case","action":"http","effect":"read","decision":"allow","method":"GET","url":"http://.../api/items","reason":"GET 属于读取方法"}
{"ts":"...","run_id":"...","kind":"explore","action":"http","effect":"write","decision":"deny","method":"DELETE","url":"http://.../api/items/1","reason":"DELETE 可能修改数据，未声明为只读"}
```

### 3.7 能力文件（`capabilities/<id>.yaml`）

```yaml
id: items.create
title: 创建示例记录
effect: write                 # read | write | destructive
kind: data                    # data | config（config 写必须有 before）
operation: data.seed          # 与 write_policy.allowed_ops 对应
scope: data                   # 与 write_policy.allowed_scopes 对应
inputs:
  name: { type: string, required: true }
  status: { type: string, default: active }
preconditions: [已登录]
request:
  method: POST
  path: /api/items
  body: { name: "${input.name}", status: "${input.status}" }
before:                       # 可选；配置写必填，用于 before/after 对比
  path: /api/items/${input.id}
  json_path: name
readback:                     # 写能力必填，必须是独立的读取请求
  path: /api/items/${result.id}
  json_path: name
  equals: "${input.name}"
postconditions:               # 可选，写后附加检查
  - path: /api/items/${result.id}
    json_path: id
    exists: true
reversible: cleanup           # cleanup | restore | none
cleanup:                      # reversible=cleanup 时必填
  method: DELETE
  path: /api/items/${result.id}
  readback: { path: /api/items/${result.id}, exists: false }
restore:                      # reversible=restore 时必填
  method: PUT
  path: /api/items/${input.id}
  body: { name: "${before.value}" }
apply:
  mode: direct                # direct | two_phase | async_job | manual | unknown
  confirm: { method: POST, path: /api/items/${result.id}/commit }   # two_phase
  status:                     # async_job（two_phase 可选）
    path: /api/jobs/${result.id}
    json_path: state
    terminal: [done, failed]
    success: [done]
    interval_ms: 500
    timeout_ms: 30000
irreversible: false
evidence: { response: true, screenshot: false }
```

模板变量：`${input.*}`（步骤输入）、`${result.*}`（本次写响应）、`${before.value}`（写前回读值）、`${handle.*}`（已登记句柄，如 `${item.id}`）、`${run.id}`、`${run.short}`、`${env.id}`、`${env.base_url}`。

### 3.8 写计划（`plans/<id>.yaml`）

```yaml
id: demo.items-write
title: 造数 → 回读 → 更新 → 回读 → 恢复 → 删除
read_only: false              # 必填，且必须为 false
environment: local            # 可选，必须与当前环境一致
scope: data                   # 可选，必须在 allowed_scopes 内
approval_ref: null            # 可选；填写时必须与项目 approval_ref 完全一致
steps:
  - id: seed
    action: seed              # seed|save|invoke|query|cleanup|goto|login
    capability: items.create
    handle: item
    idempotency_key: "${run.id}:seed"
    input: { name: "造数-${run.short}" }
  - id: read
    action: query
    capability: items.get
    input: { id: "${item.id}" }
    expect: { json_path: name, equals: "造数-${run.short}" }
  - id: cleanup
    action: cleanup
    handle: item
```

### 3.9 需求条目（`requirements/<id>.yaml`）

```yaml
schema: aitest/requirement@1
id: REQ-101
title: 报告内容优化
version: 2
source:
  kind: file
  locator: requirements/report.md
  sha256: <内容哈希>
  captured_at: 2026-12-07T00:00:00.000Z
tags: [report]
content: |
  # 报告内容优化
  ...
history:
  - version: 1
    sha256: <旧哈希>
    source_locator: requirements/report.md
    imported_at: 2026-12-07T00:00:00.000Z
created_at: 2026-12-07T00:00:00.000Z
updated_at: 2026-12-07T00:00:00.000Z
```

同一 ID 重复导入且内容未变时幂等；内容变化时 `version` 递增，旧版本进入 `history`。

### 3.10 用例确认记录（`cases/confirmations/<case-id>.json`）与上下文包

确认记录绑定用例内容哈希，确认后修改用例即失效：

```json
{
  "schema": "aitest/case-confirmation@1",
  "case_id": "REQ-1-list-normal",
  "case_file": "cases/confirmed/REQ-1-list-normal.yaml",
  "case_sha256": "<确认时文件哈希>",
  "requirement_ids": ["REQ-1"],
  "knowledge_refs": ["page-list"],
  "confirmed_by": "<name>",
  "confirmed_at": "2026-12-07T00:00:00.000Z",
  "source_file": "cases/draft/REQ-1-list-normal.yaml"
}
```

`aitest case draft --out <file>` 输出的上下文包 schema 为 `aitest/case-draft-context@1`，包含：
需求正文、相关知识条目（含状态/置信度/来源）、能力清单、配方、用例 schema 与示例、约束与生成指令。
该包只给宿主 AI 阅读，不包含任何可执行代码，也不调用大模型。

### 3.11 项目包模板（`templates/<name>/` 或自定义目录）

```text
<template>/
├── template.yaml               # schema: aitest/project-template@1；name/description/variables
├── project.template.yaml       # 项目档案骨架，支持 ${name}/${base_url}/${description}/${project_id}/${created_at}
└── ...                         # 可选：requirements/ knowledge/ cases/ capabilities/ recipes/ docs/ README.md
```

`aitest init <name> --template <内置名或目录>` 渲染档案并复制模板文件；目标已存在 `project.yaml` 时只补缺失文件，
不覆盖档案。`aitest project validate` 对整个项目包做结构与内容自检。

## 4. 设计边界

| 规则 | 落地方式 |
| --- | --- |
| 内核零项目知识 | 核心代码不出现项目名/业务词；`npm run check:generic` 门禁；示例只在 `examples/` |
| 源码只存引用 | `sources/*.yaml` 记录地址与提交号；缓存放在 `~/.aitest/cache` |
| 导出不含凭据 | 源码包与 `project export` 排除 `.env*`、`*.local`、`.npmrc`、`.pypirc`、`.netrc`、`.git-credentials` 等；优先按 git 可见文件过滤 |
| 可复现打包 | zip 时间戳固定（默认 2020-01-01，可由 `SOURCE_DATE_EPOCH` 覆盖），同内容 sha256 一致 |
| 默认只读 | 网络路由 + 页面点击守卫；写能力默认拒绝，只有 `write_policy` 授权 + 能力声明回读/清理 + `apply run` 三条件同时满足才单次放行 |
| 导航白名单 | 顶层导航逐跳校验重定向 Location 与最终 URL；白名单外终止运行，SSO 域名需显式配置 |
| 写后可追溯 | 每次写记录授权引用、作用域、方法/URL/状态码、回读值；清理失败返回 `blocked: cleanup` 并列出残留 |
| 敏感信息脱敏 | 审计、知识请求 URL、报告对 token/session/password/key/ticket 等参数脱敏；POSIX 登录态 0600 |
| 知识可追溯 | 每条知识带 `sources`、`evidence`、`status`、`confidence`；源码位置含提交号与行号 |
| 推断不当事实 | 探索结果默认 `inferred`；`kb confirm` 后才 `confirmed`；源码变更标 `stale` |
| 渐进式接入 | `ask/answer` + `project.yaml.questions`；答过不重复问 |
| 需求可追溯 | 需求条目带来源/哈希/版本；用例/步骤关联需求与知识；报告输出「需求→用例→步骤→证据」 |
| 人工确认门禁 | 需求驱动用例必须 `case confirm`；确认绑定内容哈希，草稿不可执行，改后自动失效 |
| 通用接入 | 项目数据只在项目目录；`init --template` + `project validate` + 接入文档；内核零改动换项目 |
| 无原生模块 | JSON 文件 + `index.json`；zip 读写为纯 JS 实现 |
| 跨平台 | 路径统一用 `node:path`；脚本提供 `.sh` / `.bat` / `.ps1`；便携包含 Windows Node |

## 5. 扩展点（后续阶段）

1. **能力层（已完成）**：`capabilities/*.yaml` 声明 `effect`、`inputs`、`before/readback/postconditions`、`cleanup/restore`、`apply`；写能力经 `write_policy` 授权后由 `applyRunner` 执行。后续可增加能力间依赖与批量导入。
2. **配方层**：把关键链路固化为 `recipes/*.yaml`，引用能力 ID 与断言；执行器可复用 `applyRunner`/`caseRunner` 的步骤、断言与回读框架。
3. **MCP 适配**：在 CLI 之上加薄适配层，工具名与返回结构沿用现有 `--json` 输出；内核不重复实现。
4. **并发控制**：写计划已有项目级文件锁；只读命令仍建议串行，后续可扩展到知识索引与审计。
5. **更多语言索引器**：在 `src/indexer/` 按 `detectStack` 结果注册分析器，输出统一 `IndexRecord`。
6. **知识写回**：把用例/写计划成功失败回写知识置信度与证据，沿用 `KnowledgeStore.upsert`。
7. **需求→用例（已完成）**：`req add` → `case draft` 输出上下文 → 宿主 AI 写草稿 → `case validate` → `case confirm` → `case run`；工具不内置大模型。
8. **项目 B 接入（待用户指定）**：用 `init --template` 建立项目包，只填档案/知识/能力/配方，内核零改动。