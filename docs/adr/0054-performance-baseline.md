# ADR 0054 · 性能基线(M13 持续)

- 状态:已实施(2026-12-09 核对计划时确认实现已合并到 `main`)。原状态:提议
- 日期:2026-11-30
- 相关:开发计划第 9 节 M13「性能:长会话、万级文件索引、多渠道并发下的内存与延迟基线」、第 11 节「性能」一行、第 12 节;ADR 0018(历史)、ADR 0041(内存只测量、不设门禁)、ADR 0012(文件索引)、ADR 0053 第 8 节(公平调度)
- 范围:只写设计和分 PR 计划,本 PR 不改代码。业主 2026-11-30 选定先做这一项。
- 语言:中文;代码标识符和文件名保留英文。

## 0. 背景

现在已经在测的(ADR 0041,只报告):

| 测量                                                | 脚本                                              | 何时跑                                |
| --------------------------------------------------- | ------------------------------------------------- | ------------------------------------- |
| 空闲 RSS(Docker 镜像)                               | `scripts/perf/idle-budget.mjs`                    | 每个 PR(`ci.yml` docker 任务)         |
| 1 万封邮件同步 3 次后的回落                         | `scripts/perf/mail-sync-rss.mjs`                  | push 到 main、手动(`memory-load.yml`) |
| 微信渠道增量与 4×100 条消息后的回落                 | `scripts/perf/channel-rss.mjs`                    | 同上                                  |
| 对话峰值(镜像内,10 个会话 × 3 轮)                   | `scripts/perf/chat-peak.mjs`                      | 手动                                  |
| 1 万条记忆时 20 轮对话的进程峰值、记忆 retrieve P95 | `chat-peak.perf.test.ts`、`retrieve.perf.test.ts` | 每个 PR(单测)                         |

计划里列了、但还没有数的:

1. **延迟**:一条消息从发出到第一个字(首 token 开销,不含模型自己的时间),现在完全没测。
2. **长会话**:一个会话几百轮以后,每轮的开销(读历史、拼上下文、写库)和内存是否一直涨。
3. **万级文件索引**:授权文件夹里有上万个文件时,同步的吞吐、内存峰值与回落、浏览器列表查询的 P95。
4. **多账户、多渠道并发**:2.0 之后几个账户同时从网页、微信、QQ 发消息,回复延迟和排队(ADR 0053 第 8 节的公平队列)在负载下是什么样。
5. **备份 / 恢复耗时**:每日在线备份和升级前备份在数据量大时要多久、会不会卡住请求。

## 1. 原则

- **只测量、不设门禁**,沿用 ADR 0041:任何读数都不会让检查失败;只有功能性失败(请求没完成、回复数不对)和用法错误才失败。超出参考值很多时打 `::notice::`。
- **不连外网**:模型、微信、QQ、IMAP 都用脚本起的本地假服务;假模型的延迟固定且已知,从结果里减掉。
- **用构建好的服务器**(`pnpm build` 后的 `apps/server/dist`),Node 参数取自 `docker/Dockerfile`,和 `memory-load.yml` 现有任务一样;不在 vitest 进程里测延迟(vitest 自己的开销太大)。
- **结果有两份**:job summary(每次运行),和新文件 `.github/perf-baseline.json`(记录值,含义同 `memory-baseline.json`:最近一次在 main 上记下的数,只用于对照,改它不需要理由)。
- **跑在哪里**:新脚本都加进 `memory-load.yml`(改名为「Performance under load」,文件名不变以免断链),push 到 main 与手动触发时跑;PR 上不跑(太慢)。脚本也能在本机和 Windows 上手动跑,用法写在脚本开头。

## 2. 测什么、怎么测

### 2.1 首 token 开销 `perf:first-token`

- 假模型收到请求后**立即**返回第一个 SSE 块,之后按固定节奏发完。测「`POST /sessions/{id}/messages` 发出」到「WebSocket 收到这次运行的第一个 `text-delta`」的时间。
- 三种条件各 50 次:空库;1 万条记忆(召回开着);一个已有 200 轮历史的会话。
- 报告 P50 / P95 / 最大值,单位毫秒。参考值先空着,第一次在 main 上跑完后记进 `perf-baseline.json`。

