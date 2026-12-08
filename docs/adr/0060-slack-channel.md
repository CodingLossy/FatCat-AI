# ADR 0060 · Slack 渠道(M13 持续:更多渠道)

- 状态:提议(按 `ROADMAP.md`「接下来」;第 9 节推荐待业主确认,不回按推荐)
- 日期:2026-12-08
- 相关:ADR 0022(渠道框架)、ADR 0052(QQ)、ADR 0059(Telegram,本 ADR 的写法照它)、ADR 0051(ownerId 规则)、ADR 0053 第 5 节(渠道密钥前缀)、ADR 0028(外连清单)、ADR 0004(枚举只增不改)
- 范围:在已有渠道框架上加一种适配器。绑定、过滤、指令、审批短码、排队、限流、降级与切段全部沿用 ADR 0022。
- 语言:中文;代码标识符、字段名和接口路径保留英文。

## 0. 资料来源(净室)

只依据 Slack 官方文档(`docs.slack.dev`、`api.slack.com`),不读、不复制任何 SDK(Bolt、`@slack/socket-mode`、`@slack/web-api`)的源代码,只读 README。

2026-12-08 已核对「Using Socket Mode」:

- 用 app 级令牌(`xapp-` 开头,在应用的 Basic Information 页生成)以 `Authorization: Bearer` 调 `apps.connections.open`,返回 `{ ok, url }`,`url` 是 `wss://` 地址,运行时生成、定期刷新。
- 连上后收到 `hello`(带 `approximate_connection_time`);断开前收到 `disconnect`,原因 `warning`(约 10 秒后断开)、`refresh_requested`(可能没有预警)、`link_disabled`(应用关了 Socket Mode)。
- 每条消息是信封 `{ envelope_id, payload, type, accepts_response_payload }`;事件类型 `events_api` 的 `payload` 与 Events API 相同;**每条都要回 `{ envelope_id }` 确认**,否则 Slack 会重投;Socket Mode 不需要验签。
- 一个应用最多同时 10 条连接,消息可能投到任意一条。
- Socket Mode 应用不能上架公开的 Slack Marketplace(我们本来也不上架,每个主人建自己的应用)。

开工时补读并写进实现记录:`message.im` 事件字段(`user`、`channel`、`channel_type: 'im'`、`text`、`ts`、`bot_id`、`subtype`)、`chat.postMessage` 的参数与文本上限、`auth.test`、限流(429 与 `Retry-After`)。

## 1. 决定(摘要)

1. **只用 Socket Mode**,不做 Events API 的 HTTP 回调:核心默认只监听 `127.0.0.1`,Socket Mode 是核心主动连出去。
2. **只处理和机器人的私信**(`message.im`)。频道、群组、多人私信的消息映射成 `chat: 'group'`,由框架忽略;带 `bot_id` 或 `subtype`(编辑、删除、加入等)的一律丢弃。
3. **绑定沿用配对码**:外部账号是 Slack 的用户 id(`U…`),在私信里发「绑定 123456」。一个渠道对应一个工作区(`team_id`),其他工作区的事件丢弃。
4. **两个令牌由主人在 Web 填写**:Bot Token(`xoxb-`,发消息)与 App Token(`xapp-`,开 Socket Mode),按 ADR 0022 第 9 节写进 `secrets.yaml` 的 `SLACK_BOT_TOKEN_<channelId>`、`SLACK_APP_TOKEN_<channelId>`。保存时先用 Bot Token 调 `auth.test` 校验,并记下 `team_id` 与机器人名字。
5. **纯文本**:`markup: 'none'`。Slack 的 mrkdwn 和标准 Markdown 不同,`&`、`<`、`>` 要转义;发送前统一转义这三个字符,不发 blocks。
6. 提供一份应用清单(App Manifest)模板,写在文档站里,主人建应用时粘贴即可,省去逐项勾权限。权限只要:`chat:write`、`im:history`、`im:read`,事件只订阅 `message.im`。

## 2. 契约变化(`packages/shared`,只增不改)

- `ChannelKind` 增加 `'slack'`。
- 新增 `SlackCredentials`:`{ botToken: string(^xoxb-), appToken: string(^xapp-) }`,只用于请求体,任何响应都不返回令牌或引用。
- 新增 `Channel.slack`(可选):`{ teamName: string | null, botName: string | null }`。

