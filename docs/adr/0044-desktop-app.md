# ADR 0044 · 桌面应用(M10)

- 状态:已实施(2026-12-09 核对计划时确认实现已合并到 `main`;自动更新、系统通知、文件拖拽、远程模式未做,见 `docs/milestones/M10-self-check.md` 第二节与 `ROADMAP.md`「以后」)。原状态:提议(M10 方案,待业主审阅;未开始写代码)
- 日期:2026-11-18
- 相关:开发计划 M10 一节、4.1.1 知识地图;ADR 0001(技术栈)、ADR 0003(条目索引)、ADR 0004(API 约定)、ADR 0026(密钥加密)、ADR 0030(API v1 冻结)、ADR 0043(i18n)、`docs/milestones/M10-plan.md`

## 背景

开发计划把桌面应用定为「API v1 的一个客户端 + 可选内嵌核心」:Tauri v2 壳加载 `apps/web` 的构建产物,核心服务器作为 sidecar 随壳启动。现状:

- 服务器是 `tsc` 编译出的 ESM(`apps/server/dist/index.js`)加 `node_modules` 里的工作区依赖,运行在 Node 24;其中 `better-sqlite3` 是原生模块。**没有**单文件产物。
- Web UI 是 Vite 构建的静态文件,服务器用 `FATCAT_AI_WEB_DIR` 托管;认证是 Cookie 会话 + CSRF,也支持个人访问令牌(`Authorization: Bearer`)。
- `packages/ui` 里已有 `VoiceOrb`(Three.js 之外的纯逻辑 + 渲染)与 `CategoryBrowser` 的逻辑层。
- `apps/desktop` 只有占位 README。云容器里没有图形界面,**桌面壳在这里只能编译、不能点**。

## 决定

### 1. 壳与核心的关系

壳只做进程守护、端口协商、窗口与原生能力;所有业务都经 `/api/v1`。壳启动 sidecar 时:

- 监听 `127.0.0.1` 的**随机端口**(不用固定的 8787,避免和开发中的服务器冲突),数据目录默认 `app_data_dir`(与命令行 / Docker 的 `~/.fatcat-ai` 分开,避免两个核心写同一个库;「使用已有数据目录」放设置里并提示备份)。
- 窗口加载 `http://127.0.0.1:<端口>/`,即让服务器托管 Web 构建产物(与现在 Docker 里一样)。这样 Cookie / CSRF / SSE / WebSocket 的行为与浏览器完全一致,Web UI 不需要为桌面写第二套请求层。
- **登录**:壳生成一次性的随机启动令牌,经环境变量交给 sidecar;sidecar 只对 `127.0.0.1` 提供 `POST /api/v1/auth/desktop-session`(带启动令牌、用后即失效、有效期 60 秒),成功后给出主人账户的会话 Cookie。没有主人账户时走正常的首次设置流程。这是**安全相关的新入口**,需要业主批准(见问题 2),并带越权用例:错误令牌、重放、非回环来源、过期都必须被拒。
- 壳退出(含崩溃)时 sidecar 必须退出:壳持有子进程句柄并在退出钩子里终止;sidecar 自己监视父进程管道,管道关闭就退出(防止残留进程,验收项)。

### 2. sidecar 怎么打包(先量再定)

计划写的是「Node SEA 产物;备选:附带 node 二进制 + bundle.mjs」。`better-sqlite3` 是原生模块,SEA 不能直接内嵌 `.node` 文件,所以**推荐备选方案**:

- 用 esbuild(MIT,已在依赖树里)把 `apps/server` 及工作区包打成一个 `server.mjs`,`better-sqlite3` 的预编译 `.node` 与官方 `node` 二进制作为 Tauri 资源一起放进安装包。
- 体积是验收项(三平台安装包 ≤ 80 MB)。Node 24 二进制压缩后约 30 MB(未实测),加上 Tauri 壳、Web 产物和原生模块,预计在 50–65 MB,**但这是估计,第一个 PR 先做可行性验证并把实测数字写进 ADR,超过预算就改 SEA 或裁剪**。
- 冷启动 < 3 s 也在第一个 PR 里量(sidecar 启动到 `/healthz` 返回)。

