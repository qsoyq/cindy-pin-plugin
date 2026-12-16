# auto-pin

[![Build](https://github.com/qsoyq/cindy-pin-plugin/actions/workflows/release.yml/badge.svg)](https://github.com/qsoyq/cindy-pin-plugin/actions/workflows/release.yml) · [English](auto-pin/README.md) · [使用说明](auto-pin/README.zh-CN.md)

首次发送消息时，把新对话或项目任务置顶到 Cindy 侧栏。空白草稿和历史对话保持原样。手动取消置顶后，继续聊天不会让它重新置顶。

## 安装

1. 使用 Cindy 桌面版 0.1.178 或更高版本。在 [Actions](https://github.com/qsoyq/cindy-pin-plugin/actions/workflows/release.yml) 的成功构建中下载并解压构建产物，或从 [Releases](https://github.com/qsoyq/cindy-pin-plugin/releases) 下载已发布的 .cindy 文件。
2. 在 Cindy 中导入 `auto-pin-版本号.cindy`，核对插件 ID `auto-pin` 和权限后启用。图标是用红色图钉固定的白色对话气泡。
3. 新建对话并发送一条消息。默认同时处理普通对话和项目任务，插件设置页可分别开关。无需聊天命令或密钥。

如果安装过改名前的测试包，请先停用旧插件，再导入新包并重新核对插件设置。Cindy 按插件 ID 保存设置，新 ID 不会继承旧设置。已有对话的置顶状态不受影响。

## 工作方式

常驻插件通过会话创建和轮次开始事件处理常规任务。五个后台开关分别控制主任务派发的子任务、自动化创建的任务、Orca Worker、伙伴例行和插件任务。它们默认关闭，独立于常规任务开关。自动化的下级任务归入自动化。仅置顶本机前台会话是全局限制，默认关闭。

Cindy 并不为所有后台任务发送事件。启用后台来源且未限制前台时，插件每 5 秒用 list_sessions 检查本机最近 10 秒创建的任务。插件在执行端调用 pin_sessions，跨电脑子任务需要在执行端启用。事件和定期检查共享去重记录。插件仅保留最近 500 条本机诊断记录，不保存标题、路径、聊天正文或原始响应。

沿用 history、control 和私有文件权限。只有开启子任务或自动化才可能调用 get_chat_history。派发标记和用户发送时间都缺失时，读取首条用户输入的结构化来源，并沿派发链区分自动化。查询可能涉及同账号其他授权电脑的上级任务，最多 8 层。接口返回的正文不参与判断。插件不调用模型，不向第三方服务发送数据。详见[权限与限制](auto-pin/README.zh-CN.md)。

## 开发和打包

源码在 `auto-pin` 目录，后台逻辑与设置页均在 Cindy 沙箱运行。Node.js 仅用于开发、测试和打包。使用 Node.js 20+、支持 `archive --mtime` 的 Git、zip、unzip 和 Chrome。

~~~sh
npm ci --ignore-scripts
npm test
npm run test:browser
npm run package
~~~

浏览器测试使用独立的无头 Chrome 和模拟的同源接口，可设置 `CHROMIUM_PATH` 指定浏览器。打包只读取 HEAD 中已提交的插件文件，输出到 `dist/`。本地修改需提交后再打包。也可用 Cindy Forge 直接校验并打包 `auto-pin` 目录。

[图标原稿](design/icon.png)保存在插件目录外。打包使用 [512×512 PNG](auto-pin/assets/icon.png)，文件大小不超过 180 KiB。

PR 和 main 分支推送都会运行测试与打包。首次推送只生成构建产物。后续 main 推送中清单版本相对推送前严格升高时，CI 校验 SHA-256 并发布带安装包的 GitHub Release。安装包使用插件 ID 命名，支持从插件设置检查 GitHub 更新。

重新运行发布任务时，已有安装包的名称、上传状态和 SHA-256 均匹配才会跳过发布。遇到草稿、缺包、校验值不符或 GitHub 查询失败时，流程会停止。请先检查原始工作流和对应版本，保留已发布的安装包。

## 许可

本项目采用 [MIT 许可证](LICENSE)，版权归 qsoyq 所有。安装包内附相同的许可声明。