## 3. 适配器(`packages/channels/src/slack.ts`)

- Web API 基地址固定为 `https://slack.com/api`;Socket Mode 的 `url` 只接受 `wss:`、主机名是 `slack.com` 或以 `.slack.com` 结尾(按点边界),否则 `backoff`(`unexpected_host`)。
- 连接:`apps.connections.open` → 连接 → 收到 `hello` 报告 `running`。收到 `disconnect` 时先开新连接、再关旧连接(同一时刻最多两条,不超过 10 条的上限)。断线后退避重连(1 秒起,最长 5 分钟)。
- 收到信封先回确认再处理(确认只说明收到;重投由 `channel_inbox` 去重,去重键用 `channel:ts`)。一次只把一条交给框架。
- 入站:`text` 去掉首尾空白;Slack 的 `<@U…>`、`<#C…>`、`<https://…|标签>` 这类写法转成纯文本;引用块(`>` 开头的行)和分享的消息进 `quoted`,不可信;文件不下载,没有文字时框架回复「暂时只能看文字」;`voiceTranscript: false`。
- 发送:`chat.postMessage({ channel, text })`,`channel` 用私信的频道 id(放在 `replyContext`;任务推送时先 `conversations.open` 拿私信频道)。429 按 `Retry-After` 等一次再发。`maxTextBytes` 开工时按文档定(先取 4000 字节)。
- 错误:`invalid_auth` / `token_revoked` / `account_inactive` → `needs-login`(`slack_token_invalid`);`apps.connections.open` 报 `not_allowed_token_type` 或 Socket Mode 未开 → `needs-login`(`slack_socket_mode_disabled`)。

## 4. 服务器与 API

- `PUT /channels/{id}/slack/credentials`:body `SlackCredentials` → 204;先 `auth.test`,通过才写 `secrets.yaml`(规则同 ADR 0022 第 9 节,保存配置失败时回滚两行),然后重启渠道;对其他 kind 409。
- `member-secrets.ts` 的 `CHANNEL_KEY` 加上 `SLACK_BOT_TOKEN_`、`SLACK_APP_TOKEN_`;外连清单加 `https://slack.com`、`wss://wss-primary.slack.com`(以实际 `url` 的主机为准,清单只列域名后缀 `slack.com`)。
- 新路由登记进 `owner-scope.test.ts`;删除渠道时删两行密钥。

## 5. Web

- 新建渠道可选「Slack」;卡片上是两个令牌的密码框和「复制应用清单」按钮;保存后显示工作区名和机器人名。
- 错误文案中英文都加;文档站「渠道」页加 Slack 一节(建应用、粘贴清单、装进工作区、拿两个令牌)。

## 6. 测试

- `slack.test.ts`:本机假平台 `slack-fake.ts`(`node:http` + 最小 WebSocket,沿用 QQ 假网关的做法):`hello` 后 `running`、每个信封都回确认、`disconnect` 后先连新再关旧、私信映射、频道消息标 `group`、带 `bot_id` / `subtype` 的丢弃、其他工作区丢弃、转义 `& < >`、429、`invalid_auth` → `needs-login`、日志里没有令牌。
- 中枢单测参数化加 `slack`;服务器凭据测试与成员引用渠道密钥的越权用例;e2e 截图。

## 7. PR 拆分

1. 本 ADR(和其他渠道方案一起的文档 PR)。
2. `feat/channel-slack`:第 2–6 节。Telegram 实现合并之后再开。

## 8. 不做

HTTP 回调、频道和群聊、斜杠命令、按钮与 blocks、文件、语音、上架 Marketplace、企业网格(Enterprise Grid)的多工作区。

## 9. 待业主决定(给出推荐,不回按推荐)

1. **只用 Socket Mode**。推荐:同意,不需要公网地址。
2. **主人自己建 Slack 应用并填两个令牌**,我们提供应用清单模板,不发布官方应用。推荐:同意。官方应用要上架审核,而 Socket Mode 应用本来就不能上架。
3. **只处理私信**。推荐:同意,和微信、QQ、Telegram 一致。
