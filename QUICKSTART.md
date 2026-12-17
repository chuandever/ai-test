# QUICKSTART：不懂开发也能用（Windows 免安装版）

这份说明只讲三件事：**怎么启动、怎么让 AI 帮你用、怎么看结果**。命令由 Copilot / Codex 代跑，你不需要背。

---

## 一、准备（约 2 分钟）

1. 把 `aitest-portable-win-x64-v0.2.11.zip` 解压到任意目录，例如 `D:\aitest`。
   - 不需要安装 Node.js。
   - 不需要管理员权限。
   - 目录里应该能看到 `aitest.bat`、`runtime`、`app`。
2. 确认电脑上有 **Microsoft Edge** 或 **Google Chrome**（Windows 10/11 通常自带 Edge）。
3. 打开 Copilot / Codex（或任意能在本机执行命令的 AI 助手），把 `D:\aitest` 告诉它。
4. 如果系统登录会跳到其它域名（例如 SSO），把该域名一并告诉 AI，让它写入项目的 `allowed_hosts`；工具默认不会自动放行登录跳转域名。

---

## 二、先跑一个自带演示（约 5 分钟，不需要内网）

### 第 1 步：启动示例网页

双击 `demo.bat`。会弹出一个黑色窗口，显示：

```text
正在启动本地示例站点：http://127.0.0.1:4173
演示账号：demo / demo123
```

**这个窗口不要关**，它就是待测系统。

### 第 2 步：对 AI 说

> 在 `D:\aitest` 里有一个测试工具 `aitest.bat`。请帮我创建一个叫 demo 的项目，被测地址是 http://127.0.0.1:4173，然后登录、只读探索所有页面，告诉我系统有哪些功能。登录账号用环境变量 DEMO_USER / DEMO_PASSWORD，值分别是 demo / demo123；登录页是 /login，登录成功会跳到 /app。**不要保存、删除或提交任何东西。**

### 第 3 步：AI 会做什么、你会看到什么

AI 会在终端里依次执行类似命令（你只需要确认它没有做写操作）：

```text
aitest.bat init demo --base-url http://127.0.0.1:4173 --read-post /api/items/query
→ 已创建项目：demo
→ 状态：ready_readonly

aitest.bat auth set --username-ref env:DEMO_USER --password-ref env:DEMO_PASSWORD --login-path /login --success-url-contains /app
→ 登录配置已更新（只保存凭据引用，不保存明文）

aitest.bat login
→ 登录成功，当前地址：http://127.0.0.1:4173/app

aitest.bat explore --module 示例
→ 探索完成：passed
→ 页面：7，新增知识：6，更新知识：1，缺口：4
→ 读取请求：46，拦截写请求：0
```

AI 最后会用中文总结：系统有哪些菜单、每个页面大致能做什么、哪些按钮属于写操作（工具没有点，列为「待确认缺口」）、报告在哪里。菜单既可以是链接，也可以是按钮/`role=menuitem`；工具会点击后确认页面确实发生变化，写操作按钮不会被点击。

### 第 4 步：看报告

AI 会告诉你报告路径，例如：

```text
D:\aitest\demo\iterations\2026-12\runs\explore-.../report.md
```

用记事本打开即可。报告里有：每个页面的地址、状态、截图、接口调用、待确认缺口，以及「读取请求 / 拦截写请求」的审计统计。

---

## 三、写能力演示（可选，默认关闭）

写能力默认关闭。下面只在**本地示例站点**演示，不会碰任何内网系统；每一笔写入都会在结束后自动清理/恢复。

1. 先把示例能力复制到项目目录（在 `demo` 项目目录下执行）：

```bat
copy ..\app\examples\demo-app\capabilities\*.yaml capabilities\
```

2. 显式授权（这一步等于“我同意在本地演示环境写入这几类操作”）：

```bat
aitest.bat write policy set --status approved ^
  --allow-op data.seed --allow-op data.update --allow-op data.generate --allow-op config.save ^
  --allow-env local --allow-scope data --allow-scope config ^
  --approval-ref "本地演示授权"
```

3. 执行写计划并查看结果：

```bat
aitest.bat apply run ..\app\examples\demo-app\plans\items-write.yaml
aitest.bat apply status
```

你会看到 7 个步骤全部通过：造数 → 回读 → 更新 → 回读 → 恢复原名 → 删除 → 确认不存在；结束时「清理：完成」。

4. 演示完建议收回授权：

```bat
aitest.bat write policy set --status denied
```

也可以故意不授权直接运行：结果会是 `blocked: no_write_auth`，退出码 3，服务端数据不变。写能力要求目标系统提供可回读的接口；只有“页面提示保存成功”而没有可读回对象的写入，会被判为不可执行。

