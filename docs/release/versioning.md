# Versioning and compatibility (版本与兼容性策略)

[中文版见下方](#中文)

Design record: [ADR 0058](../adr/0058-governance.md).

## English

### One version number

FatCat-AI has one product version and follows [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html). The
workspace packages, the OpenAPI `info.version`, the Docker image tag and the desktop app all use the same number (CI
checks this with `scripts/check-version.mjs`). Desktop releases are tagged `desktop-vX.Y.Z`, everything else `vX.Y.Z`.

Milestone names in the development plan, such as "M13" or "2.0 multi-user", are planning labels, not version numbers.
The multi-user accounts shipped in 1.0.0.

### What is covered by the compatibility promise

Within one major version (for example all of 1.x) these only change in backward-compatible ways. Removing something
or changing what it means waits for the next major version.

1. The HTTP API under `/api/v1` and WebSocket protocol v1 ([ADR 0030](../adr/0030-api-v1-freeze.md)). New endpoints,
   optional fields, event types and error codes can be added. Breaking changes go to `/api/v2`.
2. Plugins: the `plugin.json` manifest, the public exports of `@fatcat-ai/plugin-sdk` and the `fatcat/*` MCP messages.
   A plugin that declares `"engines": { "fatcat": ">=1.0.0 <2.0.0" }` installs on every 1.x release.
3. The Skills package format ([ADR 0048](../adr/0048-skills.md)).
4. The configuration export file (`version: 1`, [ADR 0056](../adr/0056-backup-and-config-transfer.md)): any 1.x
   release imports a file exported by an earlier 1.x release.
5. Command-line interfaces: the server's offline commands (`backup`, `auth`, `secrets`) and the public exports of
   `@fatcat-ai/client`.
6. The names and meaning of `FATCAT_AI_*` environment variables.
7. The data directory: upgrading migrates it automatically and takes a pre-upgrade backup first. **Downgrading is not
   supported**: to go back, stop the server and restore the pre-upgrade full backup (`backup restore`).

Not covered: the Web UI layout, wording and shortcuts; internal packages not listed above; log format; performance
numbers; database tables (use the API).

### How the number moves

| Change                                                                    | Version |
| ------------------------------------------------------------------------- | ------- |
| Breaks anything in the list above                                         | Major   |
| New features, new optional fields, new database migrations (forward-only) | Minor   |
| Bug and security fixes only                                               | Patch   |

### Deprecation

Before something covered above is removed, a minor release marks it under "Deprecated" in the CHANGELOG and in the docs,
with what to use instead. It stays until the next major version.

### Support

Only the latest minor release gets bug and security fixes (see [SECURITY.md](../../SECURITY.md)). There is no fixed
release schedule.

## 中文

### 一个版本号

FatCat-AI 只有一个产品版本号,遵循 [语义化版本 2.0.0](https://semver.org/lang/zh-CN/)。工作区各包、OpenAPI `info.version`、Docker
镜像标签和桌面版用同一个号(CI 用 `scripts/check-version.mjs` 检查)。桌面版的 tag 是 `desktop-vX.Y.Z`,其余是 `vX.Y.Z`。

开发计划里的里程碑名(如「M13」「2.0 多用户」)只是计划标签,不是版本号。多用户账户已随 1.0.0 发布。

### 兼容承诺覆盖什么

同一个主版本内(例如整个 1.x),下面这些只做向后兼容的修改;删除或改变含义要等下一个主版本。

1. `/api/v1` HTTP 接口与 WebSocket 协议 v1([ADR 0030](../adr/0030-api-v1-freeze.md))。可以新增接口、可选字段、事件类型和错误码;破坏性修改走
   `/api/v2`。
2. 插件:`plugin.json` 清单、`@fatcat-ai/plugin-sdk` 的公开导出、`fatcat/*` MCP 消息。声明 `"engines": { "fatcat": ">=1.0.0 <2.0.0" }`
   的插件在所有 1.x 版本上都能安装。
3. Skills 包格式([ADR 0048](../adr/0048-skills.md))。
4. 配置导出文件(`version: 1`,[ADR 0056](../adr/0056-backup-and-config-transfer.md)):任何 1.x 版本都能导入更早的 1.x 导出的文件。
5. 命令行:服务端离线命令(`backup`、`auth`、`secrets`)和 `@fatcat-ai/client` 的公开导出。
6. `FATCAT_AI_*` 环境变量的名字和含义。
7. 数据目录:升级时自动迁移,迁移前先做升级前备份。**不支持降级**:要回到旧版本,停掉服务后用 `backup restore` 恢复升级前的完整备份。

不覆盖:Web UI 的布局、文字和快捷键;上面没列出的内部包;日志格式;性能数值;数据库表结构(请用 API)。

### 版本号怎么变

| 改动                                         | 版本     |
| -------------------------------------------- | -------- |
| 破坏上面列表里的任何一项                     | 主版本   |
| 新功能、新的可选字段、新的数据库迁移(只向前) | 次版本   |
| 只修缺陷和安全问题                           | 修订版本 |

### 弃用

上面列出的东西在删除之前,会先在某个次版本的 CHANGELOG「Deprecated」和文档里标出,并写明替代做法,一直保留到下一个主版本。

### 支持期

只有最新的次版本接收缺陷与安全修复(见 [SECURITY.md](../../SECURITY.md))。发布没有固定周期。
