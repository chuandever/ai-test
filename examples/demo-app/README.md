# 示例站点 demo-app

一个零依赖的本地小站点，用于离线演示和集成测试：登录 → 菜单 → 列表 → 详情，并包含几个“写操作入口”（Delete / Publish / Save）用来验证只读守卫。

## 启动

```bash
node examples/demo-app/server.mjs
# 输出：示例站点已启动：http://127.0.0.1:4173
```

可选参数：`--port <端口>`、`--host <地址>`、`--username <账号>`、`--password <口令>`。
默认地址 `http://127.0.0.1:4173`，默认账号 `demo / demo123`。

## 页面

| 路径 | 说明 |
| --- | --- |
| `/login` | 登录页（表单 POST 到 `/login`） |
| `/app` | 首页，菜单入口 |
| `/app/items` | 列表页，页面加载后通过 `POST /api/items/query` 只读查询 |
| `/app/items/1` | 详情页 |
| `/app/reports` | 报表页，含 `Publish` 写按钮 |
| `/app/settings` | 设置页，含 `Save` 写按钮 |

## 只读与写操作

- 读接口：`GET /api/items`、`POST /api/items/query`（查询语义，需在项目策略里声明为只读 POST）、`GET /api/items/:id`、`GET /api/reports`。
- 写接口：`POST /api/items`（支持 `Idempotency-Key`）、`PUT/PATCH/DELETE /api/items/:id`、`POST /api/reports/publish`、`POST /settings`。
- 能力演示接口：`GET/POST /api/settings`（配置读写）、`POST /api/jobs` + `GET/DELETE /api/jobs/:id`（异步任务）、`POST /api/config/drafts` + `POST /api/config/drafts/:id/commit`（两阶段写）。

工具默认只读；`POST /api/items/query` 属于查询接口，需要在创建项目时用 `--read-post /api/items/query` 声明，或手工写入 `project.yaml` 的 `policy.read_post_patterns`。

## 写能力演示

`capabilities/` 是可执行能力声明，`plans/` 是写计划：

| 能力 | 说明 |
| --- | --- |
| `items.create` | 造数，`cleanup` 删除并回读确认不存在 |
| `items.get` | 只读查询，用于写后回读与确认删除 |
| `items.update` | 更新名称，`before` 读原值、`restore` 恢复 |
| `settings.save` | 配置写，记录 before/after 并恢复原值 |
| `config.draft-commit` | 两阶段：草稿 → commit → 回读 |
| `reports.generate` | 异步任务，轮询状态到终态 |
| `ops.manual` / `ops.unknown` | 演示 manual/unknown 生效方式被拒绝 |

| 计划 | 覆盖 |
| --- | --- |
| `plans/items-write.yaml` | 造数 → 回读 → 更新 → 回读 → 恢复 → 删除 → 确认不存在 |
| `plans/settings-write.yaml` | 配置保存 → 重新读取 → 恢复 |
| `plans/async-job.yaml` | 异步任务轮询成功 → 清理 |
| `plans/two-phase.yaml` | 两阶段提交 → 回读 → 恢复 |

把能力复制到项目目录后授权执行：

```bash
cp examples/demo-app/capabilities/*.yaml demo/capabilities/
node dist/cli.js write policy set --status approved \
  --allow-op data.seed --allow-op data.update --allow-op data.generate --allow-op config.save \
  --allow-env local --allow-scope data --allow-scope config --approval-ref local-demo
node dist/cli.js apply run examples/demo-app/plans/items-write.yaml
```

## 示例用例

- `cases/items-readonly.yaml`：登录 → 列表 → 详情 → 接口回读，应当通过。
- `cases/failing-example.yaml`：断言不存在的元素，用来查看失败报告的结构。

## 需求驱动用例样例

`requirements/items-list.md` 是一份普通需求；`cases/drafts/` 下是 5 个场景草稿（正常/边界/异常），
演示「需求 → 上下文 → 草稿 → 人工确认 → 执行 → 追溯」：

```bash
# 在已创建的项目目录内执行
node ../dist/cli.js req add ../examples/demo-app/requirements/items-list.md --id REQ-ITEMS
node ../dist/cli.js case draft --req REQ-ITEMS --out cases/context/REQ-ITEMS.json
cp ../examples/demo-app/cases/drafts/*.yaml cases/draft/
node ../dist/cli.js case validate cases/draft/REQ-ITEMS-list-normal.yaml
node ../dist/cli.js case confirm cases/draft/REQ-ITEMS-list-normal.yaml --by demo
node ../dist/cli.js case run cases/confirmed/REQ-ITEMS-list-normal.yaml
node ../dist/cli.js report show
```

这些草稿是示例产物，真实项目应由宿主 AI 依据 `case draft` 上下文生成，不应直接照抄选择器。

集成测试覆盖写计划的完整链路、未授权/越界拒绝、清理失败残留与 manual 生效方式拒绝。