### 2.2 长会话 `perf:long-session`

- 一个会话连续 500 轮(假模型每轮回约 2 KiB),每 50 轮记一次:这一轮的首 token 开销、整轮耗时、主进程 RSS、`db.sqlite` 大小。
- 结束后空闲 30 秒再读一次 RSS,用 `budget.mjs` 现有的「回落 / 不持续上涨」判定,只输出提示。
- 目的是发现随轮数线性变慢(例如每轮读全部历史)或只涨不落。

### 2.3 万级文件索引 `perf:file-index`

- 脚本在临时目录生成 2 个授权文件夹,每个 5000 个文件(`walk.ts` 每个授权目录上限 5000,`MAX_DEPTH` 8 以内):文本、Markdown、少量 PDF / docx(复用测试夹具),目录深度 1–6。
- 测:第一次完整同步的耗时与吞吐(文件 / 秒)、同步期间 RSS 峰值、同步后 60 秒的回落;第二次同步(没有变化)的耗时;改 100 个文件后的增量同步耗时;知识地图浏览器「文件」分支翻页(`GET /items/{id}/children`)与搜索(`GET /items/search`)各 100 次的 P50 / P95。
- 文档解析走现有 worker,不改并发设置。

### 2.4 多账户、多渠道并发 `perf:concurrency`

- 3 个账户(1 管理员 + 2 成员),每个账户各绑一个假微信渠道和一个假 QQ 渠道(新增 `scripts/perf/fake-qq.mjs`,协议照 ADR 0052 的网关事件,只做单聊),外加每个账户一个网页会话。
- 9 路来源同时发消息,每路 20 条,假模型每次回复固定 300 ms。用默认的并发上限(每账户 2、整个安装 6)。
- 测:每条消息从「假渠道 / 网页发出」到「收到完整回复」的延迟 P50 / P95 / 最大值;排队等待时间(运行状态从 `queued` 变成 `running` 的时间差);RSS 峰值与结束后回落;所有回复都送到对的账户和渠道(送错或少了是功能性失败)。
- 再跑一轮把上限设成每账户 4、整个安装 12,对比延迟,给以后调默认值做参考(本 ADR 不改默认值)。

### 2.5 备份 / 恢复 `perf:backup`

- 用 2.2 和 2.3 跑完后的数据目录:测 `backupDatabase` 在线备份耗时、备份期间同时发的 20 个 `GET` 请求的延迟 P95(看会不会被卡住);从备份恢复到新目录并启动到 `/healthz` 正常的耗时。
- 配置导入导出(计划第 9 节 M13 同一条)不在本 ADR 里,另行排期。

## 3. 报告格式

每个脚本最后打印一个 JSON 对象并追加到 `$GITHUB_STEP_SUMMARY` 的表格,字段统一:`{ name, commit, node, runner, metrics: { <名字>: { value, unit, reference? } }, notices: [] }`。`perf-baseline.json` 按 `name` 存同样的 `metrics`(只存值和单位),附 `commit` 与 `measuredAt`。新增 `scripts/perf/report.mjs` 做汇总与对照,`budget.mjs` 不改。

## 4. 不做

- 不加门禁,不改任何默认运行参数(Node 堆、页缓存、并发上限)。数字出来以后,要不要调,单独提给业主。
- 不测真实模型和真实微信 / QQ 服务器的延迟(不可控,也会连外网)。
- 不在 PR 上跑负载(只有现有的空闲内存报告)。
- 桌面端和手机端不在这一轮。

## 5. 分 PR 计划

