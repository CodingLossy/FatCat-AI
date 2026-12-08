# ADR 0062 · 钉钉渠道(M13 持续:更多渠道)

- 状态:提议(按 `ROADMAP.md`「接下来」;第 9 节推荐待业主确认,不回按推荐)
- 日期:2026-12-08
- 相关:ADR 0022(渠道框架)、ADR 0052(QQ)、ADR 0059(Telegram)、ADR 0061(飞书)、ADR 0051、ADR 0053 第 5 节、ADR 0028、ADR 0004
- 范围:在已有渠道框架上加一种适配器,只做企业内部应用的机器人单聊。
- 语言:中文;代码标识符、字段名和接口路径保留英文。

## 0. 资料来源(净室)

只依据钉钉开放平台官方文档(`open.dingtalk.com/document`)与钉钉官方的开发者百科(`opensource.dingtalk.com/developerpedia`),不读、不复制 SDK(`dingtalk-stream` 等)的源代码。

和飞书不同,钉钉公开了 **Stream 模式的协议说明**(「Stream 模式协议接入说明」,写明了怎样自己实现客户端),所以可以不引入 SDK。2026-12-08 已知、开工时要逐条再核对的内容:

- 注册连接:用应用的 `clientId`(AppKey)与 `clientSecret`(AppSecret)和要订阅的主题向网关申请连接,拿到 `endpoint` 与一次性 `ticket`,再用它们建 WebSocket。
- 帧分 SYSTEM(心跳、断开通知)、EVENT、CALLBACK 三类,每条都要按协议回 ACK。
- 机器人收消息的主题是 `/v1.0/im/bot/messages/get`;消息里 `conversationType` 为 `"1"` 是单聊、`"2"` 是群聊;发送者用 `senderStaffId`(企业内的 userid);每条消息带 `sessionWebhook` 与它的过期时间 `sessionWebhookExpiredTime`(毫秒)。
- 收消息也可以用 HTTP 回调(请求头带 `timestamp` 与 `sign`),但需要公网地址,不用。

## 1. 决定(摘要)

1. **只用 Stream 模式**,按官方协议自己实现,用 Node 24 自带的 `WebSocket`,不加依赖。
2. **只处理单聊**(`conversationType: "1"`),群聊映射成 `chat: 'group'` 由框架忽略。
3. **绑定沿用配对码**:外部账号用 `senderStaffId`。
4. **凭据由主人在 Web 填写**:AppKey 存配置,AppSecret 写进 `secrets.yaml` 的 `DINGTALK_APP_SECRET_<channelId>`。只支持企业内部应用(主人在自己的钉钉组织里建)。
5. **回复优先用 `sessionWebhook`**(放在 `replyContext`,过期前有效);过期或没有(定时任务推送)时用服务端的「机器人发送单聊消息」接口和 `accessToken`(具体接口名与参数开工时按文档核对)。都发不出去时按发送失败处理,和 QQ 一样不改发别处。
6. **纯文本**(`msgtype: 'text'`),`markup: 'none'`。

## 2. 契约变化

- `ChannelKind` 增加 `'dingtalk'`;新增 `DingtalkCredentials { appKey, appSecret }`(只用于请求体);`Channel.dingtalk { appKey: string | null, robotName: string | null }`。

## 3. 适配器(`packages/channels/src/dingtalk.ts`)

- 开放接口基地址固定(开工时按文档写);网关返回的 `endpoint` 只接受 `wss:`、主机名以 `.dingtalk.com` 结尾(按点边界),否则 `backoff`(`unexpected_host`)。
- `ticket` 只用一次;断线后重新注册拿新的。心跳与断开通知按协议处理;断开通知到来时先连新连接再关旧连接。
- 收到 EVENT / CALLBACK 先回 ACK,再排进队列一条一条交给框架;去重键用消息 id(`msgId`)。
- `sessionWebhook` 是平台给的地址,发送前检查它是 `https:`、主机名以 `.dingtalk.com` 结尾,否则不用它,改走服务端接口(防止被伪造的地址带走回复)。
- `accessToken` 只放内存,到期前刷新,登记到脱敏器。
- 凭据错误 → `needs-login`(`dingtalk_credentials_invalid`);没开 Stream 模式或机器人没发布 → `needs-login`(`dingtalk_robot_unavailable`)。

## 4. 服务器与 API、5. Web、6. 测试

和 ADR 0059 / 0060 同样的做法:`PUT /channels/{id}/dingtalk/credentials`(先换一次 `accessToken` 校验再写 `secrets.yaml`)、`CHANNEL_KEY` 加 `DINGTALK_APP_SECRET_`、外连清单加开放接口与网关的主机、owner-scope 登记、中英文文案、文档站加钉钉一节(建企业内部应用、加机器人能力、消息接收模式选 Stream、发布)。测试用本机假网关(注册、ticket、SYSTEM / CALLBACK 帧、ACK、断开通知)和假开放接口;`sessionWebhook` 主机校验有单独的用例。

## 7. PR 拆分

1. 本 ADR(文档 PR)。
2. `feat/channel-dingtalk`:第 2–6 节,开工时先按第 0 节核对协议文档。

## 8. 不做

群聊、HTTP 回调、互动卡片、文件和图片、语音、第三方企业应用(ISV)、钉钉以外的阿里系产品。

## 9. 待业主决定(给出推荐,不回按推荐)

1. **按官方协议说明自己实现 Stream,不引入 SDK**。推荐:同意。协议是公开的,不加依赖;如果开工时发现协议说明不够写出可靠的客户端,再回来问要不要改用官方 SDK。
2. **只支持企业内部应用、只处理单聊、纯文本**。推荐:同意,和其他渠道一致。
3. **`sessionWebhook` 只在主机名属于 `dingtalk.com` 时使用**。推荐:同意,多一道防线,代价只是极少数情况下改走服务端接口。
