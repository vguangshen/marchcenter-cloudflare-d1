# 无卡片单点登录

超级管理员在“系统工具 → 测试模式 → 外部链接”中选择接入模式，输入平台地址。留空账号可查看当前用户的教师和学生身份。输入账号只筛选已有身份。平台可能按原有接入流程同步或创建账号和班级。

部署人员在确认平台授权及接入环境后，将允许的模式和平台基础地址写入 Worker 变量 `SSO_TEST_PLATFORMS`。默认值为 `[]`。该配置不保存密码、票据或第三方账号。示例使用保留域名。

```json
[
  {"method":"java","url":"https://training.example.org/java"},
  {"method":"net","url":"https://training.example.org/net"}
]
```

模式可选 `java`、`net`、`marketing`、`commerce`、`managementAccounting`、`crossBorderCommerce`、`enterpriseManagement`。基础地址遵循已有平台地址规则，不含末尾斜杠、查询参数或片段。使用 HTTPS。各模式沿用现有系统配置和平台凭据。

选择与名单匹配的地址后，点击对应身份的单点登录按钮。服务端重新核对模式、地址、用户权限和账号映射。未授权的目标不会收到单点登录请求。若地址仅匹配已有卡片，使用卡片流程。没有匹配的授权时，可重新检查平台授权。此操作只刷新 MCGo 的授权名单，不访问目标平台。
