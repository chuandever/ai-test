# 示例项目

本目录只放示例，不属于工具内核。工具内核不包含任何具体项目或业务名词。

- `demo-app/`：零依赖本地站点，提供登录、菜单、列表、详情、只读守卫与可写演示接口。
- `demo-app/cases/`：可直接执行的只读用例。
- `demo-app/requirements/`、`demo-app/cases/drafts/`：需求驱动用例样例（5 个场景：正常/边界/异常），需先 `req add`、`case confirm` 后执行。
- `demo-app/capabilities/`、`demo-app/plans/`：能力声明与写计划示例（造数/更新/配置/异步/两阶段）。
- `state-rule.example.yaml`：项目级判态规则示例（URL 正则/选择器映射）。
- `navigation-recipe.example.yaml`：项目级导航配方示例（按钮/hover 子菜单、`wait_selector` 就绪锚点）。

快速体验：

```bash
# 终端 1
node examples/demo-app/server.mjs

# 终端 2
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

# 写能力演示（默认关闭，需要显式授权）
cp ../examples/demo-app/capabilities/*.yaml capabilities/
node ../dist/cli.js write policy set --status approved \
  --allow-op data.seed --allow-op data.update --allow-op data.generate --allow-op config.save \
  --allow-env local --allow-scope data --allow-scope config --approval-ref local-demo
node ../dist/cli.js apply run ../examples/demo-app/plans/items-write.yaml
node ../dist/cli.js apply status
```