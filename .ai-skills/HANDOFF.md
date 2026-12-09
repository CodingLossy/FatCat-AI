# AI Skill 安装与加载架构 · 交接说明

安装阶段(2026-12-07 10:05 北京时间)。本阶段只做安装、登记、加载器和门禁,**没有读取任何 Skill 规则正文,没有做任何 UI 设计**。

## 1. 安装结果

| Skill         | 来源                              | 固定 commit                              | 许可证 | 复制文件数 | 角色                      | enabled | stage     |
| ------------- | --------------------------------- | ---------------------------------------- | ------ | ---------- | ------------------------- | ------- | --------- |
| taste-skill   | github.com/Leonxlnx/taste-skill   | 952435f63acece7d2fcb4b4d3c1786c1c43603e0 | MIT    | 1632       | UI 设计主干候选           | false   | ui_design |
| nicedesign    | github.com/bo-516/NiceDesign      | f971b25a3089d3c1f5a4cc4467d459fb1fde9466 | MIT    | 36         | 按痛点启用的模块(10 个)   | false   | ui_design |
| garden-skills | github.com/ConardLi/garden-skills | f2d7adeaf53dcce3d0eb19cbffe8c04f4c636c2a | MIT    | 419        | 风格配方参考库,只登记索引 | false   | ui_design |

- 失败项:无。`windy341524-glitch/garden-skills` 按要求没有登记。
- 复制范围:taste-skill 只复制 `skills/taste-skill/`;nicedesign 和 garden-skills 只复制 `skills/`;三者都附上游根 `LICENSE`(存为 `LICENSE.upstream`)。没有复制 `install.sh`、`dist/`、`website/`、`demo/`、`scripts/`、插件清单。
- 许可证:各仓库根 LICENSE 都是 MIT。2026-12-09 补查子目录:在固定 commit 重新拉取后,三份复制件的全部文件与 `manifest.json` 的 sha256 一致;没有任何子 Skill 带单独的 LICENSE 文件,Skill 正文与脚本都按根 MIT。**例外是 taste-skill 的 `assets/`**:里面的图标与照片各自登记了来源许可(图标 CC0-1.0 / ISC / MIT,其中很多是品牌商标;照片 Unsplash License、CC0、CC BY 2.0–4.0、CC BY-SA 2.0–4.0),不属于 MIT。这些文件只在被忽略的 `vendor/` 里,仓库与产品里没有(按文件哈希比对过);以后不要把 `assets/` 里的素材复制进产品。garden-skills 的 motion-showreel 运行时可下载 CC BY 3.0 的钢琴采样(没有复制进来,用到要署名)。
- 仓库里的脚本(`.sh/.py/.mjs/.js`)只是被复制,**没有读取内容,也没有执行**。没有做过脚本静态扫描。
- 复制方式:本机虚拟机不能访问 GitHub,所以在云端会话里浅克隆、打成压缩包,传到 `.ai-skills/_incoming/` 后解压到 `vendor/`,再用 sha256 逐文件对账(全部一致,无符号链接)。

## 2. 文件位置

```
.ai-skills/
  registry.yaml    元数据登记(启动时唯一读取的文件)
  manifest.json    每个 vendor 文件的 sha256 清单(进 git,用于核对 vendor 完整性)
  loader.mjs       加载器 + 门禁(零依赖)
  loader.test.mjs  门禁与"未加载"测试
  HANDOFF.md       本文件
  vendor/          三个 Skill 的复制件(被 .gitignore 忽略,不进 git)
  _incoming/       传输用压缩包(被 .gitignore 忽略,可删除)
  audit.log        加载尝试的审计日志(被 .gitignore 忽略,首次加载尝试后才会出现)
```

registry 路径:`.ai-skills/registry.yaml`。`install_path` 相对于 `.ai-skills/`。

## 3. 门禁

读取 vendor 下任何文件,必须同时满足:

1. 环境变量 `UI_DESIGN_APPROVED=true` 且 `AI_SKILL_STAGE=ui_design`
2. registry 中该 Skill 的 `stage` 等于当前 `AI_SKILL_STAGE`
3. 该 Skill 和该模块都是 `enabled: true`
4. 模块路径没有逃出 `install_path`(含符号链接)
5. 文件 sha256 与 registry 记录一致

任何一条不满足都会拒绝,并在 `audit.log` 写一行 JSON。加载器只返回文件文本,不执行任何东西。

开启门禁(仅在你批准进入 UI 设计阶段后):