1. `docs/perf-baseline-adr`:本 ADR、`docs/milestones/M13-plan.md` 新增「性能基线」一节、开发计划第 18 节记一笔(只写文档)。
2. `perf/first-token-long-session`:`report.mjs`、2.1 与 2.2 两个脚本、`perf-baseline.json`(值先留空)、`memory-load.yml` 加两个任务。
3. `perf/file-index`:2.3。
4. `perf/concurrency`:`fake-qq.mjs` 与 2.4。
5. `perf/backup-and-record`:2.5;在 main 上手动跑一遍全部任务,把数记进 `perf-baseline.json` 和新文档 `docs/milestones/perf-baseline.md`(每项的数、跑在哪台机器、看出来的问题和建议),停下给业主看。

每个 PR 的描述写清本地跑出来的数和机器。需要 Windows 真机跑的(长会话、文件索引在 NTFS 上的速度)列成清单交给业主。

## 6. 待业主决定

1. **继续只测量、不设门禁**(推荐):和 ADR 0041 一致;门禁在共享 runner 上很容易误报。
2. **负载任务只在 push 到 main 和手动时跑**(推荐):全部跑完预计再加 30–40 分钟,放到 PR 上太慢。
3. **2.4 的第二轮(调大并发上限对比)要不要做**(推荐做):只是多跑一轮,能给以后改默认值提供依据。

## 7. 实现记录

### PR 2 `perf/first-token-long-session`

- `scripts/perf/lib.mjs`:新脚本共用的起服务器(临时数据目录、Dockerfile 里的 Node 参数)、读 RSS(Linux `/proc`,Windows `WorkingSet64`)、带 cookie 与 CSRF 的客户端;`send()` 直接读发消息的 SSE 响应,记下第一个 `text-delta` 的时间和 `memory-used` 的条数。现有的 `mail-sync-rss.mjs` / `channel-rss.mjs` 没有改。
- `scripts/perf/report.mjs`:百分位(最近秩法)、统一格式的 JSON、job summary 表格、与 `.github/perf-baseline.json` 对照(差 1.5 倍以上只提示);单测 `report.test.mjs` 和 `budget.test.mjs` 一起在 `ci.yml` 里跑。
- `fake-openai.mjs` 加了可选参数(`replyChars`、`firstChunkDelayMs`、`totalDelayMs`),不传时行为不变。
- `first-token.mjs`:召回条件的问题和种下的记忆用同样的词,并报告每轮用到的记忆条数,确认召回真的跑了。
- `long-session.mjs`:最后 50 轮比前 50 轮慢 2 倍以上、或空闲后比开始时高 60 MiB 以上时提示。
- 本机第一次跑(Linux x64,Node 24)就看到长会话的首 token 开销随轮数线性增长:前 50 轮中位数约 15 ms,第 500 轮约 90 ms。原因看起来是 `context-builder.ts` 每轮读出上次摘要之后的全部消息,并对每条助手消息单独查一次 `isSuperseded`。绝对值还小,这一组不改,记进 PR 5 的结论里,由业主决定要不要修。

### PR 3 `perf/file-index`

- `scripts/perf/file-index.mjs`:两个授权文件夹各 4800 个小 Markdown 文件(加上文件夹约 4900 项,在 `walk.ts` 每个授权目录 5000 项的上限以内),其中 2000 个集中在一个 `bulk/` 文件夹里用来翻页。先授权空文件夹再生成文件,这样计时的是一次完整的第一次同步(授权时后台那次同步不算)。
- 和 ADR 第 2.3 节不同:文件同步只登记名字、大小和修改时间,不解析内容,所以没有放 PDF / docx;知识库要嵌入模型,不在这里测。另外加了「打开文件」(`GET /items/{id}/content`)100 次。
- 本机第一次跑(Linux x64,Node 24,9600 个文件):第一次同步 5.9 s(约 1600 个 / 秒),RSS 峰值 134 MiB;**没有变化时再同步仍要 3.4 s**,改 100 个、加 50 个后 3.8 s,说明同步每次都重走、重写全部条目,没有按修改时间跳过;**2000 个文件的文件夹翻页 P50 51 ms**,300 个文件时是 13 ms,翻页耗时随文件夹大小增长;搜索 P50 4 ms,打开文件 P50 2.5 ms。这两点和长会话一样只记录,放进 PR 5 的结论。

