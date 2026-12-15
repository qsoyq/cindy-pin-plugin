# auto-pin

[![Build](https://github.com/qsoyq/cindy-pin-plugin/actions/workflows/release.yml/badge.svg)](https://github.com/qsoyq/cindy-pin-plugin/actions/workflows/release.yml) · [English](auto-pin/README.md) · [使用说明](auto-pin/README.zh-CN.md)

首次发送消息时，把新对话或项目任务置顶到 Cindy 侧栏。空白草稿和历史对话保持原样。手动取消置顶后，继续聊天不会让它重新置顶。

## 安装

1. 使用 Cindy 桌面版 0.1.178 或更高版本。在 [Actions](https://github.com/qsoyq/cindy-pin-plugin/actions/workflows/release.yml) 的成功构建中下载并解压构建产物，或从 [Releases](https://github.com/qsoyq/cindy-pin-plugin/releases) 下载已发布的 .cindy 文件。
2. 在 Cindy 中导入 `auto-pin-版本号.cindy`，核对插件 ID `auto-pin` 和权限后启用。图标是用红色图钉固定的白色对话气泡。
3. 新建对话并发送一条消息。默认同时处理普通对话和项目任务，插件设置页可分别开关。无需聊天命令或密钥。

如果安装过改名前的测试包，请先停用旧插件，再导入新包并重新核对插件设置。Cindy 按插件 ID 保存设置，新 ID 不会继承旧设置。已有对话的置顶状态不受影响。

## 工作方式

常驻插件在本机内存中关联会话创建事件和轮次开始事件。收到匹配的事件后，通过 `list_sessions` 检查最近活跃的 25 个本机会话，仅对符合条件且 ID 匹配的任务调用一次 `pin_sessions`。已置顶、隐藏、归档、共享、插件来源、Orca 协作任务和子任务均跳过。带有伙伴例行、渠道或协作标记的任务也会跳过。

**仅置顶本机前台会话**默认关闭。开启后，插件根据已有的 `did-session-switched` 事件判断首轮开始时最近切到前台的会话，并允许切换通知晚到 500 毫秒。没有匹配信号时直接跳过，不查询会话列表，之后再打开也不会补置顶。远程发起的正常对话可能被跳过。Cindy 的会话列表和轮次事件无法可靠确认发送者身份，前台会话中的代发消息仍可能触发置顶。

宿主按组授予 `history` 和 `control` 权限，范围大于这里使用的两个工具。两类任务都关闭时，插件不会发起会话查询。只开启一类时，仍需查询元数据来判断任务类型。前台判断只使用内存中的事件信息，不增加请求。插件保存三个开关的偏好，并使用文件权限在私有目录 events.jsonl 保留最近 500 条事件和处理记录（含会话 ID、事件名称和时间），不请求聊天正文、不调用模型、不连接外部服务。停用或卸载不会取消已有置顶。

创建事件正常到达时，插件按原有规则处理。若先收到首轮开始事件，插件最多等待 500 毫秒再检查新会话。即使远程新建时缺少创建事件，也能根据本机元数据判断。仅考虑插件启动后创建、距首轮开始不超过 10 秒的会话。用户发送时间与创建时间、首轮开始时间的偏差均须在 10 秒内，可见消息须为 1 或 2 条。所有筛选设置仍然生效。宿主报告事件丢失时，待处理的请求会取消。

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
