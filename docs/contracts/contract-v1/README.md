# aitest contract-v1 · 归档索引

| 项 | 值 |
|---|---|
| 契约版本 | `contract-v1`（评审修订 1，已冻结；拆解员台账 D-012，2026-12-25） |
| 归档路径 | `docs/contracts/contract-v1/` |
| 归档来源 | 契约正文工作区文档定稿（`api-contract.md` 文档修订 rev 7；`design.md` 文档修订 rev 5；`db-change.md`、`external-dependencies.md` 同源文档） |
| 交付包锚 | `aitest-v1-design-kit-r3.zip`，SHA-256 `2f2212b134f9ab32ed35f605e67987e1c3f549664e0c29f522e9975369925ae5` |
| 源码基线 | `aitest v0.6.0`；tag `v0.6.0` → `6a22b5d21c509f99e71717f0bbd09676c90e71df`；`main` 基线 `9044c27d40a74531d8ec096698eb13e3c2490db9` |
| Schema / 示例单一源 | 仓库根 `schemas/v1/`（20 个 JSON Schema）与 `examples/`；本目录不复制第二份，SHA-256 记录于 `MANIFEST.json` |
| 归档 commit | 由工作区契约索引文档（doc `0ca5d85e-4fd8-4eaa-bb8b-2dd6455576d9`）回填 |

## 文件清单

| 文件 | 说明 |
|---|---|
| `api-contract.md` | `contract-v1` 唯一语义权威源（评审修订 1，文档修订 rev 7）：端点 / DTO / 错误码 / 鉴权、证据门禁、审批 DTO、兼容与变更记录 |
| `design.md` | 技术设计：分层与模块边界、各层设计、编排状态机、v0.6.0 映射、安全治理、验证/评估映射、P1 拆分与外部依赖摘要 |
| `db-change.md` | 数据与工作区变更说明：无数据库；新增文件 Schema、迁移、可重入回填、回滚、兼容窗口与容量评估 |
| `external-dependencies.md` | 外部依赖探测记录与缺口清单（代码仓库、Brain 调用、验证环境） |
| `MANIFEST.json` | 归档文档、仓库根 `schemas/v1/` 与 `examples/` 的 SHA-256 清单 |
| `README.md` | 本索引 |

归档时修正 `design.md` 两处文字勘误：`claim` 生成用例 → `generated` 生成用例；`19 个 Schema` → `20 个 Schema`。`external-dependencies.md` 的运行时本地凭据路径与宿主本地目录示例已脱敏为通用描述。上述调整均不改变 `contract-v1` 语义与冻结状态。

## 校验

- 按 `MANIFEST.json` 的 `files[]` 逐项核对 SHA-256。
- 契约一致性门禁：`npm run test:contract`（含契约文本、Schema 与示例、通用性自检）。
- 通用性自检：`npm run check:generic`。
