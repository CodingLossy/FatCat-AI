# ADR 0059 · Telegram 渠道(M13 持续:更多渠道之一)

- 状态:提议(按 `docs/milestones/M13-plan.md`「治理文档」一节末尾:治理文档之后做更多渠道,Telegram 先;第 9 节推荐待业主确认,不回按推荐)
- 日期:2026-12-08
- 相关:ADR 0022(渠道框架:绑定、过滤、审批短码、不可信内容、第 9 节密钥写入)、ADR 0052(QQ 渠道,本 ADR 的写法照它)、ADR 0050 第 2 节(渠道中枢在 `@fatcat-ai/channels/hub`)、ADR 0051(ownerId 规则)、ADR 0053 第 5 节(渠道密钥前缀不许别人引用)、ADR 0028(外连清单)、ADR 0004(枚举只增不改)、ADR 0058(版本策略:新增渠道是次版本)
- 范围:在已有渠道框架上加第三种适配器。绑定、过滤、指令、审批短码、排队、限流、降级与切段全部沿用 ADR 0022,不为 Telegram 另写一套。
- 语言:中文;代码标识符、字段名和接口路径保留英文。

## 0. 资料来源(净室)

和 ADR 0022 第 13 节、ADR 0052 第 0 节同样的做法:**只依据 Telegram 官方文档**(`core.telegram.org/bots/api`、`core.telegram.org/bots/faq`),不读、不复制任何 SDK 或第三方项目的源代码(包括 Telegraf、grammY、node-telegram-bot-api、python-telegram-bot;只允许读它们的 README)。

2026-12-08 已核对(当时最新是 Bot API 10.5,2026-11-22):

| 页面                       | 用到的内容                                                                                                                                                                                                                                                                   |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bot API · Making requests  | 地址 `https://api.telegram.org/bot<token>/METHOD_NAME`,GET / POST,参数可以用 JSON;返回 `{ ok, result }`,失败时 `ok: false`,带 `description`、`error_code`(「内容可能变化」)和可选的 `parameters`(ResponseParameters,用于自动处理错误,如等待时间)                             |
| Bot API · Getting updates  | 两种方式:`getUpdates` 长轮询与 Webhook;`getUpdates` 参数 `offset`、`limit`(1–100)、`timeout`、`allowed_updates`;**设置了 Webhook 时 `getUpdates` 不能用**;未取走的更新最多保留 24 小时;`deleteWebhook` 的 `drop_pending_updates`                                             |
| Bot API · Update / Message | `update_id` 递增;`message` 的 `message_id`、`from`(`id`、`is_bot`)、`chat`(`id`、`type`:`private` / `group` / `supergroup` / `channel`)、`date`(Unix 时间)、`text`、`caption`、`voice`、`photo`、`document`、`reply_to_message`、`quote`、`forward_origin`、`external_reply` |
| Bot API · sendMessage      | `chat_id`、`text`(**实体解析后 1–4096 个字符**)、`parse_mode`、`reply_parameters`、`link_preview_options`;成功返回发出的 Message                                                                                                                                             |
| Bot API · getMe            | 校验令牌,返回机器人自己的信息(10.x 起是 BotFullInfo,含用户名)                                                                                                                                                                                                                |
| Bots FAQ                   | 同一个聊天里每秒不要超过 1 条;超频会收到 429;设置了 Webhook 时不能长轮询;机器人看不到其他机器人的消息                                                                                                                                                                        |

开工(`feat/channel-telegram`)时再核对一遍上面几项和 Recent changes,有变化写进实现记录。

## 1. 决定(摘要)

