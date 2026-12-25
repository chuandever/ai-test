# R3 只读用例重建与夹具（v0.6.1）

本目录保存老化分析页面的只读用例、本地桩页面与夹具运行结果，供代码评审与后续只读回归使用。

## 一、重建依据与限制

- **原始用例文件不可得**：历史证据包只有 69 个 run 的 `result.json`（含 `steps[].target`、`readback`）与 `verification.expected_items`，没有 `cases/confirmed/*.yaml`。
- **重建方法**：按 `result.json` 的步骤顺序、`target` 中的 action/selector/text、`expected_items[].step_ids` 还原用例骨架，保留原 `case.id` 与原文件路径 `cases/confirmed/tc-XX-*.yaml`；断言按判据重写，不再沿用可达性探针。
- **已知限制**：
  - 分页控件（`.ant4-pagination-next` / `.ant4-pagination-prev` / `.ant4-pagination-total-text`）与 `aria-sort` 在历史 run 中没有读数，属于按同类页面结构推导，需要在真实页面复跑时确认。
  - 17 条之外，`tc-02`（表头）与 `tc-13`（权限弹窗）不在本目录。

## 二、用例与能力声明

| 类型 | 用例 | 断言 / 声明重点 |
| --- | --- | --- |
| 列序与图标 | tc-01、tc-03、tc-04 | `requires: [cell_series_read]` / `[icon_segment_read]`；整列跨页读取、空值策略、未知档单列不折算、`aria-sort` 与排序参数证据；图标行模式逐行核对三档格数并覆盖全部页面 |
| 能力声明 | tc-05、tc-16 | `requires: [cross_source_compare]` / `[temporal_compare]`；缺能力整条收口 |
| 阶段外写 | tc-09、tc-12、tc-14、tc-15、tc-18、tc-19 | `write: true` 与首个写步骤 id；只读轮不执行任何步骤 |
| 筛选动作 | tc-06、tc-07、tc-08 | 数据区分力门禁（跨页）；勾选 1 个与 2 个值、chips 回读、逐行核对所有维度、勾选值均出现、结果属于单条件子集且相对全量变化 |
| 前置态 | tc-10 | 先建立筛选态并记录基线行集合；重置后 chips 清零且行集合与基线一致 |
| 代理断言 | tc-17 | 默认值、上箭头递增与下箭头递减、清空后逐键键入、0/100 两端点击后取值不变、失焦钳制 |
| 子项补强 | tc-11 | 全量捕获下验证置灰按钮强制点击后无弹窗、无新增请求；勾选后补行高亮断言 |

## 三、夹具运行结果

`expected/<case-id>/<场景>.result.json` 由本地桩页面（`stub.html` + `server.mjs`）真实浏览器执行生成；`MANIFEST.json` 汇总场景、状态与首个原因码。`scripts/r3-fixtures.mjs` 在写入前会校验场景语义（状态、原因码、主因分类、未知档条数、排序证据、图标已知/未知行数、失败断言类型），校验不通过即终止。

| 场景 | 期望判决 |
| --- | --- |
| 正常数据 | tc-01/03/04/06/07/08/10（放开重置词表）/11/17 通过 |
| 未知档形态 | tc-03 的 `0` 与空串均按未知档单列（2 条），不折算数值 |
| 数据缺口 | tc-04 `data_missing_tier`；tc-06/07/08 `data_not_distinct` |
| 能力缺失 | tc-05 `capability_missing:cross_source_compare`；tc-16 `capability_missing:temporal_compare` |
| 阶段外写 | tc-09/12/14/15/18/19 `out_of_phase_write` |
| 筛选失败分支 | tc-06 多选只生效一个、tc-07 只应用第一个条件、tc-08 级联只展开未勾选均判 failed |
| 写守卫 | tc-10 在默认写词表下 `write_guard`；放开「重置」后通过 |

重新生成：

```bash
npm run build
node scripts/r3-fixtures.mjs        # 需要本机已安装 Playwright Chromium
node examples/r3-cases/server.mjs  # 单独查看桩页面（默认 127.0.0.1:4199）
```

## 四、数据清单与账号引用

`data/accounts.yaml` 演示账号来源声明：角色存在时继续解析角色内的 `env:` / `file:` 引用；角色不存在时产出 `blocked:data / data_missing_account`。清单未加载属于配置错误，不猜成数据缺失。文件内只放引用，不放明文口令。
