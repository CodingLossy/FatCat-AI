// SPDX-License-Identifier: Apache-2.0
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import { z } from 'zod';
import { Id } from './common.js';
import { PushSettings } from './push.js';
import { TimeZoneName } from './time-zone.js';
import { DEFAULT_VOICE_SETTINGS, VoiceSettings } from './voice.js';

export const Locale = z.enum(['zh-CN', 'en']);
export type Locale = z.infer<typeof Locale>;
/**
 * 主题(M12,ADR 0046):科技 / 自然 / 猫咪。system、light、dark 是旧值:仍然接受(API v1 只做增量),
 * 客户端读到时一律按科技处理,不改写已存的设置。
 */
export const Theme = z.enum(['tech', 'nature', 'cat', 'system', 'light', 'dark']);
export type Theme = z.infer<typeof Theme>;

/** GET / PUT /api/v1/settings。PUT 接受部分字段并与现有设置合并。 */
/** 网络相关设置(ADR 0038)。自 M6 真机修复起提供。 */
export const NetworkSettings = z.object({
    /**
     * 允许 web.fetch 访问 198.18.0.0/15。Clash 等代理的 fake-IP 模式会把所有域名解析到这个段;
     * 默认关闭,因为该段本属保留地址(基准测试),开启后仍拦截回环、私网、链路本地与云元数据。
     */
    allowFakeIp: z.boolean(),
});
export type NetworkSettings = z.infer<typeof NetworkSettings>;

/** 插件设置(ADR 0040 第 5.2 节)。自 M7 PR 4 起提供,旧服务器不返回。 */
export const PluginSettingsGroup = z.object({
    /** 「插件市场」开关;关闭后不下载索引、市场页隐藏、外连清单里不出现市场地址,本地目录安装不受影响。 */
    marketEnabled: z.boolean(),
});
export type PluginSettingsGroup = z.infer<typeof PluginSettingsGroup>;

/** 内置浏览器工具(ADR 0046 第 4.6 节)。自 M12 PR 6 起提供,旧服务器不返回。 */
export const BrowserSettings = z.object({
    /** 允许 AI 使用 browser.open / read / screenshot;默认关闭,关闭时这些工具被拒绝。 */
    enabled: z.boolean(),
});
export type BrowserSettings = z.infer<typeof BrowserSettings>;

/** system.open(ADR 0046 第 5 节):用系统默认程序打开文件或网址。自 M12 起提供,旧服务器不返回。 */
export const SystemOpenSettings = z.object({
    /** 允许 AI 请求打开;默认关闭。打开后每次仍要审批,不能预授权。 */
    enabled: z.boolean(),
});
export type SystemOpenSettings = z.infer<typeof SystemOpenSettings>;

/**
 * Skills 设置(ADR 0048 第 8 节)。自 M13 起提供,旧服务器不返回。`builtin`:内置 Skill 的开关,缺省为启用。
 * 代理的 Skill 列表只经 `/api/v1/agents` 读写,这里不接受(strict:带 `agents` 的请求返回 400)。
 */
export const SkillSettings = z.strictObject({
    builtin: z.record(z.string().regex(/^[a-z][a-z0-9-]{1,31}$/), z.boolean()),
});
export type SkillSettings = z.infer<typeof SkillSettings>;

/** code.run 能运行的一条登记命令(ADR 0049 第 3.1、3.4 节)。 */
export const CODE_COMMAND_NAME = /^[a-z0-9-]{1,32}$/;
/** argv 每项与 code.run 的 args 每项都只能用这些字符:不能拼出新的命令,也没有可展开的变量。 */
export const CODE_ARG = /^[A-Za-z0-9._/\\:=@+,-]{1,200}$/;
export const MAX_CODE_PROJECTS = 20;
export const MAX_CODE_COMMANDS = 20;
export const CodeCommand = z.strictObject({
    name: z.string().regex(CODE_COMMAND_NAME),
    argv: z.array(z.string().regex(CODE_ARG)).min(1).max(16),
    /** 超时(分钟),1–60,默认 10。 */
    timeoutMinutes: z.number().int().min(1).max(60).optional(),
});
export type CodeCommand = z.infer<typeof CodeCommand>;

/** 登记的编码项目;路径必须在已授权文件夹之内且是 git 仓库,由服务器在保存时检查并换成真实路径。 */
export const CodeProject = z.strictObject({
    id: Id,
    name: z.string().trim().min(1).max(60),
    path: z.string().min(1).max(4096),
    commands: z.array(CodeCommand).max(MAX_CODE_COMMANDS),
});
export type CodeProject = z.infer<typeof CodeProject>;