### PR 4 `perf/concurrency`

- `scripts/perf/concurrency.mjs`:管理员加两个受邀成员,共 3 个账号;管理员的模型设为共享。每个账号接一个微信渠道(假 iLink,每个机器人一个 token)、一个 QQ 渠道(假 QQ 开放平台,`qq-redirect.mjs` 把 `api.bot.qq.com` 和网关地址改到本机)和一个网页会话,共 9 个来源。每个来源闭环发 20 条,两条之间至少隔 3.2 s(渠道限流是每分钟 20 条,不能触发);假模型每轮 300 ms。检查模型轮数够数、没有被限流的消息,然后报告各渠道的回复耗时 P50 / P95、网页消息在 `run-started` 前的等待、排队次数和 RSS。
- 同一脚本再跑一轮 `FATCAT_AI_MAX_RUNS_PER_ACCOUNT=4`、`FATCAT_AI_MAX_RUNS=12`(报告名 `concurrency-4x12`),看调高运行上限的效果。工作流里两轮在同一个 job。
- 本机第一次跑(Linux x64,Node 24,180 条):默认上限下全部 P50 402 ms、P95 703 ms,网页消息 25 次排队、开始前等待 P95 366 ms,RSS 131 → 峰值 137 MiB,30 s 后 133 MiB;调到 4 / 12 后 P95 406 ms,不再排队,RSS 峰值 145 MiB。默认上限下每个账号 3 个来源抢 2 个运行名额,多出来的一轮等一个模型轮次,符合 FairQueue 的设计,不算缺陷。

### PR 5 `perf/backup-and-record`

- `scripts/perf/backup.mjs`:先造 1 万条记忆、9600 个文件、200 轮会话的数据目录;删除一个空的受邀账户来触发服务器进程里的在线备份(`backupDatabase`,和升级前备份是同一个函数,不为测试另开接口),同时每 10 ms 发一个 GET,一直发到删除完成;再把数据目录复制到新目录、用这份备份替换 `db.sqlite`,测启动到 `/healthz` 正常的耗时,并核对记忆和会话。和 2.5 节不同:没有直接复用 2.2、2.3 跑完的数据目录(那几个 job 各自独立),而是在同一个脚本里造同样规模的数据。
- `scripts/perf/lib.mjs`:`startServer` 加第三个参数 `{ prepare, waitMs }`,返回 `startMs`。
- 全部数值(GitHub runner 上 `dedb9c4` 的那次运行)记进 `.github/perf-baseline.json`;结论写在 `docs/milestones/perf-baseline.md`。备份 job 合并后第一次在 main 上跑完再补它的记录值。

### PR 6 `perf/session-context`(发现 1 的修复,已采纳)

- 根因三条:① `buildContext()` 每轮用 `listBefore()` 读出整个会话的全部消息(逐条解析 JSON),再在 JS 里按 `seq > covered` 过滤;② 对每条助手消息调一次 `isSuperseded()`,它的 `WHERE parent_message_id = ?` 没有索引,每次全表扫描;③ `memoryFor()` 为了算 `firstTurn` 又整段读一次 `listBefore()`。
- 改法:迁移 0027 加部分索引 `idx_messages_parent`(只加索引,不改数据);`messages` 仓储新增 `listForContext(ownerId, sessionId, afterSeq, beforeSeq)`(只读摘要之后、本轮之前的消息,在 SQL 里用 `NOT EXISTS` 排除被替代的助手消息)和 `hasUserBefore(...)`(`LIMIT 1`);`buildContext` / `memoryFor` 改用这两个方法,不再调用 `listBefore` / `isSuperseded`。摘要、`planContext` 和输出顺序不变。
- 本机前后对比(Linux x64,Node 24,`pnpm perf:long-session`):第 1–50 轮每轮 P50 10.5 → 9.7 ms,第 451–500 轮 67.3 → 35.7 ms,斜率减半;首 token 三种条件都在原来的范围内。
- **剩下的增长不在读取上**:假模型每轮回复 2000 字,上下文预算(8192 × 0.4)每轮都装不下,于是每轮都新压缩出一条摘要;`buildContext` 把 `session_summaries` 里这个会话的**全部**摘要拼成一个系统消息发给模型。实测第 120 轮时已有 118 条摘要、共 23.6 万字,第 500 轮约 100 万字。这既是剩下的线性开销,也意味着真实模型下摘要块会随会话变长无限增长、最终超出上下文窗口。按业主给定的范围本 PR 不改摘要逻辑,作为新发现记进 `docs/milestones/perf-baseline.md`(发现 7),由业主决定。