**第一个 PR 的实测(Linux x64,Node 22,开发容器)**:

- esbuild 单文件:`server.mjs` 约 1.3 MB(压缩),另有 `mail-worker.mjs`、`docs-worker.mjs` 各约 2–3 MB(它们是子进程 / Worker 入口,不能并进主文件)和插件预加载 `preload.js` 5 KB;`better-sqlite3` 只带 `lib` 和当前平台的 prebuild。整个 sidecar 目录(不含 node)约 8 MB。
- 启动到 `/healthz` 返回约 240 ms,空闲 RSS 约 95 MB。
- `node` 二进制 123.5 MB,gzip 后 42.6 MB,xz 后 29.0 MB;所以 node 用 xz 压缩进安装包,安装包预计在预算内,最终数字由第六个 PR 的 CI 量。
- 三处子进程入口(邮件 worker、文档解析 Worker、插件预加载)在打包布局里按并列文件名查找(`mail-worker.mjs`、`docs-worker.mjs`、`preload.js`),原有构建布局不变。
- 壳退出后的清理:`FATCAT_AI_EXIT_WITH_PARENT=1` 时核心监听 stdin 关闭并走正常关闭流程(`apps/desktop/scripts/check-sidecar.mjs` 验证)。

### 3. 原生能力

系统托盘(关窗驻留)、全局快捷键唤起「快速提问」小窗、开机自启、系统通知、文件拖拽(只传路径给对话,文件工具仍受授权目录限制)、深链接 `fatcat-ai://`、「本地模式 ⇄ 连接远程服务器」切换(远程模式不启动 sidecar,窗口指向用户填的 HTTPS 地址,登录走普通登录页)。使用 Tauri 官方插件(MIT / Apache-2.0)。

**第三个 PR 的范围(其余推迟)**:全局快捷键 `Ctrl+Shift+Space`(唤起主窗口并聚焦输入框;被占用则静默跳过)、托盘里的「开机自启」开关、深链接 `fatcat-ai://chat/<id>` 与 `fatcat-ai://ask?text=...`、单实例。窗口加载的是 `http://127.0.0.1` 上的普通网页,**不授予它任何 Tauri IPC 权限**(没有 capability 文件),所以系统通知、文件拖拽和「本地 / 远程模式切换」需要网页与壳之间的桥,也就需要单独设计权限边界,留到后续 PR 并先发方案;快速提问小窗本 PR 先用「唤起主窗口并聚焦」代替。

深链接只接受一组白名单动作(打开会话、快速提问并预填文本),**预填文本不自动发送**,避免网页或别的程序通过链接让助手执行操作。

### 4. API Key 存系统钥匙串(需业主决定)

计划列了「API Key 存系统钥匙串」。现在密钥引用只有 `env:` 和 `file:` 两种(ADR 0026,M1 决定「密钥只以引用出现」)。接入钥匙串意味着新增 `keychain:NAME` 引用形式,是**密钥格式变更**,按约定必须业主先决定。推荐:本里程碑**不做**,先用已有的加密 `secrets.yaml`(桌面首次启动自动生成主密钥并存在应用数据目录的受限文件里,与 Docker 方案一致);钥匙串作为后续单独的 ADR。

### 5. 知识地图粒子球 `KnowledgeSphere`

放在 `packages/ui`,只用 `/api/v1/items/*`:

> **实现决定(第四个 PR)**:不引入 Three.js,与 VoiceOrb 一样用 Canvas 2D 自己投影绘制。原因:一次只画「当前分类的子项」,点数就是该分类的子项数,Canvas 2D 足够;不新增依赖和体积,也没有许可证与 WebGL 兼容性问题。无头 Chromium(软件渲染)实测 1 万点:布局加首帧 16.7 ms,单帧中位数 2.4 ms、p95 4.0 ms;CI 门槛放宽到单帧 33 ms、切层 600 ms。真实 GPU 下的 60 fps 与手感由业主确认。若以后需要百万级点或光照,再换 WebGL。