/** 编码项目与 git / code.run 工具(ADR 0049 第 3 节)。自 M13 起提供,旧服务器不返回,按关闭处理。 */
export const CodeSettings = z.object({
    /** 默认关闭;关闭时 git.* 与 code.run 不注册,按需组 code 不出现。 */
    enabled: z.boolean(),
    projects: z.array(CodeProject).max(MAX_CODE_PROJECTS),
});
export type CodeSettings = z.infer<typeof CodeSettings>;

/** PUT /settings 里的项目:新项目不带 id,由服务器生成;projects 整体替换。 */
export const CodeProjectInput = CodeProject.extend({ id: Id.optional() });
export type CodeProjectInput = z.infer<typeof CodeProjectInput>;

export const Settings = z.object({
    defaultChatProfileId: Id.nullable(),
    /** 上下文压缩等廉价任务用的配置档;为 null 时回退到 chat 配置档(ADR 0006)。 */
    defaultCheapProfileId: Id.nullable(),
    locale: Locale,
    theme: Theme,
    memory: z.object({
        /** 每轮结束后用 cheap 模型从用户消息与最终回答中抽取记忆;默认关闭(ADR 0007 第 5.1 节)。 */
        autoExtract: z.boolean(),
        /** 自动抽取每天最多调用 cheap 模型的次数。自 M2 PR 11 起提供。 */
        extractDailyLimit: z.number().int().min(0).max(1000),
        /** memory.write 每次都要审批:关闭条件预授权(ADR 0010 第 4 节)。自 M2 PR 11 起提供。 */
        alwaysApprove: z.boolean(),
        /** 会话开头 digest 的 token 上限(ADR 0007 第 5.1 节)。自 M2 PR 12 起提供。 */
        digestTokens: z.number().int().min(100).max(1000),
        /** 每轮记忆块的 token 上限,另外不超过模型上下文的 10%。自 M2 PR 12 起提供。 */
        blockTokens: z.number().int().min(200).max(4000),
    }),
    /** 本地知识库(ADR 0015)。自 M2 PR 9 起提供。 */
    knowledgeBase: z.object({
        /** 每块的目标字符数;修改后文件在下一次索引时重新分块。 */
        chunkChars: z.number().int().min(200).max(4000),
    }),
    /** 语音输入与朗读(ADR 0021 第 2 节)。自 M4 PR 4 起提供。 */
    voice: VoiceSettings,
    /** 用户时区;null 表示跟随服务器(ADR 0023)。自 M5a PR 4 起提供,旧服务器不返回。 */
    timeZone: TimeZoneName.nullable().optional(),
    /** 网络设置;旧服务器不返回,按全部默认处理。 */
    network: NetworkSettings.optional(),
    /** 插件相关设置;旧服务器不返回,按全部默认处理(市场默认开启)。 */
    plugins: PluginSettingsGroup.optional(),
    /** 内置浏览器工具开关;旧服务器不返回,按关闭处理。 */
    browser: BrowserSettings.optional(),
    /** system.open 开关;旧服务器不返回,按关闭处理。 */
    systemOpen: SystemOpenSettings.optional(),
    /** Skills 设置;旧服务器不返回,按全部内置 Skill 启用处理。 */
    skills: SkillSettings.optional(),
    /** 编码项目;旧服务器不返回,按关闭处理。 */
    code: CodeSettings.optional(),
    /** Web Push 通知(ADR 0045 第 5 节);旧服务器不返回,按关闭处理。 */
    push: PushSettings.optional(),
});
export type Settings = z.infer<typeof Settings>;

export const SettingsPatch = Settings.partial().extend({
    memory: Settings.shape.memory.partial().optional(),
    knowledgeBase: Settings.shape.knowledgeBase.partial().optional(),
    voice: Settings.shape.voice.partial().optional(),
    network: NetworkSettings.partial().optional(),
    plugins: PluginSettingsGroup.partial().optional(),
    browser: BrowserSettings.partial().optional(),
    systemOpen: SystemOpenSettings.partial().optional(),
    skills: SkillSettings.partial().optional(),
    push: PushSettings.partial().optional(),
    code: z
        .object({ enabled: z.boolean(), projects: z.array(CodeProjectInput).max(MAX_CODE_PROJECTS) })
        .partial()
        .optional(),
});
export type SettingsPatch = z.infer<typeof SettingsPatch>;

export const DEFAULT_SETTINGS: Settings = {
    defaultChatProfileId: null,
    defaultCheapProfileId: null,
    locale: 'zh-CN',
    theme: 'tech',
    memory: { autoExtract: false, extractDailyLimit: 200, alwaysApprove: false, digestTokens: 400, blockTokens: 1200 },
    knowledgeBase: { chunkChars: 1000 },
    voice: DEFAULT_VOICE_SETTINGS,
    timeZone: null,
    network: { allowFakeIp: false },
    plugins: { marketEnabled: true },
    browser: { enabled: false },
    systemOpen: { enabled: false },
    skills: { builtin: {} },
    code: { enabled: false, projects: [] },
    push: { enabled: false },
};
