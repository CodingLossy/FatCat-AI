# Roadmap / 路线图

[中文版见下方](#中文)

This is the public summary. The detailed plan (in Chinese) is [docs/plan/FatCat-AI-开发计划.md](docs/plan/FatCat-AI-开发计划.md),
section 9, and each item gets a design record in [docs/adr/](docs/adr/) before work starts. Dates are not promised.
Versions follow [docs/release/versioning.md](docs/release/versioning.md).

## English

### Released: 1.1.0 (2026-12-10)

The Telegram channel ([ADR 0059](docs/adr/0059-telegram-channel.md)), push notifications to phones and computers,
desktop system notifications and automatic updates, browser actions in the desktop browser panel, stronger plugin
isolation on Linux, the new design system, and the governance documents. See the [CHANGELOG](CHANGELOG.md).

### Released: 1.0.0 (2026-12-08)

Chat with your own models, tools with approvals, mail, voice and images, WeChat and QQ channels, the knowledge map,
scheduled tasks, plugins and a signed plugin market, multiple agents, Skills, a code agent, Chinese and English UI and
docs, the desktop app, an installable PWA, family accounts (admins and members), accessibility work, and full backup,
restore and configuration transfer. See the [CHANGELOG](CHANGELOG.md).

### Next

Each has a design record. Feishu and Outlook OAuth are accepted; Slack, DingTalk and CalDAV are proposed and wait for
the owner's decisions. Planned order: Slack, DingTalk, Feishu, calendars, Outlook OAuth.

- More channels: Slack ([ADR 0060](docs/adr/0060-slack-channel.md)), Feishu ([ADR 0061](docs/adr/0061-feishu-channel.md))
  and DingTalk ([ADR 0062](docs/adr/0062-dingtalk-channel.md)).
- Calendars over CalDAV ([ADR 0063](docs/adr/0063-caldav-calendar.md)).
- Outlook sign-in with OAuth ([ADR 0064](docs/adr/0064-mail-oauth.md)), because Outlook.com no longer accepts passwords
  from mail apps; Gmail keeps app passwords.

### Later (not yet scheduled)

- Desktop: dragging files in, connecting to a remote server.
- Phone: a documented way to reach the server on a home network.
- Publishing `@fatcat-ai/plugin-sdk` to npm.

### Not planned

- Telemetry of any kind.
- Paid code signing for the desktop installers (checksums and a cosign signature instead).
- A wake word for voice (needs an always-on local model; would get its own design record first).
- WeCom (enterprise WeChat) is postponed with no date.

## 中文

这是对外的摘要。详细计划见 [开发计划](docs/plan/FatCat-AI-开发计划.md) 第 9 节,每一项开工前先在 [docs/adr/](docs/adr/) 写设计记录。不承诺日期。版本规则见
[docs/release/versioning.md](docs/release/versioning.md)。

### 已发布:1.1.0(2026-12-10)

Telegram 渠道([ADR 0059](docs/adr/0059-telegram-channel.md))、手机和电脑的推送通知、桌面版系统通知与自动更新、桌面浏览器面板里的浏览器操作、Linux 上更强的插件隔离、新的设计系统,以及治理文档。见
[CHANGELOG](CHANGELOG.md)。

### 已发布:1.0.0(2026-12-08)

自带模型的对话、需审批的工具、邮件、语音与图片、微信和 QQ 渠道、知识地图、定时任务、插件与签名插件市场、多智能体、Skills、编码代理、中英文界面与文档、桌面应用、可安装的 PWA、家庭账户(管理员与成员)、可访问性,以及完整备份、恢复与配置迁移。见
[CHANGELOG](CHANGELOG.md)。

### 接下来

每一项都已有设计记录。飞书和 Outlook OAuth 已采纳;Slack、钉钉、CalDAV 是提议状态,等业主决定。计划顺序:Slack → 钉钉 → 飞书 → 日历 → Outlook OAuth。

- 更多渠道:Slack([ADR 0060](docs/adr/0060-slack-channel.md))、飞书([ADR 0061](docs/adr/0061-feishu-channel.md))、钉钉([ADR 0062](docs/adr/0062-dingtalk-channel.md))。
- CalDAV 日历([ADR 0063](docs/adr/0063-caldav-calendar.md))。
- Outlook 的 OAuth 登录([ADR 0064](docs/adr/0064-mail-oauth.md)),因为 Outlook.com 已经不接受邮件应用用密码登录;Gmail 继续用应用专用密码。

### 以后(还没排期)

- 桌面版:拖入文件、连接远程服务器。
- 手机:在家庭网络里访问服务器的成文做法。
- 把 `@fatcat-ai/plugin-sdk` 发布到 npm。

### 不做

- 任何形式的遥测。
- 桌面安装包的付费代码签名(改用校验和与 cosign 签名)。
- 语音唤醒词(需要常驻的本地模型;要做的话先单独写设计记录)。
- 企业微信推迟,暂无日期。
