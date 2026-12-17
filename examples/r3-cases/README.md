# R3 只读用例重建（v0.6.0）

本目录是 R3 返工轮（AE-1534 / baseline-v24 / T-R3-v3）的用例重建与夹具产物，供代码评审与后续 R3 重跑核对。

## 一、重建依据

- **判据**：`T-R3-v3`（R3 重跑唯一判据来源）与 `T-R3-v2 §1.2` 原因码表。
- **原始用例文件不可得**：R3 证据包只有 69 个 run 的 `result.json`（含 `steps[].target`、`readback`）与 `verification.expected_items`，没有 `cases/confirmed/*.yaml`。
- **重建方法**：按 `result.json` 的步骤顺序、`target` 中的 action/selector/text、`expected_items[].step_ids` 还原用例骨架，保留原 `case.id` 与原文件路径 `cases/confirmed/tc-XX-*.yaml`；断言按本任务书重写，不再沿用可达性探针。
- **已知限制**：
  - 选择器来自运行期 `target` 字符串，个别元素（如分页控件 `.ant4-pagination-next`、汇总总数 `.ant4-pagination-total-text`）在原 run 中没有读数，属于按同类页面结构推导，需在真实页面复跑时确认。
  - `tc-01` 的 S1 证据来自首载序列与 S0/S3 多重集；原 run 未采集首载 `sortField` 或 `aria-sort`，本重建未凭空断言该属性。
  - 17 条之外，`tc-02`（表头）与 `tc-13`（权限弹窗）按任务书保持不变，不在本目录。

## 二、用例与分支

| 类型 | 用例 | 重点断言 / 声明 |
| --- | --- | --- |
| A 列序/图标 | tc-01、tc-03、tc-04 | `assert_series_order`（三态、跨页、空值、未知档、多重集比对）；`assert_row_pattern`（按档位读图标格数）；`data_gate: missing_tier` |
| B 能力声明 | tc-05、tc-16 | `requires: [cross_source_compare]` / `[temporal_compare]`；缺能力整条收口 |
| C 阶段外写 | tc-09、tc-12、tc-14、tc-15、tc-18、tc-19 | `write: true` + 首个写步骤 id；只读轮不执行任何步骤 |
| D 筛选动作 | tc-06、tc-07、tc-08 | 先验列区分力；`select` 勾选；chips 回读；`assert_rows_in_set` 逐行核对 |
| E 前置态 | tc-10 | 先建立筛选态并记录基线行集合；重置后 chips 清零且行集合与基线一致 |
| F 代理断言 | tc-17 | 0/100 两端改为点击后取值不变；清空后逐键键入；失焦钳制回读 |
| G 子项补强 | tc-11 | 置灰按钮强制点击后无弹窗、无新增请求；勾选后补行高亮断言 |

## 三、夹具运行结果

`expected/<case-id>/<场景>.result.json` 由本地桩页面（`stub.html` + `server.mjs`）真实浏览器执行生成；`MANIFEST.json` 汇总场景、状态与首个原因码。

| 场景 | 期望判决 |
| --- | --- |
| 正常数据 | tc-01/03/04/06/07/08/10/11/17 通过 |
| 数据缺口 | tc-04 `data_missing_tier`；tc-06/07/08 `data_not_distinct` |
| 能力缺失 | tc-05 `capability_missing:cross_source_compare`；tc-16 `capability_missing:temporal_compare` |
| 阶段外写 | tc-09/12/14/15/18/19 `out_of_phase_write` |
| 写守卫 | tc-10 在默认写词表下 `write_guard`；放开「重置」后通过 |

重新生成：

```bash
npm run build
node scripts/r3-fixtures.mjs        # 需要本机已安装 Playwright Chromium
node examples/r3-cases/server.mjs  # 单独查看桩页面（默认 127.0.0.1:4199）
```

## 四、数据清单与账号引用

`data/accounts.yaml` 演示账号来源声明：角色存在时继续解析角色内的 `env:` / `file:` 引用；角色不存在时产出 `blocked:data / data_missing_account`。清单未加载属于配置错误，不猜成数据缺失。文件内只放引用，不放明文口令。