---

## 四、再让 AI 验证一条具体的只读需求

对 AI 说：

> 基于刚才了解到的信息，帮我验证：登录后能看到「示例列表」，列表至少 3 条记录，点进第一条详情能看到状态是 active。写成用例执行；失败要告诉我卡在哪一步、期望什么、实际什么。只做只读操作。

AI 会写一个用例文件并执行，例如：

```text
aitest.bat case validate demo\cases\items.yaml
→ 用例校验通过：...

aitest.bat case run demo\cases\items.yaml
→ 用例：demo-items — ...
→ 结果：passed（步骤 9/9 通过）
→ 报告：D:\aitest\demo\iterations\...\report.md
```

> v0.4.0 起默认严格判定：用例里声明的每个预期都要有断言/回读证据，否则只会得到 `blocked`，不会报“通过”。历史用例先执行 `aitest.bat case migrate <用例文件>` 生成预期项草稿，人工补齐并在 `case confirm` 时显式 `--accept-migration`；需求驱动用例没有 `expected_items` 会被判 `blocked`。过渡期可用 `--lenient`，但结果会标注为迁移模式。接口响应与完整证据包见 `aitest.bat evidence pack`。

如果失败，会明确写（含选择器、最后观测、耗时与轮询次数）：

```text
- [failed] list-has-rows expect_count：断言失败：期望 不少于 3，最后观测 0，选择器 #items li，耗时 5003ms，轮询 51 次
```

列表、图表等异步渲染的内容不需要额外的等待动作：断言默认每 100ms 重试、最多等 5 秒。确实更慢时可在用例步骤里写 `timeout_ms: 8000`（总等待毫秒）和 `poll_interval: 200`（重试间隔）。

---

## 四·补充、把需求交给 AI，生成用例并由你确认

这是正式用法：**需求由你提供，用例由 AI 依据工具上下文生成，执行前必须由你确认。**

对 AI 说：

> 这份需求文件是 `requirements\列表需求.md`。请导入需求，生成测试场景和用例草稿，覆盖正常、边界和异常；每条例句都要关联需求，执行前先给我确认。不要做写操作。

AI 会执行：

```text
aitest.bat req add requirements\列表需求.md --id REQ-1
→ 已导入需求：REQ-1（v1）

aitest.bat case draft --req REQ-1 --out cases\context\REQ-1.json
→ 生成上下文：REQ-1 — 列表需求（v1）
→ 相关知识：6 / 6 条；可用能力：8 个；配方文件：1 个
```

