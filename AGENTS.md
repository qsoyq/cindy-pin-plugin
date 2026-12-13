# 开发与发布

- 独立分支开发，通过 PR 合入 main。提交带 DCO 签署，保留用户已有改动。
- 插件目录为 `auto-pin`，稳定 ID 为 `qsoyq-pin`。保持设置与介绍的简体中文和英文版本一致。
- 修改事件筛选或权限时同步更新测试和隐私说明。测试使用模拟宿主，禁止操作真实会话的置顶状态。
- 合入前运行 npm test、npm run test:browser 和 npm run package，确认 Test and package 通过。打包读取 HEAD，不要提交构建产物。
- 准备发版时才更新 `ghost.json` 的 `version` 和 `releaseNotes`。main 上的版本升级由 CI 发布。失败后检查原始工作流，不覆盖现有安装包。
