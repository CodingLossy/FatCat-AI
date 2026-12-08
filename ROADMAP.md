# Roadmap / 路线图

[中文版见下方](#中文)

This is the public summary. The detailed plan (in Chinese) is [docs/plan/FatCat-AI-开发计划.md](docs/plan/FatCat-AI-开发计划.md),
section 9, and each item gets a design record in [docs/adr/](docs/adr/) before work starts. Dates are not promised.
Versions follow [docs/release/versioning.md](docs/release/versioning.md).

## English

### Released: 1.0.0 (2026-12-08)

Chat with your own models, tools with approvals, mail, voice and images, WeChat and QQ channels, the knowledge map,
scheduled tasks, plugins and a signed plugin market, multiple agents, Skills, a code agent, Chinese and English UI and
docs, the desktop app, an installable PWA, family accounts (admins and members), accessibility work, and full backup,
restore and configuration transfer. See the [CHANGELOG](CHANGELOG.md).

### Now

- Governance: this roadmap, the [code of conduct](CODE_OF_CONDUCT.md) and the
  [versioning and compatibility policy](docs/release/versioning.md).

### Next

- More channels, Telegram first, then Slack, Feishu and DingTalk.
- Gmail and Outlook sign-in with OAuth; calendars over CalDAV.

### Later (not yet scheduled)

- Desktop: automatic updates, notifications, dragging files in, connecting to a remote server.
- Phone: Web Push notifications and a documented way to reach the server on a home network.
- Browser tools that click and fill in forms (after the desktop browser panel is checked on real machines).
- Publishing `@fatcat-ai/plugin-sdk` to npm.

### Not planned

- Telemetry of any kind.
- Paid code signing for the desktop installers (checksums and a cosign signature instead).
- A wake word for voice (needs an always-on local model; would get its own design record first).
- WeCom (enterprise WeChat) is postponed with no date.

## 中文

这是对外的摘要。详细计划见 [开发计划](docs/plan/FatCat-AI-开发计划.md) 第 9 节,每一项开工前先在 [docs/adr/](docs/adr/) 写设计记录。不承诺日期。版本规则见
[docs/release/versioning.md](docs/release/versioning.md)。

### 已发布:1.0.0(2026-12-08)

自带模型的对话、需审批的工具、邮件、语音与图片、微信和 QQ 渠道、知识地图、定时任务、插件与签名插件市场、多智能体、Skills、编码代理、中英文界面与文档、桌面应用、可安装的 PWA、家庭账户(管理员与成员)、可访问性,以及完整备份、恢复与配置迁移。见
[CHANGELOG](CHANGELOG.md)。

### 正在做

- 治理:本路线图、[行为准则](CODE_OF_CONDUCT.md)、[版本与兼容性策略](docs/release/versioning.md)。

### 接下来

- 更多渠道:Telegram 先,然后是 Slack、飞书、钉钉。
- Gmail 与 Outlook 的 OAuth 登录;CalDAV 日历。

### 以后(还没排期)

- 桌面版:自动更新、通知、拖入文件、连接远程服务器。
- 手机:Web Push 通知,以及在家庭网络里访问服务器的成文做法。
- 能点击和填表的浏览器工具(桌面浏览器面板在真机上确认之后)。
- 把 `@fatcat-ai/plugin-sdk` 发布到 npm。

### 不做

- 任何形式的遥测。
- 桌面安装包的付费代码签名(改用校验和与 cosign 签名)。
- 语音唤醒词(需要常驻的本地模型;要做的话先单独写设计记录)。
- 企业微信推迟,暂无日期。
