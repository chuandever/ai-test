# ${name}

${description}

本目录是一个 **aitest 项目包**：工具内核不变，本项目只通过本目录的数据接入被测系统。
不要为了接入新项目修改 aitest 源码或命令。

## 接入步骤

1. **填项目档案**：编辑 `project.yaml` 的 `environments[0].base_url`、`auth`（只写 `env:` / `file:` 凭据引用）、
   `scope.modules` 与 `write_policy`（默认拒绝写）。
2. **接入源码（可选）**：`aitest source add --path <目录>` 或 `--git <地址>`，再执行 `aitest source index`。
3. **登录与只读探索**：`aitest auth set ...` → `aitest login` → `aitest explore`。
4. **确认知识**：`aitest kb search <关键词>`，对关键页面/规则执行 `aitest kb confirm <条目>`。
5. **导入需求**：把需求原文放到 `requirements/`，执行 `aitest req add requirements/<文件>`。
6. **生成用例**：`aitest case draft --req <需求ID> --out cases/context/<需求ID>.json`，
   由宿主 AI 按上下文包在 `cases/draft/` 写草稿。
7. **确认与执行**：`aitest case validate <草稿>` → `aitest case confirm <草稿> --by <确认人>` →
   `aitest case run cases/confirmed/<用例>.yaml`。
8. **自检项目包**：`aitest project validate`，错误应为 0。

## 目录约定

| 目录 | 内容 | 是否提交 |
| --- | --- | --- |
| `project.yaml` | 项目档案（环境、登录引用、范围、策略） | 是 |
| `requirements/` | 需求原文与导入后的需求条目 | 是 |
| `knowledge/` | 知识索引与条目；`state/`、`audit/`、`evidence/` 不入库 | 条目是，证据否 |
| `sources/` | 源码引用与索引，不存仓库副本 | 是 |
| `capabilities/` | 原子能力（读/写），写能力受 `write_policy` 约束 | 是 |
| `recipes/` | 关键链路的导航配方 | 是 |
| `cases/` | `draft/` 草稿、`confirmed/` 已确认、`confirmations/` 确认记录 | 是 |
| `iterations/` | 运行结果、报告与截图 | 报告可提交，截图按需 |

## 换项目的判定

同一个 aitest 内核、同一组命令，只替换本目录内容即可接入另一个系统。
若必须改 `src/` 才能跑通，说明该项目的知识或能力还没有被正确放进项目包。