1. **只用 `getUpdates` 长轮询收消息,不做 Webhook**。Webhook 要公网 HTTPS 回调,而核心默认只监听 `127.0.0.1`;长轮询是核心主动连出去,和微信、QQ 一样本机就能用。
2. **只处理私聊**。`allowed_updates: ["message"]`;`chat.type` 为 `private` 的映射成 `chat: 'direct'`,`group` / `supergroup` 映射成 `chat: 'group'`,由框架按 ADR 0022 第 3 节规则 1 忽略;`channel` 帖子和编辑过的消息不请求。`from.is_bot` 为 true 的一律丢弃。
3. **绑定沿用配对码**:外部账号是 `from.id`(Telegram 用户的数字 id),在私聊里发「绑定 123456」或 `/start 123456`(`/start` 后的参数当作配对码,方便从深链接打开)。机器人是公开可搜到的,陌生人发来的消息照旧被框架忽略。API 和日志只出现打码后的末 4 位。
4. **令牌由主人在 Web 填写**:Bot Token 从 @BotFather 拿,按 ADR 0022 第 9 节写进 `secrets.yaml` 的 `TELEGRAM_BOT_TOKEN_<channelId>`,配置里只记 `file:` 引用。令牌出现在请求路径里,所以**不记录任何请求地址**,令牌读出后立即登记到脱敏器。保存时先调 `getMe` 校验,通过才写入;运行中 401 → `needs-login`,不重试。
5. **纯文本**:`markup: 'none'`,不带 `parse_mode`。MarkdownV2 有一串必须转义的字符,模型输出转义错了整条消息会 400;和微信、QQ 同一套降级。
6. **可选的代理**:有些网络直连不了 `api.telegram.org`。每个 Telegram 渠道可以填一个 HTTP(S) 代理地址,只用于这个渠道的请求,用 Node 自带的 `https.Agent({ proxyEnv })`(Node 24.5 起),不引入依赖、不影响模型和其他渠道。不填就直连。见第 9 节第 3 条。

## 2. 契约变化(`packages/shared`,只增不改)

- `ChannelKind` 增加 `'telegram'`:`z.enum(['wechat', 'qq', 'telegram'])`。和 QQ 一样是 ADR 0004 允许的响应枚举增量;Web 已经按「不认识的渠道」处理未知 kind。
- 新增 `TelegramCredentials`:`{ botToken: string }`,格式 `^\d{5,16}:[A-Za-z0-9_-]{30,64}$`;只用于请求体,任何响应都不返回令牌或它的引用。
- 新增 `TelegramProxy`:`{ proxyUrl: string | null }`,只接受 `http:` / `https:`、不带用户名密码、不带路径以外的部分(SOCKS 不支持,带账号密码的代理以后再说)。
- 新增 `Channel.telegram`(可选,只在 `kind: 'telegram'` 时出现):`{ botUsername: string | null, proxyUrl: string | null }`。用户名本来就是公开的,返回它方便主人核对。

## 3. 适配器(`packages/channels/src/telegram.ts`,AGPL-3.0-only)

### 3.1 请求

- 基地址固定为 `https://api.telegram.org`,不接受配置覆盖(测试经构造参数注入)。所有方法用 POST + JSON。
- 只看 `ok`:`ok: false` 时按 HTTP 状态处理,`description` 只截前 200 个字符进内部错误,不进日志(里面可能带用户名)。
- 有代理时所有请求(包括长轮询)都经同一个 `https.Agent`;代理连不上 → `backoff`,错误码 `telegram_proxy_unreachable`。

### 3.2 收消息

- 启动:`getMe` → 记下 `username`(写回渠道配置的 `botUsername`)→ 报告 `running` → 循环 `getUpdates({ offset, timeout: 30, allowed_updates: ['message'] })`,请求超时 40 秒,`signal` 中止时立即返回。
- `offset` 取已处理的最大 `update_id + 1`,只存在内存里;重启后平台会重投还没确认的更新,由 `channel_inbox` 去重(ADR 0022 第 8 节)。去重键用 `${chat.id}:${message_id}`,因为 `message_id` 只在一个聊天里唯一。
- 一次只处理一条:`await ctx.receive(...)` 返回后才处理下一条,和 QQ 一样。
- 错误:401 → `needs-login`(`telegram_token_invalid`);409(设置了 Webhook 或另一处也在长轮询同一个机器人)→ `needs-login`(`telegram_conflict`),不自动删 Webhook(见第 9 节第 4 条);429 → 按 `parameters.retry_after` 等(最多 60 秒)再继续;其他错误与网络错误 → `backoff`(1 秒起,最长 5 分钟)。

### 3.3 入站映射

