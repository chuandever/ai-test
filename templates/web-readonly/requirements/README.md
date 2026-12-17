# 需求

把需求原文（Markdown 或 Word 导出的文本）放在这里，然后导入：

```bash
aitest req add requirements/<文件>.md --id <需求ID> --tag <标签>
aitest req list
aitest req show <需求ID>
```

- 需求条目保存在 `requirements/<需求ID>.yaml`，包含来源、内容哈希与版本历史；
- 同一 ID 重复导入且内容变化时版本号递增，旧版本进入 `history`；
- 不要把口令、Token 或真实用户数据写进需求文件。