- 顶层类别簇 → 点击展开子类别 → 递归到内容条目(打开 / 问 AI);面包屑、返回、键盘导航、与树形视图一键切换;`subtree?depth=2` 预取。
- 无 WebGL 或「减少动态效果」时自动用树形视图(`CategoryBrowser`),不是报错。
- 性能验收(切层 ≤ 600 ms,1 万条目 60 fps)用一个合成数据集 + Playwright 的 headless 渲染量帧时间;**真实 GPU 上的 60 fps 只能在业主的机器上确认**。
- Web UI 同步获得该组件(桌面优先打磨)。逻辑层(布局、下钻状态、键盘导航)是纯函数并带单测。

### 6. 记忆与会话可视化

按《记忆模块补充设计》第 7、9 节:记忆簇按类型着色、亮度表示置信度与分层、冲突描边;会话地图 2D 画布(fork 关系、点击定位到消息、与知识地图互跳)。数据来自现有 `/memory` 与 `/sessions` API,不新增端点;如果缺字段(比如 fork 关系)先写 ADR 再增量加。

**实现(第五个 PR)**:与粒子球一样用 Canvas 2D,布局与命中测试是 `packages/ui/src/map-viz` 里的纯函数。记忆簇按 `memType` 分簇着色,亮度 = 置信度 × 分层(active 1、cold 0.7、archive 0.45;钉住的至少 0.8;已更替 / 撤回 / 过期很淡),`status` 为 conflicted 或在未处理冲突里的记忆红色描边,点击定位到下面的记忆卡片。会话地图是新页面 `/session-map`,只画有 `forkedFromSessionId` 关系的会话(其余只显示个数);选中后可打开会话、定位到分叉点消息(`/s/<id>?m=<消息 id>`,滚动并短暂高亮)、在知识地图里定位该会话条目(`/items?session=<id>`)。**已知缺口**:目前应用里还没有创建分叉的入口(只有数据字段),所以真实数据里会话地图暂时是空状态;创建分叉另做一个 PR,先写方案。分叉点消息只在它已加载的消息页内才能定位。

### 7. 安装包、更新与发布

- 三平台安装包(Windows MSI / NSIS、macOS dmg、Linux AppImage / deb / rpm)在 CI 的三个系统 runner 上构建。**不买付费代码签名**:macOS ad-hoc 签名、Windows 不签,安装说明写「右键 → 打开」/ `xattr -dr com.apple.quarantine` / SmartScreen「仍要运行」(进文档站)。
- 发布页提供 SHA-256 校验和与 cosign 签名。
- Tauri updater 的更新签名需要一对密钥:**私钥只能由业主在本机生成并只留在本机,不进仓库、不进 GitHub Secrets,C 不接触也不写进任何文件**;公钥写进配置。CI 只出未签名产物,业主在本机用 `tauri signer sign` 签名后再上传到 Release;`pnpm check:workflow-secrets` 在 CI 里保证工作流不引用 `*PRIVATE_KEY*` secret。更新源是 GitHub Releases;用户可在设置里关闭更新检查(与「无遥测」一致,检查只访问 GitHub Releases)。
- Rust 依赖也要过许可证白名单:CI 加 `cargo deny`(与 `check:licenses` 同一份白名单),并检查没有遥测 crate。

**第六个 PR 的实现与实测**:`desktop-release.yml` 在三个系统上构建(Tauri 打包,资源是 sidecar 目录和固定版本的 Node),`check-installers.mjs` 逐个检查 ≤ 80 MB 并写 SHA-256,汇总后用 cosign 无密钥签名校验和文件;只在手动触发或 `desktop-v*` 标签时运行。Node 版本和各平台 SHA-256 固定在 `apps/desktop/node-runtime.json`(校验和不来自下载源)。Linux 实测:`.deb` 52.2 MB,解包后在没有 node 的 PATH 下运行,用自带的 Node、写入 `~/.local/share/ai.fatcat.desktop`,壳被杀后 sidecar 退出。updater 不在本 PR(需要业主生成的密钥)。