然后 AI 会把草稿写到 `cases\draft\`。你确认内容后：

```text
aitest.bat case validate cases\draft\REQ-1-list.yaml
aitest.bat case confirm cases\draft\REQ-1-list.yaml --by 你的名字
aitest.bat case run cases\confirmed\REQ-1-list.yaml
→ 追溯：需求 REQ-1 → 用例 REQ-1-list → 5 个步骤 → 1 份证据
```

规则：

- 草稿不能直接执行（退出码 3）；
- 确认记录带确认人和时间，并绑定用例内容哈希；确认后改一个字，旧确认自动失效；
- 报告里的「追溯」表能逐步骤看到关联需求、知识条目和截图证据；
- 需求内容变化时重新导入（版本号递增），再重新生成与确认用例。

---

## 五、用在你自己的系统上

对 AI 的第一句话可以照这个模板说：

> 用 `D:\aitest\aitest.bat` 帮我接入我们的测试系统：
> - 地址：https://xxx
> - 登录页：/login，账号放在环境变量 QA_USER / QA_PASSWORD 里
> - 源码在 `D:\code\our-app`（可选）
> - 先只读探索，不要做任何保存/删除/发布操作。
> - 探索完把页面清单、接口、以及你不确定的地方列出来。

如果希望换项目时只填数据、不改工具，可以先用模板建立项目包：

```text
aitest.bat init project-b --template web-readonly --base-url https://xxx
aitest.bat project validate
```

`project validate` 会逐项检查档案、目录、需求、知识、能力、用例与确认记录；第二个项目的真实接入（T-58/T-59）需要你指定具体系统后执行。

然后按 AI 的提问补充信息即可。工具会：

- 自动检查还缺什么（地址、账号引用、源码位置等），只问当前缺的；
- 把你答过的内容写进项目档案，下次不再重复问；
- 每条知识都带来源和可信度，拿不准的标为「待确认」。

### 常见追问示例

| 你想做什么 | 可以直接说 |
| --- | --- |
| 看知识 | 「把关于 XX 页面的知识列出来，带上来源和可信度。」 |
| 确认知识 | 「这条知识是对的，帮我确认它。」（AI 执行 `kb confirm`） |
| 看源码依据 | 「这个接口在源码哪里定义的？给我文件和行号。」（AI 执行 `source index` 后检索） |
| 看历史运行 | 「列出最近的运行报告，并解释上一次为什么失败。」 |
| 跨项目找知识 | 「在所有已登记项目里搜索『XX』知识，坏项目跳过并告诉我。」（AI 执行 `kb search XX --all`） |
| 只测某个模块 | 「只深入探索『报表』模块，其他菜单浅浅看一眼即可。」 |

---

## 六、必须知道的安全规则

1. **默认只读**：保存、提交、删除、发布、启停等按钮不会被点击；对应的网络请求会被拦截。
2. **写操作必须显式授权**：只有 `write_policy` 明确批准、能力声明了回读与清理/恢复、并走 `apply run` 的能力才会执行；普通只读用例永远不写。未授权/越界会返回 `blocked: no_write_auth` / `blocked: write_scope`，不会静默放行。
3. **清理失败不算通过**：任何失败或异常都会清理/恢复；清理失败会返回 `blocked: cleanup` 并列出残留，需要人工处理。可清理/可恢复的写步骤必须声明 `handle`，否则预检直接 blocked。
4. **回读必须读到值**：配置写必须用 HTTP 重新读取同一对象与同一 `json_path`（或 `readback.same_as: before`），页面文字不能作为配置写成功依据；数据写必须至少有一个值断言。
5. **不可逆操作默认不可执行**：需要 `allow_irreversible: true` 且在 `allowed_ops` 中逐项列名（`*` 不覆盖）。
4. **凭据不落地**：工具只保存「环境变量名」或「文件路径」这样的引用，不保存明文口令；报告和日志里不会出现口令。

---

## 七、遇到问题

| 现象 | 怎么办 |
| --- | --- |
| 双击 `aitest.bat` 窗口一闪而过 | 打开「命令提示符」，`cd /d D:\aitest`，执行 `aitest.bat --help`，把输出发给 AI |
| 提示无法启动浏览器 | 安装 Microsoft Edge 或 Google Chrome 后重试 |
| 登录一直失败 | 把 `auth set` 里的登录页路径、输入框选择器、成功跳转地址发给 AI 核对；SSO 若在别的域名，把该域名加入 `allowed_hosts`；必要时用 `--auth-post` 声明登录 POST 接口 |
| SSO 登录后仍提示 POST 被拦截 | 用 `aitest auth set --auth-post /bff/sso/rest/signIn,/sso/acs` 声明登录接口；未声明不会自动放行 |
| 每次探索都重新登录 | 工具默认复用已保存登录态；只有无有效态或落到登录页才登录。需要强制重登时对 AI 说“加 --relogin” |
| 重复执行 `login` 报登录框超时 | 已有登录态时 `aitest login` 会直接复用并以 `reused / skipped` 退出；确实需要重登再加 `--relogin`，不要反复清登录态 |
| 探索说「未识别到菜单链接」 | 有些系统菜单需要登录后才出现；先 `login`，或让 AI 调整 `project.yaml` 里的 `explore.menu_selector` |
| 菜单要等一会儿才渲染出来，探索却显示「未就绪/无变化」 | 在 `project.yaml` 的 `explore.readiness` 用 `mode: selector` + `selector` 指定菜单容器，或调大 `settle_ms`；导航配方步骤也可加 `wait_selector` |
| hover 才出现的子菜单没被探索到 | 把 `explore.depth` 设为 2 及以上；工具会先悬停父项探测子菜单，再按父项关系入队。配置了 `explore.state_rule` 时，跨状态切换会丢弃旧候选并重新悬停父项 |
| 报告里全是 `inferred` | 正常：自动探索得到的知识默认是「推断」，人工确认后才变 `confirmed` |
| 中文显示乱码 | 使用 Windows 10/11 自带终端；脚本已设置 UTF-8 代码页 |

---

## 八、这个版本不做什么

- 不默认执行写操作；写能力只在项目显式授权、能力声明回读与清理/恢复时，通过 `apply run` 执行；
- 不做「需求自动生成用例」（下一阶段）；
- 不连接任何真实内网环境做演示；
- 不做多人协作、审批和平台界面。

**Windows 实机验收说明**：当前交付包在 Linux 环境完成构建、自动化测试与打包，包内已包含 Windows x64 Node 运行时与生产依赖；请按本文在目标 Windows 机器上执行一次「演示」链路确认可用性。如启动异常，请保留命令行完整输出。