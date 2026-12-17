# 用例

- `draft/`：宿主 AI 生成的草稿，**不能直接执行**；
- `confirmed/`：通过人工确认、可执行的用例；
- `confirmations/`：确认记录（确认人、时间、内容哈希、需求与知识关联）；
- `context/`：`aitest case draft --out` 输出的需求上下文包。

标准流程：

```bash
aitest case draft --req <需求ID> --out cases/context/<需求ID>.json
# 宿主 AI 依据上下文包写 cases/draft/<场景>.yaml
aitest case validate cases/draft/<场景>.yaml
aitest case confirm cases/draft/<场景>.yaml --by <确认人>
aitest case run cases/confirmed/<场景>.yaml
```

用例必须关联 `requirement_ids`，至少一个断言或回读；确认后内容一旦修改，旧确认自动失效。