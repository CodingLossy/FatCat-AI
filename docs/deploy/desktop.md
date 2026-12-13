# 桌面版安装指南

桌面版是一个小窗口加托盘图标,里面带着完整的 FatCat-AI 服务,数据全在本机。**安装包没有付费代码签名**(项目暂不购买),所以系统会提示「未知发布者」;下面写了每个系统怎么放行,以及怎么自己校验下载的文件没被改过。

> 这页的步骤在 Linux 和 Windows 11 上实际跑过(带自带的 Node,数据写入自己的目录;Windows 的安装、启动、退出、深链接已实测)。macOS **还没有在真机上验证**,托盘、开机自启和全局快捷键也还在等业主在 Windows 上手动确认。

## 1. 下载与校验

在 GitHub 的 Releases 页面下载你系统的安装包,同时下载 `SHA256SUMS` 和 `SHA256SUMS.cosign.bundle`。

1. 校验和:`sha256sum -c SHA256SUMS --ignore-missing`(macOS 用 `shasum -a 256 -c SHA256SUMS --ignore-missing`;Windows PowerShell 用 `Get-FileHash <文件> -Algorithm SHA256` 与 `SHA256SUMS` 里的值对比)。
2. 签名(可选,需要安装 [cosign](https://github.com/sigstore/cosign)):

```sh
cosign verify-blob --bundle SHA256SUMS.cosign.bundle \
  --certificate-identity-regexp '^https://github.com/CodingLossy/FatCat-AI/\.github/workflows/desktop-release\.yml@' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  SHA256SUMS
```

签名证明校验和文件确实由本仓库的发布工作流生成。

## 2. 安装

- **Windows**(`.msi` 或 `.exe`):双击运行。出现 SmartScreen 蓝色提示时点「更多信息」→「仍要运行」。
- **macOS**(`.dmg`):把应用拖进「应用程序」。第一次打开请**右键 → 打开**;如果仍被拦截,在终端执行 `xattr -dr com.apple.quarantine /Applications/FatCat-AI.app` 后再打开。
- **Linux**:`.deb` 用 `sudo apt install ./FatCat-AI_*.deb`;`.rpm` 用 `sudo rpm -i`;`.AppImage` 先 `chmod +x` 再运行。

## 3. 使用

- 第一次打开会像网页版一样让你创建账户(本机窗口不需要设置码)。
- 关闭窗口只是收到托盘,程序继续运行;托盘菜单可以「显示」「开机自启」「退出」。「退出」会让内置服务一起正常关闭。
- 全局快捷键 `Ctrl+Shift+Space` 唤起窗口并聚焦输入框(被别的程序占用时不生效)。
- 链接 `fatcat-ai://chat/<会话 id>` 打开会话,`fatcat-ai://ask?text=...` 只把文字填进输入框,**不会自动发送**;其他链接一律忽略。
- 知识地图有「粒子球」视图;记忆页有「记忆地图」。
- 内置浏览器面板(在「设置 → 工具插件 → 浏览器」打开「允许助手使用内置浏览器」之后可用):助手能打开 https 网页、读文字、截图。**仅 Windows**:助手还能读出页面上的按钮和输入框,并点击、填写、提交表单;每一步都会弹出审批,不能「记住」,一次对话最多 8 次;密码、银行卡、验证码这类字段永远不会让助手填。助手操作时面板上方会显示提示条。
- 系统通知:窗口不在前台时,有操作等你批准、助手回复好了或运行失败会弹出系统通知(不显示对话内容)。在「设置 → 工作台 → 通用 → 系统通知」关闭,只对这台电脑生效。
- 自动更新:启动 30 秒后检查一次 GitHub Releases 上的新版本,发现新版本会先问你,同意才下载安装;安装时 FatCat-AI 会先关闭,数据不受影响。更新包必须带项目私钥的签名,签名不对不会安装。托盘菜单里可以「检查更新」,也可以关掉「自动检查更新」(关掉后不会联网检查)。1.0.0 没有这个功能;1.1.0 信任的签名密钥已经作废(见 ADR 0044「更换更新签名密钥」),也收不到自动更新。所以 1.0.0 和 1.1.0 都要先手动装一次 1.1.0 之后的下一版,之后才会自动更新。

## 4. 数据在哪里

桌面版用自己的数据目录,与命令行 / Docker 版的 `~/.fatcat-ai` **分开**:

| 系统    | 位置                                              |
| ------- | ------------------------------------------------- |
| Windows | `%APPDATA%\ai.fatcat.desktop`                     |
| macOS   | `~/Library/Application Support/ai.fatcat.desktop` |
| Linux   | `~/.local/share/ai.fatcat.desktop`                |

Windows 上网页组件(WebView2)的缓存在 `%LOCALAPPDATA%\ai.fatcat.desktop`。卸载程序**不会**删除这两个目录。核心服务的输出写在数据目录下的 `logs\sidecar.log`(每次启动覆盖,只在本机);启动失败时窗口会弹出错误框并给出这个路径。管理员可以在「设置 → 系统设置 → 备份与迁移」里看到完整备份(在数据目录的 `backups\full`,每天自动做一份)并立即备份;主密钥 `master.key` 不在备份里,请另外保管。恢复目前要先退出桌面版,再用源码构建的服务器命令:`FATCAT_AI_DATA_DIR=<上表的数据目录> node apps/server/dist/index.js backup restore <备份目录>`(托盘菜单里的恢复以后加)。要「导入已有数据」也可以这样做。

## 5. 目前没有的

文件拖拽、连接远程服务器的模式、API Key 存系统钥匙串。