| 平台                                                      | `InboundMessage`                                                    |
| --------------------------------------------------------- | ------------------------------------------------------------------- |
| `${chat.id}:${message_id}`                                | `externalMessageId`                                                 |
| `from.id`(转成字符串)                                     | `externalUserId`                                                    |
| `chat.type` 为 `group` / `supergroup`                     | `chat: 'group'`(框架忽略)                                           |
| `text` 或 `caption`(去掉首尾空白)                         | `text`                                                              |
| `reply_to_message` 的文字、`quote.text`、`external_reply` | `quoted: [{ kind: 'quote', text }]`,不可信                          |
| 带 `forward_origin` 的整条消息                            | 正文放进 `quoted: [{ kind: 'forwarded', text }]`,`text` 为空,不可信 |
| `date`                                                    | `receivedAt`(转成 UTC ISO)                                          |
| 语音、图片、文件、视频、贴纸                              | 不下载;没有文字时框架回复「暂时只能看文字」                         |

`voiceTranscript: false`:Bot API 不给语音的文字结果。以后要用本机的语音转写(M4)另写 ADR。

### 3.4 发送

- `sendMessage({ chat_id, text, link_preview_options: { is_disabled: true } })`。关掉链接预览:预览会让 Telegram 服务器去抓模型回复里的链接。
- `capabilities`:`{ markup: 'none', maxTextBytes: 4096, voiceTranscript: false }`。平台按字符计 4096,UTF-8 的 4096 字节一定不超过这个数。
- 同一轮的多段回复之间至少隔 1 秒(FAQ:同一聊天每秒不超过 1 条)。429 时按 `retry_after` 等一次再发;仍失败或 403(用户屏蔽了机器人)、400(聊天不存在)时这一段发送失败,框架照旧只记渠道 id、状态码,一轮里后面的段不再发;任务推送把错误抛给 `channel.push`,和 QQ 一样不重试、不改发别的渠道。
- `replyContext` 不用:私聊里不需要引用回复。

## 4. 服务器与 API(`/api/v1`,都需要登录并按 `ownerId` 取数据)

| 方法与路径                                | 说明                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT /channels/{id}/telegram/credentials` | body `TelegramCredentials` → 204。先用这个令牌调 `getMe`(经渠道的代理),401 → 400 `telegram_token_invalid`;通过后调一次 `deleteWebhook`(不丢弃待取的更新),再按 ADR 0022 第 9 节写 `secrets.yaml`(先备份、只改这一行、解析失败不写、原子改名、Windows ACL),配置记 `secretRef: file:TELEGRAM_BOT_TOKEN_<channelId>` 与 `botUsername`,然后重启这个渠道。保存配置失败时删掉刚写的那一行(和 QQ 一样)。只对 `kind: 'telegram'`,其他 kind 返回 409。 |
| `PUT /channels/{id}/telegram/proxy`       | body `TelegramProxy` → 204,写进渠道配置后重启这个渠道;`null` 清除。                                                                                                                                                                                                                                                                                                                                                                          |

- 创建、启用、配对、解除绑定、状态、删除都用已有的渠道接口。删除时同样只删 `TELEGRAM_BOT_TOKEN_<channelId>` 这一行。
- 别人的渠道和不存在的渠道回答相同(ADR 0051 规则 3);新路由登记进 `owner-scope.test.ts` 的 `ROUTE_IDS`。
- `apps/server/src/member-secrets.ts` 的 `CHANNEL_KEY` 加上 `TELEGRAM_BOT_TOKEN_`(ADR 0053 第 5 节:渠道自己的键谁都不能引用)。
- 外连清单(`egress.ts` 的 `channelTargets`)加上 Telegram 渠道:`https://api.telegram.org`;填了代理时再列一项代理地址。`check:egress` 照旧通过。

## 5. Web

- 「设置 → 渠道」新建时可以选「Telegram」。卡片上是「机器人令牌」表单(密码框,保存后清空,不回显),保存后显示 `@botUsername` 与「已保存」;一句说明:在 Telegram 里找 @BotFather 发 `/newbot` 拿到令牌。
- 「代理(可选)」一行:输入框加「保存」「清除」,说明「只用于这个渠道;直连不了 api.telegram.org 时填写,例如 `http://127.0.0.1:7890`」。
- 绑定提示多一种:显示可以点开的 `https://t.me/<botUsername>?start=<配对码>` 链接(只是链接文字,不生成二维码)。
- 错误文案:`telegram_token_invalid`「令牌不对,请在 @BotFather 里核对后重新填写」;`telegram_conflict`「这个机器人在别处也在收消息(或设置了 Webhook),请先停掉另一处,再重新保存令牌」;`telegram_proxy_unreachable`「连不上代理」。中英文都加(`check:i18n`);文档站「渠道」页加 Telegram 一节。