```powershell
# PowerShell
$env:UI_DESIGN_APPROVED = 'true'
$env:AI_SKILL_STAGE = 'ui_design'
```

```bash
# bash
export UI_DESIGN_APPROVED=true AI_SKILL_STAGE=ui_design
```

关闭门禁:删除这两个变量(或关闭终端)。

## 4. 各 Skill 的启用方式

默认全部 `enabled: false`。启用需要两步:在 `registry.yaml` 里把要用的 Skill 和具体模块改成 `enabled: true`,再开启门禁。

- **taste-skill**:UI 设计主干。已登记 25 个模块(`skill-core`、22 个 `ref-*`、`library-palettes`、`library-type`)。建议先只启用 `skill-core`,其余按需逐个启用。
- **nicedesign**:按痛点启用,不要整体启用。已登记 10 个模块:`elder`、`peek`、`wish`、`wish2ai`、`wish2human`、`web-animation`、`web-color-depth`、`web-interaction`、`web-layout`、`windup`。
- **garden-skills**:只登记了 6 个 Skill 入口和 26 个风格配方的文件名索引(`recipes`,均 `loadable: false`)。配方正文不会被加载器读取;需要时由你另行批准。

加载命令:

```bash
node .ai-skills/loader.mjs list                       # 只读 registry 元数据
node .ai-skills/loader.mjs gate                       # 查看门禁状态
node .ai-skills/loader.mjs load <skill> <module>      # 门禁通过且已启用才会输出文件文本
node .ai-skills/loader.mjs verify-vendor              # 手动核对 vendor 与 manifest.json(只算哈希,不输出内容)
```

## 5. 未加载的证据

- 执行 `node --test .ai-skills/loader.test.mjs`:10 项测试,包含
  - 用记录型 fs 断言:启动读取 registry 时只访问 `registry.yaml`,没有访问任何 `vendor/` 路径;
  - 门禁关闭时,对三个真实 Skill 的加载请求全部被拒绝,且 `vendor/` 零访问;
  - 门禁打开但 `enabled=false` 时仍被拒绝;
  - registry 里每个模块的 sha256 与 `manifest.json` 一致。
- registry 里所有 Skill 和模块 `enabled: false`、`stage: ui_design`。
- 本阶段没有任何工具调用读取过 `SKILL.md`、`references/`、`library/` 的正文;只列出了文件名并计算哈希。

## 6. 重新安装 vendor(vendor 不进 git)

新克隆的仓库没有 `vendor/`。按 registry 的 `source` 和 `commit` 重建,**不要运行仓库里的任何脚本**:

```bash
git clone https://github.com/Leonxlnx/taste-skill /tmp/taste && git -C /tmp/taste checkout 952435f63acece7d2fcb4b4d3c1786c1c43603e0
mkdir -p .ai-skills/vendor && cp -r /tmp/taste/skills/taste-skill/. .ai-skills/vendor/taste-skill/ && cp /tmp/taste/LICENSE .ai-skills/vendor/taste-skill/LICENSE.upstream
# nicedesign / garden-skills 同理:复制各自的 skills/ 目录和 LICENSE
node .ai-skills/loader.mjs verify-vendor
```

## 7. 回滚

- 工作分支:`chore/ai-skills-install`;备份标签:`backup/pre-ai-skills`(指向安装前的 `main`,e6fe75e)。
- 撤销全部改动:`git switch main && git branch -D chore/ai-skills-install`,再手动删除 `.ai-skills/` 目录。
- 只关闭 Skill:把 registry 里的 `enabled` 保持 `false`、不设门禁变量即可。
- 本次对已有文件只改了 `.gitignore`(追加 `.ai-skills` 相关忽略项)。

## 8. 第二窗口应读取的文件

先读:`AGENTS.md`、`CLAUDE.md`(项目约定)、`.ai-skills/HANDOFF.md`(本文件)、`.ai-skills/registry.yaml`。
需要时再读:`.ai-skills/loader.mjs`。
**不要**在门禁开启之前读取 `.ai-skills/vendor/` 下的任何文件。

## 9. 已知限制和待办

- 完整的 `pnpm lint / typecheck / test / build` 没有在本阶段运行(执行环境是 Linux 虚拟机,Node 22、无 pnpm,项目要求 Node ≥24);需要在 Windows 终端运行。
- 工作区里原有的两个未跟踪文件(`notes.md`、`packages/providers/src/secrets-backup-regression.test.ts`)没有被改动,也不在本次提交里。
- `.ai-skills/_incoming/` 里的压缩包已完成使命,可以手动删除。
