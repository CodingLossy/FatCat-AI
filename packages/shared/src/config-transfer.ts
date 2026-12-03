// SPDX-License-Identifier: Apache-2.0
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 配置导入导出(ADR 0056 第 4 节):一个账户的配置,不含任何密钥值、对话和记忆。
// 配置之间用名字互相引用(代理用的模型配置档写 label),换机器后 id 不同。
// 文件当作不可信输入:顶层只校验形状,每一项在服务器上按对应接口的规则逐项校验,有问题的项在预览里标出来,不让整个文件失败。
import { z } from 'zod';
import { IsoDateTime } from './common.js';

export const CONFIG_FORMAT = 'fatcat-ai-config';
export const CONFIG_VERSION = 1;
/** 配置文件最大 1 MiB。 */
export const MAX_CONFIG_BYTES = 1024 * 1024;

/** 每一节最多多少项;超过时整个文件不接受。 */
const items = z.array(z.unknown()).max(200).default([]);

export const ConfigSection = z.enum([
    'settings',
    'modelProfiles',
    'agents',
    'mcpServers',
    'tasks',
    'plugins',
    'machine',
]);
export type ConfigSection = z.infer<typeof ConfigSection>;

/**
 * 导出的配置文件。未知字段忽略(以后加字段不破坏旧版本)。各节内容:
 * - settings:界面语言、主题、时区、记忆、知识库、语音、Skills,以及默认模型配置档的 label(`defaultChatProfile` 等)。
 *   插件市场、网络、浏览器和 system.open 这些安装级或有风险的开关不导出。
 * - modelProfiles:自己的配置档,同 `POST /models` 的字段,不含 `shared`;`apiKeyRef` 只是 `env:` / `file:` 引用。
 * - agents:同 `POST /agents`,`modelProfileId` 换成 `modelProfile`(label 或 null)。
 * - mcpServers:同 `POST /mcp/servers`;导入后一律停用。
 * - tasks:同 `POST /tasks`;导入后一律停用。
 * - plugins:只有 id 和版本,导入时提示去插件市场安装。
 * - machine:授权文件夹和编码项目,跟这台机器有关,只供参考,不导入。
 */
export const ConfigFile = z.object({
    format: z.literal(CONFIG_FORMAT),
    version: z.literal(CONFIG_VERSION),
    exportedAt: IsoDateTime,
    appVersion: z.string().max(64),
    settings: z.record(z.string(), z.unknown()).optional(),
    modelProfiles: items,
    agents: items,
    mcpServers: items,
    tasks: items,
    plugins: items,
    machine: z.object({ fsRoots: items, codeProjects: items }).partial().optional(),
});
export type ConfigFile = z.infer<typeof ConfigFile>;

/** 导出的结果:配置文件,以及因为像密钥而去掉的字段(例如 `mcpServers.github.args`)。 */
export const ConfigExport = z.object({
    config: ConfigFile,
    removed: z.array(z.string()),
});
export type ConfigExport = z.infer<typeof ConfigExport>;

/** 导入时对一项的选择:导入(新增)、覆盖同名的、跳过。 */
export const ConfigImportChoice = z.enum(['import', 'overwrite', 'skip']);
export type ConfigImportChoice = z.infer<typeof ConfigImportChoice>;

/**
 * 预览里一项的状态:
 * - new:可以导入;exists:同名已存在,默认跳过,能覆盖的(`canOverwrite`)可以选覆盖;
 * - invalid:不符合对应接口的规则(reason 说明);admin_required:只有管理员能加(MCP、`env:` 引用、embed 配置档);
 * - manual:不会自动导入,需要自己处理(插件去市场装、机器相关的项)。
 */
export const ConfigItemStatus = z.enum(['new', 'exists', 'invalid', 'admin_required', 'manual']);
export type ConfigItemStatus = z.infer<typeof ConfigItemStatus>;

export const ConfigImportItem = z.object({
    section: ConfigSection,
    /** 这一项的名字(配置档 label、代理名、MCP 名、任务名、插件 id、路径);settings 为 `settings`。 */
    name: z.string(),
    status: ConfigItemStatus,
    canOverwrite: z.boolean(),
    /** 不指定选择时会怎么做。 */
    action: ConfigImportChoice,
    reason: z.string().optional(),
});
export type ConfigImportItem = z.infer<typeof ConfigImportItem>;

/** `POST /config/import`:配置文件,和逐项的选择(键是 `<section>:<name>`,省略的按预览里的 action)。 */
export const ConfigImportRequest = z.strictObject({
    config: z.unknown(),
    choices: z.record(z.string().max(300), ConfigImportChoice).optional(),
});
export type ConfigImportRequest = z.infer<typeof ConfigImportRequest>;

export const ConfigImportResult = z.object({
    dryRun: z.boolean(),
    items: z.array(ConfigImportItem),
    /** 实际导入或覆盖的项数(预览时为 0)。 */
    applied: z.number().int().min(0),
});
export type ConfigImportResult = z.infer<typeof ConfigImportResult>;

export const configItemKey = (item: { section: ConfigSection; name: string }) => `${item.section}:${item.name}`;