## 6. 测试

- **适配器**:`packages/channels/src/telegram.test.ts`,用本机的假平台 `telegram-fake.ts`(`node:http`,经 `@fatcat-ai/channels/testing` 导出):`getMe` 后 `running`、`offset` 递增与重投去重、`allowed_updates` 只有 `message`、群消息标成 `group`、机器人发的消息丢弃、引用 / 转发进 `quoted`、`/start 123456` 当配对码、401 → `needs-login`、409 → `telegram_conflict`、429 按 `retry_after` 等、多段发送间隔 ≥ 1 秒(假时钟)、`stop()` 立即中止长轮询、日志和错误里没有令牌(断言令牌字符串不出现在任何日志行里)。
- **代理**:假平台前面放一个最小的 HTTP CONNECT 代理(测试里用 `node:http` 写),断言请求确实经过代理;代理地址校验拒绝 `socks5:`、带账号密码和带查询串的地址。
- **中枢单测**:`hub.test.ts` 的参数化 kind 加上 `telegram`。
- **服务器**:`apps/server/src/telegram-credentials.test.ts`:`getMe` 失败时不写文件、写入后备份等于原文件、API 和日志里没有令牌、删除渠道后文件恢复原样、对微信渠道 409、未登录 401;成员引用 `file:TELEGRAM_BOT_TOKEN_x` 回 400(越权用例)。
- **e2e**:建 Telegram 渠道、填令牌、看到 `@botUsername` 与状态(平台用假的);手机与桌面截图。

## 7. PR 拆分

一次只开一个,上一个合并后从最新的 `main` 切下一个:

1. `docs/telegram-channel-adr`:本 ADR、M13 方案与路线图的更新(本 PR)。
2. `feat/channel-telegram`:契约、适配器、假平台、凭据与代理接口、外连清单、Web、文档与 CHANGELOG(第 2–6 节)。开工时先按第 0 节再核对一遍文档。业主不同意第 9 节第 3 条时去掉代理部分。

## 8. 不做

- Webhook、群聊与频道、内联模式、按钮与键盘、`setMyCommands` 命令菜单、MarkdownV2 / HTML、图片和文件、语音转写、付费与商业账号功能。
- 「发 Telegram 给任意用户」的工具(ADR 0022 第 1 节第 5 条照旧)。
- 真实机器人的联调:需要业主在 @BotFather 建机器人,清单写在 `feat/channel-telegram` 的 PR 描述里,由业主验证(包括在需要代理的网络里试一次代理)。

## 9. 待业主决定(给出推荐,不回按推荐)

1. **只用长轮询,不做 Webhook**(第 1 节第 1 条)。推荐:同意。本机默认只监听 `127.0.0.1`,长轮询不需要公网地址。
2. **只发纯文本**(第 1 节第 5 条)。推荐:同意。MarkdownV2 转义出错整条消息就发不出去;以后要富文本再单独做。
3. **每个 Telegram 渠道可选一个 HTTP(S) 代理**(第 1 节第 6 条)。推荐:同意。直连不了 `api.telegram.org` 的网络里没有代理就用不了这个渠道;只作用于这个渠道,用 Node 自带功能,不加依赖。需要 Node 24.5 以上:Docker 镜像和桌面版自带的 Node 都满足,源码运行时版本太低就在渠道状态里提示升级 Node,不改 `engines`。
4. **机器人已设置 Webhook 时**,只在主人保存令牌的那一刻调一次 `deleteWebhook`(不丢弃待取的更新),运行中遇到 409 只报错、不自动删。推荐:同意。保存令牌就表示要让 FatCat-AI 接管这个机器人;运行中自动删会悄悄抢走别处正在用的机器人。
5. **语音消息**先回复「暂时只能看文字」,不调用本机语音转写。推荐:同意,转写要下载音频文件并走 M4 的语音配置,另写 ADR。
