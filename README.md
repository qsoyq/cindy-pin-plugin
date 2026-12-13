# 自动置顶 · Auto Pin

[![Build](https://github.com/qsoyq/cindy-pin-plugin/actions/workflows/release.yml/badge.svg)](https://github.com/qsoyq/cindy-pin-plugin/actions/workflows/release.yml) · [English](auto-pin/README.md) · [使用说明](auto-pin/README.zh-CN.md)

首次发送消息时，把新对话或项目任务置顶到 Cindy 侧栏。空白草稿和历史对话保持原样。手动取消置顶后，继续聊天不会让它重新置顶。

## 安装

1. 使用 Cindy 桌面版 0.1.178 或更高版本。在 [Actions](https://github.com/qsoyq/cindy-pin-plugin/actions/workflows/release.yml) 的成功构建中下载并解压构建产物，或从 [Releases](https://github.com/qsoyq/cindy-pin-plugin/releases) 下载已发布的 .cindy 文件。
2. 在 Cindy 中导入 `auto-pin-版本号.cindy`，核对权限并启用插件。插件 ID 为 `auto-pin`，沿用 Cindy 默认图标。
3. 新建对话并发送一条消息。默认同时处理普通对话和项目任务，插件设置页可分别开关。无需聊天命令或密钥。

如果安装过改名前的测试包，请先停用旧插件，再导入新包并重新核对两个开关。Cindy 按插件 ID 保存设置，新 ID 不会继承旧设置。已有对话的置顶状态不受影响。

## 工作方式

常驻插件在本机内存中关联会话创建事件和轮次开始事件。收到匹配的事件后，通过 `list_sessions` 检查近期活跃任务的来源、状态、用户发送时间和归属，仅对符合条件的单个 ID 调用一次 `pin_sessions`。已置顶、隐藏、归档、共享、插件来源、Orca 协作任务和子任务均跳过。不会批量扫描历史并补置顶。

宿主按组授予 `history` 和 `control` 权限，范围大于这里使用的两个工具。两个开关都关闭时，插件不会发起会话查询。只开启一类时，仍需查询元数据来判断任务类型。插件不请求聊天正文、不调用模型、不连接外部服务。只有两项偏好保存在 Cindy 的插件设置中。停用或卸载不会取消已有置顶。

Cindy 尚未公开可靠的创建者标记。普通客户端来源的代发消息可能看起来像用户输入。只处理最近活跃的 25 个本机会话中与事件 ID 精确匹配的任务。

若先收到首轮开始事件，创建事件须在 10 秒内到达。超时后跳过该会话，后续聊天也不会补置顶。先收到创建事件时，等待首次发送消息没有这个时间限制。宿主报告丢失事件时，插件会清空待匹配记录，并取消尚未发出的置顶请求。插件重启或元数据未及时写入时可能漏掉任务，写入结果不明时不重试。

## 开发和打包

源码在 `auto-pin` 目录，后台逻辑与设置页均在 Cindy 沙箱运行。Node.js 仅用于开发、测试和打包。使用 Node.js 20+、支持 `archive --mtime` 的 Git、zip、unzip 和 Chrome。

~~~sh
npm ci --ignore-scripts
npm test
npm run test:browser
npm run package
~~~

浏览器测试使用独立的无头 Chrome 和模拟的同源接口，可设置 `CHROMIUM_PATH` 指定浏览器。打包只读取 HEAD 中已提交的插件文件，输出到 `dist/`。本地修改需提交后再打包。也可用 Cindy Forge 直接校验并打包 `auto-pin` 目录。

PR 和 main 分支推送都会运行测试与打包。首次推送只生成构建产物。后续 main 推送中清单版本相对推送前严格升高时，CI 校验 SHA-256 并发布带安装包的 GitHub Release。安装包使用插件 ID 命名，支持从插件设置检查 GitHub 更新。

重新运行发布任务时，已有安装包的名称、上传状态和 SHA-256 均匹配才会跳过发布。遇到草稿、缺包、校验值不符或 GitHub 查询失败时，流程会停止。请先检查原始工作流和对应版本，保留已发布的安装包。

## 许可

本项目采用 [MIT 许可证](LICENSE)，版权归 qsoyq 所有。安装包内附相同的许可声明。
