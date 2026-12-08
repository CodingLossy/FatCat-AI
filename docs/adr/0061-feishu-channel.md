# ADR 0061 · 飞书渠道(M13 持续:更多渠道)

- 状态:已采纳(业主 2026-12-08:第 9 节都按推荐,第 1 条选 A,引入官方 Node.js SDK 只用它的长连接)
- 日期:2026-12-08
- 相关:ADR 0022(渠道框架)、ADR 0052(QQ)、ADR 0059(Telegram)、ADR 0060(Slack)、ADR 0051、ADR 0053 第 5 节、ADR 0028、ADR 0004;AGENTS.md 第 4 条(依赖许可白名单)
- 范围:在已有渠道框架上加一种适配器,只支持飞书(中国版);Lark(国际版)的地址不同,以后再说。
- 语言:中文;代码标识符、字段名和接口路径保留英文。

## 0. 资料来源(净室)与一个前提问题

只依据飞书开放平台官方文档(`open.feishu.cn/document`),不读、不复制 SDK 源代码。

2026-12-08 已知的事实(开工时逐条再核对,写进实现记录):

- 收事件有两种方式:把事件发到开发者的 HTTP 地址,或**使用长连接接收事件**。长连接由本机主动连出去,建连时鉴权一次,之后推送的事件是明文,不需要解密和验签。
- 消息事件是 `im.message.receive_v1`;发消息用服务端 API(`POST /open-apis/im/v1/messages`),鉴权用 `tenant_access_token`(由 App ID 与 App Secret 换取)。
- **前提问题**:官方文档把长连接作为 SDK(Java / Python / Go / Node.js)的能力来介绍,目前没找到公开的线路协议说明。我们不能读 SDK 源码来反推协议(净室),所以只有三条路(第 9 节第 1 条):
  - A. 把官方 Node.js SDK `@larksuiteoapi/node-sdk` 作为依赖,只用它的长连接客户端(许可证 MIT,在白名单里;开工时核对它和它的依赖都过 `check:licenses`,并且不带遥测)。
  - B. 不用长连接,改用 HTTP 回调:需要公网 HTTPS 地址(反向代理),和「默认只监听 127.0.0.1」冲突,只适合已经对外部署的主人。
  - C. 等官方公布协议再做,飞书先不做。

## 1. 决定(摘要;第 9 节第 1 条业主已选 A)

1. **长连接收事件**,用官方 SDK 的长连接客户端;发消息、换令牌这些普通 HTTP 接口自己用 `fetch` 调,不经 SDK。
2. **只处理单聊**(`chat_type: 'p2p'`);群消息映射成 `chat: 'group'` 由框架忽略。只处理文本消息,其他类型回复「暂时只能看文字」。
3. **绑定沿用配对码**:外部账号用 `sender_id.open_id`(每个应用一套)。
4. **凭据由主人在 Web 填写**:App ID 存配置,App Secret 写进 `secrets.yaml` 的 `FEISHU_APP_SECRET_<channelId>`。只支持「企业自建应用」(主人在自己的飞书企业里建),不做应用商店应用。
5. **纯文本**(`msg_type: 'text'`),`markup: 'none'`。
6. `tenant_access_token` 只放内存,到期前刷新,拿到后登记到脱敏器。

## 2. 契约变化

- `ChannelKind` 增加 `'feishu'`;新增 `FeishuCredentials { appId, appSecret }`(只用于请求体);`Channel.feishu { appId: string | null, botName: string | null }`。

## 3. 适配器(`packages/channels/src/feishu.ts`)

- 开放接口基地址固定为 `https://open.feishu.cn`。SDK 的长连接客户端只拿来收事件,适配器把它包一层:只订阅 `im.message.receive_v1`,事件处理函数里只把事件转成 `InboundMessage` 排进队列就返回(文档要求的处理时限开工时核对),由适配器的队列一条一条交给框架。
- SDK 的日志改为接到我们的 `ChannelLogger`,只记级别和事件类型,不记内容;SDK 自己打的任何日志都不能带出 App Secret 或令牌(开工时用测试断言)。
- 入站:`message.content` 是 JSON 字符串,文本在 `text` 字段;`@` 提及的占位符换成纯文本;`message_id` 作去重键;`create_time`(毫秒)转 ISO。引用回复(`parent_id`)的原文不再额外去拉,只标「(回复了一条消息)」。
- 发送:`POST /open-apis/im/v1/messages?receive_id_type=open_id`,`{ receive_id, msg_type: 'text', content: JSON.stringify({ text }) }`。文本上限开工时按文档定(先取 4000 字节)。限流错误按文档给的码等待后重试一次。
- 凭据错误 → `needs-login`(`feishu_credentials_invalid`);没开机器人能力或没有收消息权限 → `needs-login`(`feishu_permission_missing`),提示要开的权限名。

## 4. 服务器与 API、5. Web、6. 测试

和 ADR 0059 / 0060 同样的做法:`PUT /channels/{id}/feishu/credentials`(先换一次令牌校验再写 `secrets.yaml`)、`CHANNEL_KEY` 加 `FEISHU_APP_SECRET_`、外连清单加 `https://open.feishu.cn` 和长连接的主机(开工时按 SDK 实际连的地址列出)、owner-scope 登记、中英文文案、文档站「渠道」页加飞书一节(建企业自建应用、开机器人能力、开权限、选「使用长连接接收事件」、发布版本)。测试用假的开放接口;长连接部分把 SDK 的客户端换成可注入的接口,单测里用假实现,不连真飞书。

## 7. PR 拆分

1. 本 ADR(文档 PR)。
2. `feat/channel-feishu`:第 2–6 节。业主选 B 时改写第 1、3 节后再开;选 C 时不开。

## 8. 不做

群聊、卡片消息与按钮、文件和图片、语音、Lark 国际版、应用商店应用、多租户。

## 9. 待业主决定(给出推荐,不回按推荐)

1. **长连接怎么做**(第 0 节 A / B / C)。推荐 **A**:引入官方 Node.js SDK(MIT)只用它的长连接。这是唯一不需要公网地址又不违反净室规则的办法;代价是多一个依赖,升级时要看它的改动。
2. **只支持企业自建应用**。推荐:同意,个人用户也可以免费建自己的飞书企业。
3. **只处理单聊、纯文本**。推荐:同意,和其他渠道一致。
