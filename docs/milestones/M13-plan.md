# M13 方案 · 前段:Agent 循环深化与 Skills

设计记录见 [ADR 0047](../adr/0047-agent-loop-deepening.md)(工具分组、预算停止、提示注册表)与 ADR 0048(Skills,前段 PR 4 写)。开发计划第 9 节 M13 原本是「稳定化与 2.0」;业主 2026-11-21 决定前段先做 Agent 循环深化与 Skills,QQ 渠道和多用户排在后面。

## 规则

- 顺序固定:PR 1 → PR 2 → PR 3 → PR 4。一次只开一个功能 PR,上一个合并后从最新的 `main` 切下一个。
- 本组不新增数据库迁移;PR 4 只写文档。
- 提交作者和提交者都是业主身份,不加任何署名或尾注;PR 描述包含改了什么、怎么测的、截图(有界面改动时)、还没验证的、需业主决定的,最后是「全窗口通用 PR 摘要」。
- 每个 PR 另有一份真实模型下的手工测试清单,由业主另开窗口执行;本方案只记开发部分。

## 前段四个 PR

### PR 1 · `refactor/runner-split`:拆分 runner,定 M13 方案与 ADR 0047

- 文档:本文件;ADR 0047(已采纳),三节:工具分组、预算停止、提示注册表,取值见 PR 2、PR 3;契约影响只有 `ToolInfo` 增加可选的 `group`(`/api/v1` 向后兼容增量,不改 WS 协议)。
- 重构,不改任何行为:`packages/agent/src/run/` 下拆出
  - `context-builder.ts`:系统提示、时间行、记忆上下文、`planContext` / `toChatMessages` 的组装;
  - `tool-step.ts`:单步工具调用,`isWithheld`、`unknownToolReason`、`toolContextFor`、结果回填与不可信标记;
  - `approval-gate.ts`:预授权匹配、会话内已批准、`forceApproval`、审批等待与超时、审计写入;
  - `delegation.ts`:`delegate`、`mayDelegate`、子运行的预算与深度、`MAX_DELEGATE_TEXT`、`DEFAULT_DELEGATE_PARALLELISM`;
  - `common.ts`:上面几个模块共用的类型(`RunManagerOptions`、`StartRunInput`、`LoopCtx` 等)和小工具。
- `runner.ts` 只保留 `RunManager` 的公开方法、运行生命周期和主循环,不超过 450 行;`packages/agent` 的导出名和签名一个都不变。
- 测试不新增,已有测试不改断言。验收:agent 包测试、server 的 `chat` / `agents` / `agent-delegation.eval` 测试全过,lint、typecheck、`check:spdx` 通过。

### PR 2 · `feat/tool-groups-budget`:工具分组、按需开启、预算停止

- 分组:工具名第一个 `.` 之前是组名;MCP 工具是 `mcp.<server>`,插件工具是 `plugin.<id>`;没有 `.` 的工具各自成组。
- 核心组(始终交给模型):`memory`、`calc`、`time`、`items`、`kb`、`ui`、`delegate`、`tools`(`tools.enable` 本身),以及服务端注册的任务类工具组(核对结果见 ADR 0047 第 1.2 节:目前没有)。
- 按需组(默认不交):其余全部,即 `fs`、`mail`、`web`、`browser`、`channel`、`system`、`mcp.*`、`plugin.*`。
- 新核心工具 `tools.enable({ group })`:`risk: 'read'`、不需要审批;只在本次运行内有效,不写库;开启一个组不改变组内任何工具的风险等级和审批。
- 任务或代理的 `toolSet` 点名的工具或前缀直接视为已开启,已有定时任务和代理的行为不变。
- `MAX_TOOL_STEPS` 从 5 改为 10;`AgentRole.maxSteps` 不变。
- 普通对话与定时任务每次运行的 token 预算 `DEFAULT_RUN_TOKEN_BUDGET = 60_000`,超出按 `stopped = 'budget'` 结束;代理运行沿用 ADR 0042 的预算。
- 契约:`ToolDefinition.group?`、`ToolInfo.group?`;系统提示末尾加一行按需组目录。
- 测试:`groupOf` 单测;未开启的组不在 specs 里、开启后出现;越权(代理 `toolSet` 是 `['kb.']` 时 `tools.enable({group:'fs'})` 报错);预算停止;评测 `tool-groups.eval.test.ts`(先开 fs 组再读文件,审批卡照常出现)。
- 不做:界面上的组开关、按会话持久化开启状态、迁移。

### PR 3 · `refactor/prompt-registry`:提示注册表

