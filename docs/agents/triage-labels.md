# 任务分流状态词

| 角色 | 本地字段值 | 含义 |
|---|---|---|
| 待分流 | needs-triage | 尚未决定去向 |
| 待信息 | needs-info | 缺少明确问题或验收条件 |
| 可实施 | ready-for-agent | 范围已接受且可由 Agent 实施 |
| 待人工 | ready-for-human | 等待负责人作决定或执行人工步骤 |
| 不受理 | wontfix | 写明理由，必要时链接 `.out-of-scope/` 记录 |

这些是本地文件状态，不自动创建外部标签。Bug 状态使用 `.agentic-dev/SCHEMA.md` 的闭环；无需将已有 Bug 再抄为 triage 队列。
