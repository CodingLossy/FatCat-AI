# FatCat-AI

[English](README.en.md) · 文档站:<https://codinglossy.github.io/FatCat-AI/> · 源码:<https://github.com/CodingLossy/FatCat-AI> · 问题反馈:<https://github.com/CodingLossy/FatCat-AI/issues>

一个真正属于你自己的 AI 助手:可自托管、开源、自带模型(BYO LLM)、本地优先、**零遥测**、插件化(MCP 为一等公民)。

> 当前版本:**1.1.0**([GitHub Release `v1.1.0`](https://github.com/CodingLossy/FatCat-AI/releases/tag/v1.1.0))。在 1.0.0(1.0 的全部功能、2.0 多用户、性能基线、可访问性、备份恢复与配置迁移)之上新增 Telegram 渠道、推送通知、桌面版系统通知与自动更新、桌面浏览器操作和新的设计系统。预构建镜像和桌面安装包见 Release 页。可用 Web UI / 桌面应用 / 命令行 / HTTP API。更新记录见 [CHANGELOG.md](CHANGELOG.md),开发计划见 [docs/plan/FatCat-AI-开发计划.md](docs/plan/FatCat-AI-开发计划.md)。

## 截图

空闲时的主屏(亮色主题):

![空闲状态的主屏](docs/images/readme-main.png)

工作中的工作台:左边是对话,右边是工具打开的面板(这里是「代码」面板显示测试输出):

![工作状态的工作台](docs/images/readme-workbench.png)

## 特性

- **模型**:任何 OpenAI 兼容端点(含 Ollama / LM Studio / vLLM),另支持 Anthropic / Gemini 原生接口;已确认可用:DeepSeek、OpenRouter。所有能力都通过版本化的 `/api/v1` HTTP + WebSocket API 提供,Web UI、CLI、渠道都只是它的客户端。
- **语音优先主屏**:默认语音输入,连续对话,粒子球随「聆听 / 思考 / 说话」变色;没有任务时只有一个球,工具打开面板时自动让出位置。也可以随时切回文字输入。
- **工具与审批**:本地文件、邮件、网页与浏览器、定时任务等工具按风险分级,对外发送和危险操作默认需要你批准;平时只带常用工具,其余按工具分组由助手按需开启([工具分组](https://codinglossy.github.io/FatCat-AI/guides/tool-groups/))。
- **Skills**:内置邮件助手、网页调研、本地文件三个技能,插件也能带技能;在「设置 → 工具插件 → 技能」查看和开关。
- **插件和插件市场**:插件以独立进程运行,安装前列出它要的权限;市场使用签名索引,支持升级和回滚。
- **多智能体与代码代理**:自定义智能体(提示词、模型、工具集、记忆设置),可以把任务委派给其他智能体并行处理;登记编码项目后,助手能看提交、差异并在你批准后跑测试,结果显示在「代码」面板。
- **长期记忆**:有类型、可更替、带出处;回答附可信度说明(可靠 / 可能过时 / 有冲突 / 推断);凭据一律拒存,敏感信息写入前脱敏;可以反馈、可以随时忘记。
- **知识地图**:邮件、文档、人物等汇入统一条目索引;可以在粒子球上拖动浏览,也可以随时切回树形分类浏览器。
- **渠道:微信、QQ 和 Telegram**:在微信、QQ 或 Telegram 私聊里和助手对话、批准操作、浏览知识地图。Telegram 用长轮询,不需要公网地址。
- **推送通知**:有操作等你审批、或你建的任务完成时,给手机和电脑发 Web Push 通知;通知里只有一句通用提示和链接,不含对话、邮件或任务内容;默认关闭([推送通知](https://codinglossy.github.io/FatCat-AI/guides/push/))。
- **多用户 2.0**:第一个账户是管理员,可以用邀请码添加家人;每个账户的会话、记忆和密钥彼此隔离,能操作服务器本机的能力只给管理员。
- **客户端**:Web(可安装为 PWA,离线可读)、桌面应用(Windows / macOS / Linux;后台时弹出系统通知,自动检查更新,下载前先询问并校验签名;1.1.0 及更早的版本要先手动安装一次 1.1.0 之后的下一版)、命令行。
- **中英文**:界面和文档站都有中文和英文。
- **安全**:默认只监听 127.0.0.1;密钥文件可用 `master.key` 加密(AES-256-GCM);支持 TOTP 两步验证。
- **性能**:各场景(500 轮长会话、1 万封邮件同步、多账户并发等)的内存峰值都在 200 MiB 以内,见[性能基线](docs/milestones/perf-baseline.md)。
- **可访问性**:已完成,目标 WCAG 2.2 AA(键盘操作、屏幕阅读器播报、减少动态效果、五套主题的对比度),见 [ADR 0055](docs/adr/0055-accessibility.md) 和文档站的「可访问性」页。

## 零遥测承诺

FatCat-AI **不包含任何**统计或崩溃上报代码。程序只会连接你配置的模型端点、邮箱、渠道和插件,以及(可关闭的)GitHub Releases 更新检查。

## 快速开始

最快的方式是 Docker(需要 Docker 24 或更高,含 Compose v2;机器内存建议 2 GB 以上,不配置渠道时空闲约 120 MiB,仅供参考):

```bash
git clone https://github.com/CodingLossy/FatCat-AI.git
cd FatCat-AI
docker compose -f docker/docker-compose.yml up -d --build
docker compose -f docker/docker-compose.yml logs fatcat-ai | grep -i 'setup code'   # 取一次性设置码
```

1. **首次登录**:打开 <http://127.0.0.1:8787>,按提示创建第一个账户,「设置码」填上一步日志里的那串字符。第一个账户是管理员,之后可以邀请家人,见[家庭账户](https://codinglossy.github.io/FatCat-AI/guides/accounts/)。
2. **添加模型配置档**:「设置 → 模型与语音 → 概览与模型」。可以用任何 OpenAI 兼容端点或本地 Ollama;密钥只从环境变量或数据目录里的 `secrets.yaml` 读取(见下面「本地开发」和「Docker」两节的写法),页面和 API 都不接收明文。看到「密钥: 已设置」后就可以对话。
3. **(可选)绑定微信、QQ 或 Telegram**:「设置 → 工作台 → 渠道」添加渠道,步骤见下面的「5. 接入渠道」。
4. **要放到公网**:不要直接暴露 8787 端口。按 [docs/deploy/docker.md](docs/deploy/docker.md)(Caddy 自动 HTTPS、内存配置建议、DNSPod 示例)部署,并先开启两步验证和密钥文件加密。

> 预构建镜像:`ghcr.io/codinglossy/fatcat-ai:1.1.0`(也有 `1`、`latest` 标签,amd64 / arm64)。用镜像部署时,在 `docker/.env` 里写 `FATCAT_AI_IMAGE=ghcr.io/codinglossy/fatcat-ai:1.1.0`,再执行 `docker compose -f docker/docker-compose.prod.yml pull && docker compose -f docker/docker-compose.prod.yml up -d`(见 [docs/deploy/docker.md](docs/deploy/docker.md) 的「升级」)。用上面的 `--build` 从源码构建仍然可用。

下面是本地开发的写法。需要 Node.js 24 LTS 或更高版本与 pnpm 10(`corepack enable` 即可启用)。

### 1. 本地开发启动

模型密钥只从环境变量或本地文件读取,不能在页面或 API 里填写明文。

macOS / Linux:

```bash
git clone https://github.com/CodingLossy/FatCat-AI.git
cd FatCat-AI
pnpm install
export DEEPSEEK_API_KEY='<你的密钥>'   # 示例用 DeepSeek;本地 Ollama 不需要密钥
pnpm dev
```

Windows(PowerShell):

```powershell
git clone https://github.com/CodingLossy/FatCat-AI.git
cd FatCat-AI
pnpm install
$env:DEEPSEEK_API_KEY = '<你的密钥>'
pnpm dev
```

默认数据目录是 `%USERPROFILE%\.fatcat-ai`,端口是 8787。想换的话按需设置:换数据目录用 `FATCAT_AI_DATA_DIR`,换监听地址或端口用 `FATCAT_AI_HOST`、`FATCAT_AI_PORT`,同时要设置给 Vite 代理用的 `FATCAT_AI_DEV_SERVER`(例如 `http://127.0.0.1:<端口>`)。只换数据目录时不需要设端口和 `FATCAT_AI_DEV_SERVER`。下面是全部改掉的例子:

```powershell
$env:FATCAT_AI_DATA_DIR = 'D:\fatcat-data'
$env:FATCAT_AI_PORT = '9797'
$env:FATCAT_AI_HOST = '127.0.0.1'
$env:FATCAT_AI_DEV_SERVER = 'http://127.0.0.1:9797'
pnpm dev
```

只改服务端口、不设 `FATCAT_AI_DEV_SERVER` 的话,5173 端口上的 `/api` 和 `/healthz` 仍会代理到 8787。

- 第一次运行 `pnpm dev` 会先构建依赖包(`packages/*`),所以要多等一会儿;之后只会重新构建有改动的包。
- 核心服务:<http://127.0.0.1:8787/healthz>
- Web UI:<http://127.0.0.1:5173>。按提示创建第一个账户(管理员),到「设置 → 模型与语音 → 概览与模型」添加配置档,密钥引用填 `env:DEEPSEEK_API_KEY`(本地 Ollama 留空),看到「密钥: 已设置」后就可以开始对话。
- 本地运行时核心服务默认不托管 Web UI:没有设置 `FATCAT_AI_WEB_DIR` 时,<http://127.0.0.1:8787/> 返回 404,这是正常的,`pnpm dev` 下请用 5173 端口。想让 8787 端口直接提供 Web UI(例如 `pnpm build` 后用 `pnpm --filter @fatcat-ai/server start` 运行,它会同时带上内存参数 `--max-semi-space-size=8`),先把 `FATCAT_AI_WEB_DIR` 设为 `apps/web/dist` 的绝对路径。Docker 镜像已经设置好。

不想用环境变量时,也可以把密钥写进数据目录(默认 `~/.fatcat-ai`,Windows 为 `%USERPROFILE%\.fatcat-ai`)下的 `secrets.yaml`,每行一个 `NAME: value`,配置档里引用 `file:NAME`。文件修改后立即生效,不需要重启。服务器自己写入这个文件时(例如微信登录令牌),在 Windows 上会去掉继承来的访问项,只保留当前用户的完全控制;做不到时记一条警告,文件仍会留下。

**加密密钥文件**(可选,需要你明确确认,不会自动进行):在「设置 → 密钥」点「加密密钥文件」,或停服后在 `apps/server` 目录下运行 `node dist/index.js secrets migrate [--plaintext-backups keep|encrypt|delete]`(本地开发要先在仓库根目录执行 `pnpm build`,否则 `apps/server/dist/index.js` 不存在(`pnpm dev` 不会生成它);在仓库根目录运行同样找不到文件;`secrets cleanup`、`secrets rekey` 同理;`FATCAT_AI_DATA_DIR` 决定读写哪个数据目录,没设置就是默认数据目录)。`backups/` 里原有的明文备份由 `--plaintext-backups` 决定:默认 `keep` 原样保留,所以迁移后 `backups/` 里仍有明文密钥;`encrypt` 把它们加密,`delete` 把它们删掉。服务器会先备份、把 `secrets.yaml` 加密为 `secrets.yaml.enc`(AES-256-GCM)、解密回读逐个核对,全部通过后才把明文改名为 `secrets.yaml.migrated`;迁移时会把它的权限收紧为仅当前用户(Unix 上 600;Windows 上用 icacls,尚待真机验证,失败时只给警告、文件保留);它仍含明文密钥,确认一切正常后请尽快用 `node dist/index.js secrets cleanup`(在 `apps/server` 下运行)删除它。主密钥按优先级取:环境变量 `FATCAT_MASTER_KEY`(64 位十六进制或 base64)→ `FATCAT_MASTER_KEY_FILE` 指向的文件 → 数据目录里自动生成的 `master.key`(权限 600,Windows 上只给当前用户)。前两种格式不对时启动报错,不会悄悄换成下一种。**丢失主密钥等于丢失全部密钥**(模型 key 重新填写,微信重新扫码);主密钥不进备份。拿到整个数据目录(含 `master.key`)的人仍能解密,所以公网部署请把主密钥放在环境变量或容器 secret 里。换主密钥:停服后 `node dist/index.js secrets rekey --new-key-file <文件>`(不接受命令行里直接写密钥)。没有任何密钥文件的全新安装,第一次写入密钥(例如微信登录令牌)时直接写加密文件;明文与加密文件同时存在时启动报错。

**两步验证(TOTP,可选)**:在「设置 → 安全」开启,用验证器 App(Google Authenticator、Microsoft Authenticator、1Password 等)扫码,并保存 10 个一次性恢复码(只显示一次)。开启后登录需要密码加 6 位验证码(或恢复码),开启时其他已登录的会话会被退出;已有的个人访问令牌不受影响,但开启后创建新令牌需要通过两步验证的浏览器会话。共享密钥用上面的主密钥加密后存进数据库,主密钥不可用时带验证码的登录会失败(不会被跳过);恢复码只存加盐哈希。验证码和恢复码都丢了:在服务器本机运行 `node dist/index.js auth reset-totp 用户名`(删除这个账户的 TOTP 数据并让它的会话全部退出;只有一个账户时可以省略用户名),密码仍可使用。拿到整个数据目录的人也能解开共享密钥,所以公网部署同样请把主密钥放在环境变量里。

> 本项目原名 AI-Personal。升级后服务器首次启动会把旧的 `~/.ai-personal` 自动迁到 `~/.fatcat-ai`(已有新目录时不覆盖);旧的 `AIP_*` 环境变量暂时仍可用,但会提示改用 `FATCAT_AI_*`。

### 2. Docker

```bash
docker compose -f docker/docker-compose.yml up -d --build
```

镜像同时托管 Web UI:<http://127.0.0.1:8787>。数据(含 `secrets.yaml`)在 `/data` 卷中,可以这样写入密钥,然后在配置档里引用 `file:DEEPSEEK_API_KEY`:

```bash
printf 'DEEPSEEK_API_KEY: "%s"\n' '<你的密钥>' | \
  docker compose -f docker/docker-compose.yml exec -T fatcat-ai sh -c 'umask 077; cat > /data/secrets.yaml'
```

> 从 AI-Personal 升级:compose 服务名由 `ai-personal` 改为 `fatcat-ai`,数据卷 `ai-personal-data` 不变,数据不受影响。升级前先用旧版的 compose 文件执行 `docker compose -f docker/docker-compose.yml down`,或者升级后用 `docker compose -f docker/docker-compose.yml up -d --build --remove-orphans` 启动;否则旧容器会继续运行并占着 8787 端口,新容器无法启动。

**公网部署**(内存配置建议、Caddy 自动 HTTPS、DNSPod 示例、备份与升级)见 [Docker 一键部署指南](docs/deploy/docker.md)。

默认只监听 127.0.0.1;从其他机器访问请经反向代理并启用 HTTPS。从其他机器或经过反向代理初始化时,需要启动日志里打印的一次性设置码(`docker compose -f docker/docker-compose.yml logs`)。

### 3. 用 curl 或 PowerShell 调用 API

所有功能都在版本化的 `/api/v1` 里,OpenAPI 文档在 `/api/v1/openapi.json`(需要鉴权),不开 Web UI 也能完成初始化、添加模型和流式对话。完整的 curl 与 PowerShell 示例见 [docs/deploy/api-curl.md](docs/deploy/api-curl.md)。

### 4. 命令行客户端

不需要 Web UI 也能完成初始化与对话(`pnpm build` 后在仓库根目录运行 `node apps/cli/dist/bin.js …`,下面示例中的 `fatcat-ai` 都可以这样替换):

```bash
fatcat-ai setup -u owner          # 创建第一个账户并保存个人访问令牌(~/.fatcat-ai/cli.json,权限 0600)
fatcat-ai models add --label deepseek --base-url https://api.deepseek.com/v1 --model deepseek-flash --key-ref env:DEEPSEEK_API_KEY
fatcat-ai ask "用三句话解释 AGPL 第 13 条"
fatcat-ai chat                    # 交互式聊天:/new /model /retry /exit,Ctrl+C 中断当前回复
```

Anthropic / Gemini 用 `--kind anthropic` 或 `--kind gemini`(不需要 `--base-url`)。需要审批的工具调用(如 `memory.save`)会在终端里询问,非交互时默认拒绝,除非加 `--approve-tools`。

### 5. 接入渠道

**微信**(详见[接入微信](https://codinglossy.github.io/FatCat-AI/guides/channels/)):

1. 「设置 → 工作台 → 渠道」添加一个微信渠道并启用,点「扫码登录」,用要当作助手的微信账号扫码并在手机上确认。登录令牌只写进数据目录的 `secrets.yaml`,写入前自动备份。
2. 点「生成配对码」,用你自己的微信私聊助手账号发送「绑定 123456」。之后只有你的私聊消息会进入对话。
3. 需要批准的操作回复「确认 K7」或「拒绝 K7」;`/clear` 清空当前会话(记忆保留),`/map` 浏览知识地图。
4. 登录失效时渠道显示「需要扫码登录」,重新扫码即可。

**QQ**(官方机器人,只处理私聊;详见[接入 QQ](https://codinglossy.github.io/FatCat-AI/guides/qq/)):

1. 在 QQ 开放平台创建机器人,开通单聊权限,记下 AppID 和 AppSecret。
2. 「设置 → 工作台 → 渠道」类型选「QQ」并添加,在「QQ 机器人凭据」里填入 AppID 和 AppSecret,保存后启用。
3. 和微信一样生成配对码,用你自己的 QQ 私聊机器人发送「绑定 123456」。

**Telegram**(官方 Bot API,只处理私聊;详见[接入 Telegram](https://codinglossy.github.io/FatCat-AI/guides/telegram/)):

1. 在 Telegram 里找 @BotFather,发送 `/newbot` 创建机器人,记下令牌。
2. 「设置 → 工作台 → 渠道」类型选「Telegram」并添加,粘贴令牌后点「校验并保存」,再启用。连不上 Telegram 的网络可以在同一处填 HTTP 代理。
3. 生成配对码,点「在 Telegram 中打开并绑定」,或用你自己的 Telegram 私聊机器人发送「绑定 123456」。

### 开发

`pnpm lint`、`pnpm typecheck`、`pnpm test`(Vitest)、`pnpm build` 后运行 `pnpm test:e2e`(Playwright 冒烟,首次需 `pnpm --filter @fatcat-ai/web exec playwright install chromium`)。完整约定见 [AGENTS.md](AGENTS.md),更新记录见 [CHANGELOG.md](CHANGELOG.md)。

参与开发请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 和 [行为准则](CODE_OF_CONDUCT.md)。安全问题请看 [SECURITY.md](SECURITY.md)。计划中的工作见 [路线图](ROADMAP.md),版本与兼容性规则见 [docs/release/versioning.md](docs/release/versioning.md)。

## 文档与架构

- [文档站](https://codinglossy.github.io/FatCat-AI/):快速开始、模型配置、渠道、家庭账户、插件开发、API 参考。
- [AGENTS.md](AGENTS.md):目录结构、常用命令和贡献约定。
- [开发计划](docs/plan/FatCat-AI-开发计划.md):路线图和已定决策。
- [docs/adr/](docs/adr/):设计记录(ADR)。
- 部署:[Docker 一键部署](docs/deploy/docker.md)、[桌面应用](docs/deploy/desktop.md)。
- [性能基线](docs/milestones/perf-baseline.md):各场景的耗时和内存测量结果。

## 许可证

FatCat-AI 采用双许可:

- **开源版**:[GNU AGPL-3.0](LICENSE)(`AGPL-3.0-only`)。你可以自由使用、修改和分发,包括商业用途,但如果你分发修改版或**通过网络向他人提供修改版服务**,必须以 AGPL-3.0 公开相应的完整源代码。
- **商业许可**:如果你希望在闭源产品或服务中使用、内嵌或修改 FatCat-AI 而不承担 AGPL 的开源义务,请参阅 [COMMERCIAL.md](COMMERCIAL.md) 联系作者获取商业许可。

插件 SDK(`@fatcat-ai/plugin-sdk`)与客户端 SDK(`@fatcat-ai/client`)以 [Apache-2.0](packages/plugin-sdk/LICENSE) 发布。

贡献代码前需签署 [CLA](CLA.md)(PR 中会自动提示)。「FatCat-AI」名称与 Logo 为作者商标,见 [TRADEMARKS.md](TRADEMARKS.md)。商业许可联系:x19169738916@163.com。

Copyright (C) 2026 尹绪柏 (Theodore Yin)