- 注册表放在 `packages/i18n/src/prompts.ts`,每条提示有固定 `id` 和整数 `version`(从 1 开始,改文字就加一);`en` 必填,`zh-CN` 可选,缺失回落 `en`。
- `promptRef(name)` 返回 `"<id>@<version>"`,日志和评测只记 ref,不记全文。
- 迁入注册表,文字逐字不变:`system.base`(`SYSTEM_PROMPT`)、`conversation.summary`(`SUMMARY_PROMPT`)、`memory.extract`(`EXTRACT_PROMPT`)、`memory.sleep`(`SLEEP_PROMPT`)、`tools.groupCatalog`(PR 2 的按需组目录行)。原导出名保留为别名。
- `packages/memory` 依赖 `@fatcat-ai/i18n`(只能 memory → i18n)。
- `check:i18n` 新规则:禁止新出现 `_PROMPT = [` 开头的常量定义,白名单在 `scripts/i18n-allowlist.json`。
- 测试:迁移前后 `en` 文本逐字一致的快照;`promptRef` 的值;未知 name 编译期报错。验收:记忆评测指标与 `main` 完全相同。
- 不做:改任何提示文字、加中文版提示。

### PR 4 · `docs/adr-0048-skills`:Skills 设计(只写文档)

- ADR 0048(已采纳):Skill 是指令包(`id`、多语言 `name`、给模型看的 `description`、包内 markdown `instructions`、`toolSet`、可选的任务模板);`plugin.json` 增加可选的 `skills[]`,`entry` 可选(纯指令插件不起子进程);`skill.use({ id })` 注入说明并对本次运行开启 Skill 覆盖的组;Skill 的 `toolSet` 与当前代理或任务取交集,只缩小不扩大;三个内置 Skill;不加表、不写迁移。
- Skills 的实现 PR 拆分写进 ADR 0048 第 11 节,并追加到本文件。
- 开发计划第 18 节追加一条调整记录。

## Skills 实现(ADR 0048 第 11 节)

前段四个 PR 合并之后、后段之前,按下面的顺序实现 Skills(一次只开一个,上一个合并后从最新的 `main` 切下一个;都不写迁移):

1. `feat/skills-manifest`:`PluginSkill` schema、`skills[]`、可选的 `entry`、engines 下限与 `toolSet` 限制,安装时解析 instructions;越权用例(纯指令插件声明 `net` 被拒等)。
2. `feat/skills-runtime`:`skill.use`(核心组 `skill`)、系统提示的 Skill 目录、与工具集取交集、不可信包装、代理角色的 `skills`、`GET /api/v1/skills`;越权与注入评测。
3. `feat/builtin-skills`:`mail-assistant`、`web-research`、`local-files` 三个内置 Skill 与每日邮件摘要模板。
4. `feat/skills-ui`:插件页、设置页、代理页的 Skill 显示与开关(附截图)。
5. `feat/skills-market`:索引条目的 `skills`、市场页展示、instructions 话术初筛脚本。

## 语音优先与编码代理(ADR 0049)

业主 2026-11-23 确认新增,插在 Skills 实现第 2 步(`feat/skills-runtime`)之后、后段之前;业主 2026-11-24 定的顺序是 `feat/skills-manifest` → `feat/skills-runtime` → `fix/windows-tests` → 本组。设计见 [ADR 0049](../adr/0049-voice-first-and-code-agent.md)。

0. `docs/adr-0049-voice-code`:ADR 0049、本节、开发计划第 18 节(只写文档)。
1. `feat/voice-first`:默认输入方式(默认语音)、语音模式主界面(说话按钮、点按 / 按住、字幕)、文字输入弹窗、手机。顺带做 X 在 #125 留下的界面项:手机模型菜单的「模型 / 代理」改成两个 `role="group"` 并加 e2e 断言、`placeLabels` 放不下时先换边再放弃(含单测,悬停 / 焦点标签也先试不压气泡的一侧)、`theme.test.ts` 的 import 顺序、390px 下模型胶囊菜单「代理」分组的截图。
2. `feat/voice-continuous`:连续对话(本地 VAD、朗读时打断、静音自动结束);唤醒词不做。
3. `feat/code-agent-tools`:`Settings.code` 登记项目与命令,`git.log` / `git.show` / `git.diff` 只读工具,`code.run` 只运行登记的命令,每次审批,默认关闭,归入按需组 `code`。顺带做 X 在 #128 留下的两项:`server.lock` 被当作运行中时,`secrets migrate` 的报错写出锁文件完整路径与「确认服务器已退出后可手动删除」并加测试;锁里程序名大小写不同(`NODE.EXE` 与 `node.exe`)仍判为同一程序的用例。
4. `feat/code-agent-panel`:右侧「代码」面板(项目、提交列表与差异、正在改的文件差异、测试输出),跟随规则同浏览器面板。
5. `test/voice-command-e2e`:「打开浏览器搜 xxx」与「打开 FatCat-AI 项目、看最近第 3 次改动、修一下 bug」两条假麦克风端到端用例。