**首次手动发布(run 44464597415)后的修正**:

- Windows:`CREATE_NO_WINDOW` 只是不显示窗口,系统仍会给 `node.exe` 配一个隐藏的 `conhost.exe` 子进程,`check-windows-install.mjs` 因此报「sidecar owns a console window」。改用 `DETACHED_PROCESS`,sidecar 完全没有控制台;核心自己再启动的子进程(邮件 worker)补上 `windowsHide: true`,否则没有控制台的父进程下它们会各弹一个黑窗(MCP、图标等其他子进程原来就带了 `windowsHide`)。
- Linux AppImage 126.9 MB(deb / rpm 52.4 MB):AppImage 自带 WebKitGTK 及其依赖库,deb / rpm 用系统库,所以体积差是结构性的,砍不掉。先把 AppImage 的压缩从 gzip 换成 xz(`LDAI_COMP=xz`);仍然只有 AppImage 单独放宽到 100 MB,其他格式保持 80 MB。100 MB 是临时上限:重跑 Desktop release 看到 xz 后的真实体积后,再收紧到「实测值 + 少量余量」。

**第二次手动发布(run 44475609731)后的修正**:

- Windows:安装、启动、`/healthz` 200、sidecar 无控制台都已通过;失败在最后一步「壳被杀后 sidecar 是否退出」。`Get-Process -Id <pid> -ErrorAction SilentlyContinue` 在进程已经不存在时 PowerShell 返回非零,脚本用 `execFileSync` 调用,把这当成了异常。改为不看退出码:查不到进程 = 已退出 = 通过;15 秒后仍查得到才失败,并打印进程名和 PID。判断逻辑是 `release-lib.mjs` 里的纯函数 `processState`,有单测。
- Linux AppImage:加了 `LDAI_COMP=xz` 后 `failed to run linuxdeploy`(deb / rpm 正常,上一次不带 xz 时 AppImage 能打出来)。在分支上带 `--verbose` 重跑(run 44478386364)确认了根因:`LDAI_COMP` 原样转成 `appimagetool --comp`,而 appimagetool 自带的 mksquashfs 只编译了 zstd,日志是 `mksquashfs: Compressor "xz" is not supported! Compressors available: zstd (default)`。也就是说 AppImage 本来就用 zstd(不是 gzip),xz 在这套工具链里不可用。结论:去掉 `LDAI_COMP`;Linux 构建保留 `tauri build --verbose`,以后再失败时日志里直接有 linuxdeploy / appimagetool 的输出。
- AppImage 体积:压缩回到默认 zstd,体积就是上次实测的 126.9 MB。差额来自 AppImage 必须自带的 WebKitGTK 及其依赖(结构性,见上),在不删库、不换 runtime 的前提下没有安全的办法压到 100 MB 以下。因此 **只给 AppImage 放宽到 140 MB**(实测 + 约 10% 余量),Windows / macOS / deb / rpm 仍是 80 MB。需要更小的 Linux 安装包时用 deb / rpm。

### 8. 不做的事

不做付费签名与公证;不做移动端(M11);不做自带的自动登录以外的账号体系;不在壳里加遥测或崩溃上报;不把核心嵌进壳的进程(保持 sidecar,崩溃互不影响)。

## 拆分

见 `docs/milestones/M10-plan.md`:六个 PR,第一个只做打包与体积 / 冷启动的可行性验证。

## 验收对照(开发计划 M10)

| 验收项                                                     | 怎么验                                                         |
| ---------------------------------------------------------- | -------------------------------------------------------------- |
| 三平台安装包 ≤ 80 MB                                       | CI 的构建产物体积检查;超限即失败                               |
| 冷启动到可对话 < 3 s                                       | sidecar 就绪时间在 CI 里量(Linux),Windows / macOS 由业主实测   |
| 关窗驻留托盘,sidecar 随壳退出无残留进程                    | 自动化测试覆盖「壳崩溃后 sidecar 退出」;三平台托盘行为业主实测 |
| 粒子球 ≥ 4 层下钻并「问 AI」,切层 ≤ 600 ms,1 万条目 60 fps | 合成数据集 + headless 量帧;真实 GPU 业主实测                   |
| 无 WebGL / 减少动态效果自动用树形视图                      | 单测 + Playwright(关闭 WebGL)                                  |
| 未签名安装包的安装说明经三平台实测                         | 业主在三个系统上实测后确认                                     |