### PR 7 `perf/file-sync-skip`(发现 2 的修复,业主 2026-12-02 选定)

- 根因:提供者同步对每个条目都调 `items.upsert()`,而它找到已有条目后**无条件**执行 `UPDATE`(连 `updated_at` 一起改)、改边的位置、再读回一次。没有任何变化时,9600 个文件也要重写 9600 行,`/items/changes` 也会把它们全部当成「有变化」。
- 改法:`items.upsert(ownerId, input, { skipUnchanged: true })`:条目没被删除,类型、标题、摘要、图标、颜色、`meta`(文件的大小和修改时间就在这里)、父项和位置都和库里一样时,什么都不写,直接返回现有条目。条目服务给所有提供者的 `ctx.upsert` 都打开这个选项;记忆等其他调用方不传,行为不变。目录照样每次都走一遍(要靠它发现新文件和删掉的文件),只是不再重写没变的行。
- 本机前后对比(Linux x64,Node 24,`pnpm perf:file-index`,9600 个文件):没有变化时再同步 3.4 s → 0.31 s;改 100 个、加 50 个后增量同步 3.8 s → 0.29 s;第一次完整同步不受影响(这次 3.8 s,在原来的波动范围内)。

### PR 8 `perf/rolling-summary`(发现 7 的修复,业主 2026-12-02 选定)

- 根因:每压缩一次就往 `session_summaries` 加一条,`buildContext` 把这个会话的**全部**摘要拼成一个系统消息。摘要块只增不减:长会话里它会超出上下文窗口,每轮的模型费用也一直涨;500 轮压测里这是 PR 6 之后剩下的线性开销。
- 改法(只改 agent 与 storage,不改表结构、不需要迁移):
  - 新常量 `SUMMARY_SHARE = 0.2`:摘要合计(按 `estimateTokens` 估算)最多占上下文窗口的 20%,和原文的 40% 分开算。
  - 超出时,如果有两条以上摘要且配置了摘要模型,把它们按时间顺序(`Earlier summary 1: …`)交给同一个摘要模型再压成一条,用 `summaries.replaceAll()` 在一个事务里替换,新的一条覆盖原来的整个范围(`fromSeq` 取第一条、`toSeq` 取最后一条)。`covered` 不变,读哪些原文不受影响;原文仍在 `messages` 表里。
  - 压不成(没有摘要模型、模型失败或返回空)时库里的摘要不动,上下文里只发预算内最近的几条,至少发最新的一条,所以摘要块在任何情况下都有上限。
  - 代价:超出预算的那一轮多调用一次便宜模型(摘要模型本来就是它)。上下文窗口大的模型很少触发;默认窗口 8192 时,大约每次压缩都会接着滚动一次。
- 本机前后对比(Linux x64,Node 24,`pnpm perf:long-session`):第 1–50 轮每轮 P50 10.2 ms,第 451–500 轮 7.4 ms(PR 6 后是 35.7 ms,PR 6 前 67.3 ms),不再随轮数增长,long-session 脚本不再打出变慢提示;RSS 峰值 194 → 161 MiB,数据库 13.3 → 10.5 MiB。PR 6 的验收目标(第 451–500 轮不超过第 1–50 轮的 2 倍)现在达到了。