界面 PR(1、2、4)的前后对比截图放 `docs/pr-screenshots` 分支 `voice-first/` 与 `code-panel/` 下(桌面三套主题 + 手机),业主确认后再合并;界面文案只在配置和有风险的项旁留一句短提示。

本组待业主真机测试(X 在 #132 列出,不阻断合并):Windows 上 `pnpm test` 经 `pnpm.cmd` → `cmd.exe` 运行(含 `C:\Program Files\nodejs\pnpm.cmd` 这类带空格的路径);取消与超时用 `taskkill /T /F` 结束整个进程树(如 vitest worker);授权文件夹经 junction / 8.3 短路径到达的项目;PATH 里没有 git 时报 `git_unavailable`;项目根目录放一个假的 `cmd.exe` / `git.exe` 不会被运行;真实 Git LFS 仓库的差异里显示指针文本。X 在 #132 留下的非阻断项随 `feat/code-agent-panel` 做:审批卡片把模型追加的 `args` 单独高亮,tool-groups 文档提醒只登记固定用途的命令(`git`、`npx` 这类命令可以被追加 `-c`、`--config=` 等选项);`apps/docs` 构建产物加进 `.prettierignore`。

本组之后回到 Skills 实现第 3–5 步(`feat/builtin-skills`、`feat/skills-ui`、`feat/skills-market`),再进入后段。X 在 #127 留下的项随 `feat/builtin-skills` 一起做:`readInstructions` 在 Windows 上没有 `O_NOFOLLOW` 的注释与「说明文件换成包外符号链接时 `skill.use` 返回 unknown skill」的评测用例;`skill.use` 不受任务 `withholdToolPrefixes` 约束这一点在 ADR 0048 第 6 节写明或改走 `isWithheld`(都要补测试);子运行只自动使用自己代理的 Skill、不继承父运行的用例;以及仍未做的 `secrets.yaml.migrated` 收紧 ACL(#44)和 M10 自检文档里 updater 私钥说法与工作流私钥引用检查(#92)。

## 主界面改版(ADR 0049 第 10 节)

业主 2026-11-25 确认:2.0 的 PR 2(#146)合并后先做这一组,再继续 2.0 的 PR 3。主界面照参考视频的极简布局,界面上不再显示多余按钮。

1. `feat/main-screen-minimal`:空闲主界面(只留左上角小圆 logo,球居中,球下三行:状态、音量条与模型名、当前一句字幕;模型与代理切换移到命令面板);ADR 0049 第 10 节与本节。
2. `feat/voice-only-input`:默认连续语音,点球暂停 / 恢复,手机长按球打字、上滑看完整对话,没配语音识别时一句提示。
3. `feat/sphere-states`:球的状态色与动效(三套主题)。
4. `feat/workbench-split`:工作态布局(球移到左侧、右侧大面板、工具调用胶囊)。
5. `feat/main-screen-mobile`:手机布局(底部抽屉面板)。

截图放 `docs/pr-screenshots` 分支 `main-screen/` 下,业主看过对比图再合并。

## 后段顺序

前段合并之后,按下面的顺序继续(每项开工前先写或更新 ADR):

1. channels hub 与 PluginService 下沉:把渠道中枢和插件服务从 `apps/server` 下沉到对应的包,`apps/server` 只做装配和路由。设计见 [ADR 0050](../adr/0050-server-split.md),分两个 PR:`refactor/channels-hub`(`ServiceError` 与渠道中枢下沉到 `@fatcat-ai/channels/hub`)、`refactor/plugin-service`(新包 `@fatcat-ai/plugins`)。
2. ownerId 覆盖审计:逐个仓储和路由核对 `ownerId` 过滤,补越权用例,为多用户做准备。设计与盘点见 [ADR 0051](../adr/0051-owner-scope-audit.md),PR `test/owner-scope-audit`:`pnpm check:owner-scope` 静态检查与 `apps/server/src/owner-scope.test.ts` 越权扫描。
3. QQ 渠道:QQ 官方机器人(WebSocket 网关、只处理单聊、沿用 ADR 0022 的绑定与审批)。设计见 [ADR 0052](../adr/0052-qq-channel.md),分三个 PR:`docs/qq-channel-adr`、`test/channel-hub-unit`(包级中枢单测)、`feat/channel-qq`。
4. 多用户 ADR(2.0)。设计见 [ADR 0053](../adr/0053-multi-user.md)(账户与角色、管理员才能开的安装级能力、密钥前缀、迁移与回退),PR `docs/multi-user-adr` 只写设计;实现按 ADR 第 12 节分 6 个 PR,在业主确认后的 2.0 里做。

## 性能基线(M13 持续,ADR 0054)

2.0 完成后,业主 2026-11-30 选定先做性能基线。设计见 [ADR 0054](../adr/0054-performance-baseline.md):只测量、不设门禁(沿用 ADR 0041),负载任务跑在 `memory-load.yml`(push 到 main 与手动)。分 5 个 PR:

1. `docs/perf-baseline-adr`:ADR 0054 与本节(只写文档)。
2. `perf/first-token-long-session`:首 token 开销与 500 轮长会话,`scripts/perf/report.mjs`、`.github/perf-baseline.json`。
3. `perf/file-index`:1 万个文件的索引吞吐、内存与列表查询 P95。
4. `perf/concurrency`:3 个账户 × 微信 / QQ / 网页的并发延迟与排队(新增假 QQ 网关)。
5. `perf/backup-and-record`:备份 / 恢复耗时;在 main 上跑一遍全部任务,把数记进 `perf-baseline.json` 与 `docs/milestones/perf-baseline.md`,停下给业主看。

第一次记录的数值、看出来的问题和建议见 [perf-baseline.md](perf-baseline.md)(2026-12-02)。

性能基线之后又按业主选定修了三处:长会话读取(#168)、文件同步跳过没变的条目(#169)、滚动摘要(#170)。

## 可访问性(M13 持续,ADR 0055)

性能基线之后,业主 2026-12-02 选定先做可访问性。设计见 [ADR 0055](../adr/0055-accessibility.md):目标 WCAG 2.2 AA,只改 Web,`/api/v1` 不变;axe-core 自动检查进 e2e,结构修完后严重与重大违规让 e2e 失败。分 5 个 PR:

1. `docs/a11y-adr`:ADR 0055 与本节(只写文档)。
2. `test/a11y-checks`:axe 检查与 `a11y.e2e.ts`,只报告。
3. `feat/a11y-structure`:地标、跳到主要内容、标题层级、分段按钮与设置标签的 ARIA;之后严重与重大违规让 e2e 失败。
4. `feat/a11y-keyboard`:焦点样式、对话框与弹出层的焦点管理、审批卡片、键盘流程 e2e。
5. `feat/a11y-screen-reader`:播报区、对话播报、表单报错、对比度、减少动态效果、重排,文档站「可访问性」页与自检,停下给业主看。

M13 持续里其余三项按这个顺序做:数据备份 / 恢复与配置导入导出(ADR 0056)、治理文档、更多渠道。

## 数据备份 / 恢复与配置导入导出(M13 持续,ADR 0056)

可访问性完成后做这一项。设计见 [ADR 0056](../adr/0056-backup-and-config-transfer.md),第 9 节的 5 条推荐业主 2026-12-03 已确认(「按推荐做」)。一次只开一个,上一个合并后从最新的 `main` 切下一个:

1. `docs/backup-adr`:ADR 0056 与本节(只写文档)。
2. `feat/full-backup`:完整备份(目录 + 清单)、每日自动与升级前备份、离线命令 `backup create / list / verify`、管理接口和设置页「备份」一节。
3. `feat/backup-restore`:离线 `backup restore`、主密钥检查、端到端恢复用例;Docker 与桌面版文档改用新命令。
4. `feat/config-transfer`:配置文件格式(`packages/shared`)、导出 / 导入(先预览)、命令行客户端、设置页入口、越权用例。
5. `docs/backup-self-check`:文档站「备份与迁移」页(中英文)、CHANGELOG、自检,停下给业主看。

进度:1–4 已合并(#179–#182);5 的自检见 [backup-self-check.md](backup-self-check.md)。下一项是治理文档。

## 1.0.0 发版

数据备份 / 恢复与配置导入导出(#179–#183)完成后,定版 1.0.0(分支 `release/v1.0.0`):

- 根、`apps/*`、`packages/*` 与桌面 crate 的版本改为 1.0.0,新增 `scripts/check-version.mjs` 并在 CI 与镜像发布工作流里检查;OpenAPI `info.version` 为 1.0.0,ADR 0030 补写冻结日期与哈希。
- 插件与 Skills 的 `engines.fatcat` 下限统一为 1.0.0(ADR 0040、0048 各加一行修订),去掉开发树 `0.0.0` 按 1.2.0 计算的特例。
- CHANGELOG 定版 `## [1.0.0]`,SECURITY.md 改为以 GitHub 私密漏洞报告为主渠道,发布说明去掉草稿状态。
- `v*` 与 `desktop-v*` 两个 tag 的工作流落到同一个草稿 Release `vX.Y.Z`,由业主手动发布;合并后的步骤见 [image-tags.md](../release/image-tags.md)「发布 X.Y.Z 的步骤」(1.1.0 起改为通用版本)。

治理文档与更多渠道(Telegram 先)排在发版之后。

## 治理文档(M13 持续,ADR 0058)

1.0.0 于 2026-12-08 正式发布后,业主同意开始治理文档。设计见 [ADR 0058](../adr/0058-governance.md),只写文档,一个 PR(`docs/governance`):

- `CODE_OF_CONDUCT.md`(自写,英文 + 中文)、`ROADMAP.md`(对外摘要)、`docs/release/versioning.md`(SemVer、兼容承诺覆盖的接口、弃用与支持期、插件 API 稳定性承诺)。
- CONTRIBUTING 加「行为准则」「改动怎么决定」「版本与兼容性」三节;README 加链接;Issue 模板的安全入口改为私密漏洞报告。
- 顺带:ADR 0057 改为已采纳,`HANDOFF.md` 更新到 1.0.0 发布后,`CLAUDE.md` 的路线说明指向本方案。

合并后下一项是更多渠道:Telegram 先,开工前先写 ADR。

## 更多渠道:Telegram(M13 持续,ADR 0059)

治理文档(#188)合并后开始。设计见 [ADR 0059](../adr/0059-telegram-channel.md):长轮询、只处理私聊、纯文本、配对码绑定、令牌写 `secrets.yaml`、每个渠道可选 HTTP(S) 代理。一次只开一个:

1. `docs/telegram-channel-adr`:ADR 0059、本节与 `ROADMAP.md`(只写文档)。
2. `feat/channel-telegram`:契约、适配器与假平台、凭据与代理接口、外连清单、Web、文档与 CHANGELOG;真机清单留给业主。

进度:1 已合并(#189),2 已合并(#191)。之后的渠道(Slack、飞书、钉钉)按路线图另写 ADR。

## 更多渠道与日历、邮箱 OAuth 的方案(ADR 0060–0064,提议)

业主 2026-12-08 要求先把路线图上还没有方案的几项都写成 ADR,回来再逐个决定。只写文档,一个 PR:

- [ADR 0060](../adr/0060-slack-channel.md) Slack(Socket Mode)、[ADR 0061](../adr/0061-feishu-channel.md) 飞书(长连接,已采纳:引入官方 SDK 只用长连接)、[ADR 0062](../adr/0062-dingtalk-channel.md) 钉钉(Stream 模式,按公开协议自己实现)。
- [ADR 0063](../adr/0063-caldav-calendar.md) CalDAV 日历(写日程每次审批,需要一次迁移)。
- [ADR 0064](../adr/0064-mail-oauth.md) 邮箱 OAuth:业主 2026-12-08 决定只为 Outlook 做,Gmail 继续用应用专用密码。

推荐的实现顺序:Telegram(已合并,#191)→ Slack → 钉钉 → 飞书 → 日历 → Outlook OAuth。每一项的实现 PR 在上一项合并后再开。

## 1.1.0 发版

1.0.0 之后合并的 #185–#203 定版为 1.1.0(分支 `release/v1.1.0`,2026-12-10):

- 根、`apps/*`、`packages/*` 与桌面 crate 的版本改为 1.1.0,重新导出 OpenAPI(只有 `info.version` 变化);ADR 0030 不改,插件与 Skills 下限仍为 1.0.0;无数据库迁移,不改工作流,不加依赖。
- CHANGELOG 定版 `## [1.1.0]`:6 行 Highlights、每条带 PR 链接、补 #186、#187 两条、「Upgrading to 1.1.0」(Docker 换镜像;桌面 1.0.0 没有自动更新,需手动装一次 1.1.0;插件不受影响)。
- SECURITY.md 支持版本改为 1.1.x,1.0.x 不再接收修复;README、ROADMAP、HANDOFF 更新到 1.1.0。
- [image-tags.md](../release/image-tags.md) 的发布步骤改为通用的 X.Y.Z,并把「本机签名自动更新」列为发布前必做的一步。