## 补充:系统通知(`feat/desktop-notifications`,2026-12-09)

业主 2026-12-09 要求把推迟的项补完。第 3 节把系统通知推迟,原因是需要网页与壳之间的桥并单独设计权限边界。M12 的内置浏览器面板(ADR 0046 第 3.4、14 节)已经建好了这座桥:`capabilities/main.json` 只给 `main` webview、只认 `http://127.0.0.1:*` 来源,每个命令再用 `ensure_app_caller` 核对调用方是主窗口里核心的回环来源。通知沿用同一边界,不引入新的权限面。

**壳(Rust)。** 新命令 `desktop_notify { kind, detail? }`,只接受主窗口里本应用界面的调用:

- `kind` 只能是 `approval`(有操作等你批准)、`finished`(回复好了)、`failed`(运行失败);标题和正文由壳按固定文字生成(中文 / 英文跟随界面传来的 `lang`,只认 `zh` / `en`),**不显示模型或网页写的任何内容**,避免锁屏上泄露对话,也避免页面借通知钓鱼。`detail` 只给 `approval` 用,是工具名(`^[a-z][a-z0-9_.-]{0,63}$`,不合规就省略)。
- 限流:同一 `kind` 两次通知至少间隔 5 秒,超出的静默丢弃(不排队)。
- 用 Tauri 官方插件 `tauri-plugin-notification`(MIT / Apache-2.0)的 **Rust 接口**发通知;不给网页授予插件自己的 JS 权限(`notification:default` 之类),网页只能调用上面这一个命令。
- 点击通知:Tauri 桌面端的通知插件目前不回报点击事件,所以点击后是否切回窗口取决于系统(Windows 一般会激活应用)。不另做。

**界面(Web)。** 只在桌面壳里(`shellInvoke()` 不为空)生效:

- 复用浏览器会话已经建立的事件连接(`useBrowserShell`),不再开第二条 WebSocket。
- 窗口不在前台(`document.visibilityState !== 'visible'` 或 `!document.hasFocus()`)时才通知:`approval-required` → `approval`(带工具名);`run-finished` 且 `reason === 'stop'` → `finished`;`run-failed` → `failed`。同一次运行同一种通知只发一次。
- 开关在「设置 → 工作台 → 通用」(只在桌面版显示),存在本机 `localStorage`(`fatcat.desktopNotifications`),**默认开**:通知只在本机显示、不含对话内容,与网页版的推送(ADR 0045,默认关、要服务器保存订阅)不同。

**不做。** 通知里的操作按钮(批准 / 拒绝)——审批必须在应用里看完整内容再决定(ADR 0010);声音和角标;网页版的浏览器通知(网页版走 ADR 0045 的 Web Push)。

**自动更新仍未做。** 第 7 节:更新签名私钥只能由业主在本机生成(`pnpm tauri signer generate`),C 不接触私钥。业主给出公钥后再开 PR:`tauri.conf.json` 写公钥与 GitHub Releases 更新源、设置里的「检查更新」开关(默认开,只访问 GitHub Releases)、发布流程里业主本机签名的步骤。

**未验证。** Windows / macOS / Linux 真机上通知是否显示、文字与图标、点击行为、勿扰模式。

## 补充:自动更新(`feat/desktop-updater`,2026-12-09)

业主 2026-12-09 在本机用 `tauri signer generate` 生成了更新签名密钥,把公钥(minisign,密钥编号 `DFF6A2C61F5BA391`)交给 C;私钥只在业主本机。实现照第 7 节:

**签名与发布。** `tauri.conf.json` 写入公钥与更新源 `https://github.com/CodingLossy/FatCat-AI/releases/latest/download/latest.json`。CI **不签名**,也不开 `createUpdaterArtifacts`(开了没有私钥就会构建失败);发布流程只在 macOS 上把 `.app` 打成 `FatCat-AI_<版本>_<架构>.app.tar.gz`,Windows 直接用 NSIS 安装器(`*-setup.exe`,`installMode: passive`),Linux 直接用 AppImage。业主在本机用 `apps/desktop/scripts/sign-update.mjs` 对这几个文件运行 `tauri signer sign`(终端里输入密钥密码,不出现在命令行参数里),生成 `.sig` 与 `latest.json`,上传到草稿 Release 后再发布。`latest.json` 的内容由 `release-lib.mjs` 的纯函数生成并有单测:每个平台只能一个文件、签名不能为空、至少一个平台,否则报错不写。步骤写在 `docs/release/image-tags.md` 第 6 步。`check:workflow-secrets` 继续保证工作流不引用私钥。

**壳的行为。** 用 `tauri-plugin-updater`(Apache-2.0 OR MIT)的 Rust 接口,不给网页任何更新相关的权限:

- 启动 30 秒后检查一次;托盘菜单新增「检查更新」(手动,结果无论有无都弹窗告知)和「自动检查更新」开关(默认开,存在应用配置目录的 `updates.json`;关掉后启动时不联网)。自动检查失败(离线等)不打扰用户。
- 发现新版本只弹窗询问「安装 / 以后再说」,同意才下载;签名由插件按公钥校验,不对就不装。
- 安装前先正常停掉核心服务(`on_before_exit`;Windows 上安装器启动后进程直接退出),数据目录不动;macOS / Linux 安装完重启应用。
- 只认「最新的正式 Release」:草稿和预发布不会被用户拿到。

**风险与对策。** 私钥丢失:用户无法再自动更新,只能换新密钥对、发一个需要手动安装一次的版本。私钥泄露:攻击者还需要能往本仓库的 Release 上传文件才能推送恶意更新;发现后立即换钥并发版。1.0.0 没有更新器,第一次需要手动安装 1.1。(2026-12-10 修订:私钥密码丢失,已按下面「更换更新签名密钥」处理。)

**未验证。** 真机上的检查、下载、签名校验、Windows passive 安装与 macOS / Linux 重启;交叉编译 Windows 目标在容器里因 `ring` 需要 MSVC 工具链没能做 `cargo check`(代码没有平台分支,Linux 上编译与测试通过)。

## 补充:更换更新签名密钥(`fix/update-key-rotation`,2026-12-10)

**原因。** 1.1.0 合并并打 tag 后,业主在签名这一步发现密钥编号 `DFF6A2C61F5BA391` 那把私钥的密码已经想不起来,私钥无法再使用。这正是上面「风险与对策」里的「私钥丢失」。

**处理(业主 2026-12-10 选定)。**

- 1.1.0 不签名直接发布:Release `v1.1.0` 没有 `.sig` 和 `latest.json`。1.0.0 和 1.1.0 的桌面版都要手动安装一次。
- 业主在本机用 `tauri signer generate` 生成新的密钥对(新文件,不覆盖旧文件),密码存进密码管理器;C 只拿到公钥,写进 `tauri.conf.json` 的 `updater.pubkey`。新密钥编号 `391505764011FB05`,私钥在业主本机 `%USERPROFILE%\.tauri\fatcat-ai-update-2.key`(只记位置)。私钥规则不变:不进仓库、不进 GitHub Secrets。
- 1.1.0 之后的下一版用新私钥签名。1.1.0 内置的是旧公钥,校验不了新签名,所以这一版同样需要手动安装一次;从这一版起自动更新才生效。
- 更新源、托盘菜单、签名脚本和发布步骤都不变。CHANGELOG 的 1.1.0「Upgrading」、README、桌面版文档改为不再承诺「从 1.1.0 起自动更新」。

**以后避免。** 生成密钥时立刻把密码存进密码管理器,并把私钥文件备份到另一个只有业主能访问的地方(如加密的 U 盘)。发版前先用 `sign-update.mjs` 试签一次,确认密码还记得。
