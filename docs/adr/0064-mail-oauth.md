# ADR 0064 · 邮箱 OAuth 登录(Gmail / Outlook)

- 状态:已采纳,**只为 Outlook 做**(业主 2026-12-08:第 7 节第 1 条选「只为 Outlook 做」,第 2、3 条按推荐;Gmail 继续用应用专用密码。ADR 0016 的决定 1 只对 Outlook 放开)
- 日期:2026-12-08
- 相关:开发计划第 9 节 M13「Gmail / Outlook OAuth」;ADR 0016(邮件)、ADR 0026(密钥加密)、ADR 0028(外连清单)、ADR 0051、ADR 0053 第 5 节(成员的密钥)、ADR 0056(配置导出)、ADR 0063(日历,Google 日历依赖本 ADR)
- 范围:让 IMAP 同步和 SMTP 发信可以用 OAuth 2.0 的访问令牌登录(SASL `XOAUTH2`)。不改用 Gmail API 或 Microsoft Graph 收发邮件。
- 语言:中文;代码标识符、字段名和接口路径保留英文。

## 0. 为什么现在要重新看

- **Outlook.com 个人邮箱**:微软的支持页说明,2024-09-16 起 Outlook.com 不再接受基本认证,第三方客户端用 IMAP / POP / SMTP 必须走现代认证(OAuth)。也就是说,按 ADR 0016 的现状,FatCat-AI **完全连不上 Outlook.com / Hotmail 邮箱**。
- **Gmail**:个人账户开了两步验证后,应用专用密码目前仍可用于 IMAP / SMTP(开工时再核对 Google 的帮助页);Google 推荐 OAuth。Google Workspace 的管理员可能关掉应用专用密码。
- 国内邮箱(QQ、163)用授权码,不受影响。

## 1. 最大的难点:OAuth 客户端从哪里来

OAuth 需要一个在 Google Cloud / Microsoft Entra 登记过的「客户端」。三种做法:

- **A. 由主人自己登记客户端(推荐)**:主人在自己的 Google Cloud 项目或 Microsoft Entra 里建一个「桌面应用」类型的客户端,把客户端 id(和 Google 要求的客户端密钥)填进 FatCat-AI。项目方不持有任何客户端、不经手任何令牌,符合自托管和零遥测的原则。代价:步骤多(文档站给图文步骤);Google 未经审核的客户端只能由「测试用户」使用,刷新令牌 7 天过期(开工时核对),要么主人把应用设为「正式」(个人自用通常不需要审核,但会看到「未经验证的应用」提示),要么每周重新授权。
- B. 项目方登记一个公共客户端,内置在发行版里:Gmail 的完整邮箱权限(`https://mail.google.com/`)是受限范围,公开发行要通过 Google 的验证和第三方安全评估,费用和周期都不适合一个人维护的开源项目;客户端 id 被滥用时整个用户群一起受影响。
- C. 不做 OAuth:Outlook.com 用户继续无法使用;Gmail 用户继续用应用专用密码。

## 2. 方案(按 A 写)

1. **授权流程**:标准的 OAuth 2.0 授权码流程加 PKCE(S256)。重定向地址用本机回环 `http://127.0.0.1:<随机端口>/oauth/callback`,只在授权的这几分钟里临时监听,收到一次回调或 10 分钟超时后关闭;`state` 一次性、绑定当前登录会话。Docker 部署时浏览器和服务器不在同一台机器上,改用「把回调地址整段粘贴回来」的方式(页面给出说明)。
2. **权限范围**:Gmail 只要 `https://mail.google.com/`(IMAP / SMTP 需要);Outlook 只要 `https://outlook.office.com/IMAP.AccessAsUser.All`、`https://outlook.office.com/SMTP.Send` 与 `offline_access`。不要通讯录、日历等其他范围(Google 日历以后在 ADR 0063 的后续里单独申请)。
3. **令牌保存**:刷新令牌按 ADR 0022 第 9 节的写入规则写进 `secrets.yaml`(加密时整体加密,ADR 0026),键名 `MAIL_OAUTH_<accountId>`;访问令牌只放内存,到期前刷新,登记到脱敏器。成员的令牌带自己的 `U<accountId>_` 前缀,别人不能引用。
4. **邮箱账户**:`authMethod` 增加 `'oauth'`(原来只有密码引用);`oauth` 时 `passwordRef` 为空,另存 `oauthProvider`('google' | 'microsoft')与客户端 id 的引用。这是 `packages/shared` 的增量字段和一次数据库迁移,迁移 PR 单独开并等业主同意。
5. **IMAP / SMTP**:登录时用 SASL `XOAUTH2`。现有的 `imapflow` 与 `nodemailer` 都支持用访问令牌登录(开工时核对它们的文档),只需要在建连接时传令牌,不加依赖;刷新失败(`invalid_grant`)时账户状态改为「需要重新授权」,同步暂停,不反复重试。
6. **外连清单**:`accounts.google.com`、`oauth2.googleapis.com`、`login.microsoftonline.com`,只在有 OAuth 账户时列出。
7. **撤销**:删除账户时调用提供方的撤销接口(有的话)并删掉 `secrets.yaml` 里那一行;设置页有「断开授权」按钮。

## 3. 测试

本机假授权服务器(授权、换令牌、刷新、`invalid_grant`)与假 IMAP / SMTP 的 `XOAUTH2`;PKCE 与 `state` 校验;回环监听超时后一定关闭;日志和 API 里不出现任何令牌;成员不能引用别人的 `MAIL_OAUTH_` 键(越权用例)。真实的 Google 与 Microsoft 授权由业主在真机上验证。

## 4. PR 拆分(业主同意后)

1. 本 ADR 改为已采纳,并在 ADR 0016 加一行修订说明。
2. `feat/mail-oauth-storage`:shared 字段、迁移、令牌写入与刷新(要业主同意迁移)。
3. `feat/mail-oauth-flow`:授权流程、设置页、XOAUTH2、文档站图文步骤、CHANGELOG。

## 5. 不做

项目方持有的公共客户端(做法 B)、Gmail API / Graph 收发、Exchange 本地服务器、通讯录。

## 6. 风险

- 两家的控制台和政策经常变,图文步骤容易过时;文档写明核对日期。
- Google「测试」状态下刷新令牌会过期,主人可能每周要重新授权。

## 7. 待业主决定

1. **要不要推翻 ADR 0016 的决定 1,支持 OAuth**。推荐:**只为 Outlook 做**(Outlook.com 现在已经完全连不上,这是功能缺口);Gmail 继续用应用专用密码,等 Google 真的停用时再加。不回按 **C(不做)** 处理,因为这是改已定决策,要业主明确同意。
2. **客户端由主人自己登记(做法 A)**。推荐:同意。
3. **Docker 部署用「粘贴回调地址」完成授权**。推荐:同意,不需要把服务器暴露到公网。
