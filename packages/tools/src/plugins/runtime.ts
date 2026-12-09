// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 插件运行时(ADR 0040 第 3、4、8 节):按需启动、权限模型 + 预加载隔离、环境与密钥绑定、空闲停止、手动停止、
// 崩溃停用、心跳与 fatcat/log 路由、把声明的工具按风险下限注册进 ToolRegistry。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { z } from 'zod';
import {
    FATCAT_METHODS,
    HeartbeatParams,
    ItemsListResult,
    ItemsOpenResult,
    ItemsUpsertParams,
    LogParams,
    NetFetchParams,
    PLUGIN_RPC_ERRORS,
    type PluginManifest,
    type PluginPermissions,
    type PluginToolPermission,
    type ToolRisk,
    type UntrustedContent,
} from '@fatcat-ai/shared';
import { WebFetchError } from '../builtin/web-fetch.js';
import { type McpToolInfo, McpRpcError, StdioMcpClient } from '../mcp/client.js';
import { MAX_RESULT_CHARS, resultText, toolSegment } from '../mcp/manager.js';
import type { ToolRegistry } from '../registry.js';
import { type ToolDefinition, ToolDeniedError } from '../types.js';
import { findReparsePoint, pluginEnv, pluginNodeArgs, preloadScriptPath } from './launch.js';
import { NO_NET_ISOLATION, type NetIsolation } from './isolation.js';
import { hashPluginDir } from './package.js';
import { NetScopeError, pluginNetFetch, type PluginNetFetchOptions } from './net-fetch.js';

const execFileAsync = promisify(execFile);

const RISK_ORDER: Record<string, number> = { read: 0, write: 1, external: 2 };
const MAX_DESCRIPTION_CHARS = 1024;
const CRASH_WINDOW_MS = 5 * 60_000;
const CRASH_LIMIT = 3;
const DENIED_WINDOW_MS = 60_000;
const DENIED_LIMIT = 20;
const LOG_PER_MINUTE = 60;
const LOG_MAX_CHARS = 1000;

/** 单插件的运行设置,存在 settings_json 的保留键下(第 8 节);默认都不设。 */
export interface PluginRuntimeSettings {
    maxOldSpaceMiB?: number;
    maxSemiSpaceMiB?: number;
    /** 内存阈值(MiB):连续两次超过就停止插件。 */
    memoryThresholdMiB?: number;
}
export const RUNTIME_SETTINGS_KEY = '__runtime';

export interface PluginRuntimeRecord {
    ownerId: string;
    pluginId: string;
    version: string;
    manifest: PluginManifest;
    granted: PluginPermissions;
    contentSha256: string;
    /** 名字 -> `env:变量名`。 */
    secretRefs: Record<string, string>;
    settings: Record<string, unknown>;
}

/** 插件在 `_meta` 里看到的调用者:按插件 id 加盐的账户摘要,同一个人在不同插件里不同,插件拿不到账户 id。 */
export const CALLER_META_KEY = 'fatcat/caller';
export function callerTag(pluginId: string, ownerId: string): string {
    return createHash('sha256').update(`fatcat-plugin-caller\0${pluginId}\0${ownerId}`).digest('hex').slice(0, 32);
}

export type PluginRunState = 'running' | 'idle' | 'starting' | 'error' | 'disabled';

export interface PluginRuntimeStatus {
    state: PluginRunState;
    tools: string[];
    error: string | null;
    /** 最近一次 RSS 读数(字节);没有读数时 null。 */
    rssBytes: number | null;
    rssSource: 'measured' | 'self-reported' | null;
}

export type PluginEventInput = {
    pluginId: string;
    version: string | null;
    kind: 'stopped' | 'denied' | 'checksum-mismatch' | 'crashed' | 'memory-threshold' | 'disabled';
    detail: string;
};

export interface PluginRuntimeOptions {
    registry: ToolRegistry;
    /** `<数据目录>/plugins`:代码在 `<id>/<version>/`。 */
    codeRoot: string;
    /** `<数据目录>/plugin-data`:数据在 `<id>/`。 */
    dataRoot: string;
    env?: NodeJS.ProcessEnv;
    timeZone?: () => string | undefined;
    nodePath?: string;
    idleMs?: number;
    handshakeTimeoutMs?: number;
    requestTimeoutMs?: number;
    graceMs?: number;
    termMs?: number;
    now?: () => number;
    onEvent: (ownerId: string, event: PluginEventInput) => void;
    /** 运行时把插件置为 error / disabled 时通知存储层(例如崩溃停用)。 */
    onState: (ownerId: string, pluginId: string, state: 'error' | 'disabled', error: string) => void;
    log?: { info(obj: object, msg: string): void; warn(obj: object, msg: string): void };
    readRss?: (pid: number) => Promise<number | null>;
    /** 操作系统层面的网络隔离(detectNetIsolation 的结果);不给时不包装。 */
    netIsolation?: NetIsolation;
    /** 该 owner 是否允许 fake-IP 段(ADR 0038);fatcat/net.fetch 与 web.fetch 一致。 */
    allowFakeIp?: (ownerId: string) => boolean;
    /**
     * 这个账户现在能不能用插件(ADR 0053 第 4 节:2.0 里插件只为管理员运行,降为成员后不能再调用);不给时都能用。
     */
    ownerAllowed?: (ownerId: string) => boolean;
    /**
     * 安装者是否把插件开放给了成员(ADR 0053 第 4.2 节):开放时其他账户的运行也能调用它的工具。
     * 每次调用都问一次(读库),改开关不用重启插件;不给时只有安装者能用。
     */
    sharedWithMembers?: (installerId: string, pluginId: string) => boolean;
    /** 测试用:替换 DNS 解析与地址判断。 */
    netFetchOverrides?: Pick<PluginNetFetchOptions, 'resolve' | 'isBlocked' | 'timeoutMs' | 'maxBytes'>;
    /**
     * 写入插件推来的条目(fatcat/items.upsert)。参数已校验、类别已核对;配额超出时抛 PluginQuotaError。
     * 不给时该方法回「当前版本不可用」。
     */
    upsertItems?: (ownerId: string, pluginId: string, items: PluginUpsertItem[]) => number;
}

export type PluginUpsertItem = z.infer<typeof ItemsUpsertParams>['items'][number];

/**
 * WebFetchError 里属于策略拒绝(记 denied、计入「1 分钟内超过 20 次停用」)的原因码。
 * `fake_ip_blocked`(代理的 fake-IP 设置)与 `no_address`(域名解析不到地址)不在其中:
 * 这是网络环境问题,不是插件越权,按 `fetch_failed` 返回。
 */
const POLICY_FETCH_CODES: ReadonlySet<string> = new Set(['bad_scheme', 'credentials_in_url', 'blocked_address']);

/** 条目配额超出(每个插件 50,000 条)。 */
export class PluginQuotaError extends Error {
    override readonly name = 'PluginQuotaError';
}

interface Entry {
    record: PluginRuntimeRecord;
    client: StdioMcpClient | null;
    starting: Promise<StdioMcpClient> | null;
    tools: ToolDefinition[];
    registered: boolean;
    state: PluginRunState;
    error: string | null;
    idleTimer: ReturnType<typeof setTimeout> | null;
    expectedStop: boolean;
    crashes: number[];
    denied: number[];
    logTimes: number[];
    reportedRss: number | null;
    measuredRss: number | null;
    overThreshold: number;
    secretValues: string[];
}

/** 把文本里的密钥值替换掉(日志与事件写入前;ADR 0040 第 4.3 节)。 */
export function redactSecrets(text: string, values: readonly string[]): string {
    let out = text;
    for (const value of values) {
        if (value.length < 3) continue;
        // 原文、base64、base64url、URL 编码各替换一次
        const forms = new Set([
            value,
            Buffer.from(value).toString('base64'),
            Buffer.from(value).toString('base64url'),
            encodeURIComponent(value),
        ]);
        for (const form of forms) out = out.split(form).join('[redacted]');
    }
    return out;
}

/** 传给插件的设置:清单声明的每一项,用户填的值优先,其次是声明的默认值;未声明的键和保留键(`__` 开头)不传。 */
export function pluginSettingsValues(
    manifest: PluginManifest,
    saved: Record<string, unknown>,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, prop] of Object.entries(manifest.settings?.properties ?? {})) {
        const value = saved[key] ?? prop.default;
        if (value !== undefined) out[key] = value;
    }
    return out;
}

function entryMain(manifest: PluginManifest): string {
    if (!manifest.entry) throw new PluginStartError('this plugin has no process (it only provides skills)');
    return manifest.entry.main;
}

/** 实际风险级别 = max(清单声明, 下限)(第 3.2 节)。 */
export function effectiveRisk(
    tool: Pick<PluginToolPermission, 'risk' | 'sendsData'>,
    hasNet: boolean,
): { risk: ToolRisk; preauthorizable: boolean } {
    let risk: ToolRisk = tool.risk ?? 'write';
    if (hasNet && RISK_ORDER[risk]! < RISK_ORDER.write!) risk = 'write';
    if (tool.sendsData) risk = 'external';
    return { risk, preauthorizable: risk !== 'external' };
}

export class PluginRuntime {
    private readonly entries = new Map<string, Entry>();
    private memoryTimer: ReturnType<typeof setInterval> | null = null;

    constructor(private readonly options: PluginRuntimeOptions) {}

    private now(): number {
        return this.options.now?.() ?? Date.now();
    }

    private groupOf(pluginId: string): string {
        return `plugin:${pluginId}`;
    }

    /** 启动(或重启)一个已启用的插件:握手、列工具、注册声明过的工具。失败时状态为 error。 */
    async apply(record: PluginRuntimeRecord): Promise<PluginRuntimeStatus> {
        await this.remove(record.pluginId);
        const entry: Entry = {
            record,
            client: null,
            starting: null,
            tools: [],
            registered: false,
            state: 'starting',
            error: null,
            idleTimer: null,
            expectedStop: false,
            crashes: [],
            denied: [],
            logTimes: [],
            reportedRss: null,
            measuredRss: null,
            overThreshold: 0,
            secretValues: [],
        };
        this.entries.set(record.pluginId, entry);
        if (!record.manifest.entry) {
            // 纯指令插件(ADR 0048 第 2 节):不起进程、不注册工具;只核对包没被改过,Skill 说明运行时从包里读
            this.checkInstructionOnly(entry);
            return this.status(record.pluginId);
        }
        try {
            const client = await this.ensureRunning(entry);
            const listed = await client.listTools();
            this.register(entry, listed);
            this.armIdle(entry);
            this.startMemoryMonitor();
        } catch (error) {
            await this.fail(entry, error);
        }
        return this.status(record.pluginId);
    }

    private checkInstructionOnly(entry: Entry): void {
        const { record } = entry;
        const codeDir = join(this.options.codeRoot, record.pluginId, record.version);
        let actual: string | null;
        try {
            actual = hashPluginDir(codeDir);
        } catch {
            actual = null;
        }
        if (actual === record.contentSha256) {
            entry.state = 'idle';
            return;
        }
        if (actual !== null) {
            this.options.onEvent(record.ownerId, {
                pluginId: record.pluginId,
                version: record.version,
                kind: 'checksum-mismatch',
                detail: 'start',
            });
        }
        entry.state = 'error';
        entry.error = actual === null ? 'the plugin files cannot be checked' : 'the plugin files were modified';
        this.options.onState(record.ownerId, record.pluginId, 'error', entry.error);
    }

    status(pluginId: string): PluginRuntimeStatus {
        const entry = this.entries.get(pluginId);
        if (!entry) return { state: 'disabled', tools: [], error: null, rssBytes: null, rssSource: null };
        const measured = entry.measuredRss !== null;
        return {
            state: entry.state,
            tools: entry.tools.map((t) => t.name),
            error: entry.error,
            rssBytes: measured ? entry.measuredRss : entry.reportedRss,
            rssSource: measured ? 'measured' : entry.reportedRss !== null ? 'self-reported' : null,
        };
    }

    /** 手动停止:进程退出,工具保持注册,下一次调用重新启动(第 4.1 节)。 */
    async stop(pluginId: string, detail = 'manual'): Promise<void> {
        const entry = this.entries.get(pluginId);
        if (!entry?.client) return;
        this.options.onEvent(entry.record.ownerId, {
            pluginId,
            version: entry.record.version,
            kind: 'stopped',
            detail,
        });
        await this.stopProcess(entry);
        if (entry.state === 'running' || entry.state === 'starting') entry.state = 'idle';
    }

    /** 注销工具并停止进程(停用、卸载、改配置前)。 */
    async remove(pluginId: string): Promise<void> {
        const entry = this.entries.get(pluginId);
        if (!entry) return;
        this.entries.delete(pluginId);
        this.options.registry.replaceGroup(this.groupOf(pluginId), []);
        if (entry.idleTimer) clearTimeout(entry.idleTimer);
        entry.state = 'disabled';
        await this.stopProcess(entry);
    }

    async closeAll(): Promise<void> {
        if (this.memoryTimer) clearInterval(this.memoryTimer);
        this.memoryTimer = null;
        await Promise.all([...this.entries.keys()].map((id) => this.remove(id)));
    }

    // ───────────── 启动 ─────────────

    private ensureRunning(entry: Entry): Promise<StdioMcpClient> {
        if (entry.client) return Promise.resolve(entry.client);
        entry.starting ??= this.launch(entry).finally(() => {
            entry.starting = null;
        });
        return entry.starting;
    }

    private async launch(entry: Entry): Promise<StdioMcpClient> {
        const { record } = entry;
        const codeDir = join(this.options.codeRoot, record.pluginId, record.version);
        const dataDir = join(this.options.dataRoot, record.pluginId);
        if (/[,]/.test(codeDir) || /[,]/.test(dataDir)) {
            throw new PluginStartError('the data directory path must not contain a comma');
        }
        // 启动前核对代码目录的哈希(第 5.4 节):被改动就拒绝启动
        let actual: string;
        try {
            actual = hashPluginDir(codeDir);
        } catch (error) {
            throw new PluginStartError(`the plugin files cannot be checked: ${(error as Error).message}`);
        }
        if (actual !== record.contentSha256) {
            this.options.onEvent(record.ownerId, {
                pluginId: record.pluginId,
                version: record.version,
                kind: 'checksum-mismatch',
                detail: 'start',
            });
            throw new PluginStartError('the plugin files were modified');
        }
        mkdirSync(join(dataDir, 'home'), { recursive: true });
        mkdirSync(join(dataDir, 'tmp'), { recursive: true });
        const reparse = findReparsePoint(dataDir);
        if (reparse) throw new PluginStartError(`the plugin data directory contains a link (${reparse})`);

        const secrets: Record<string, string> = {};
        const source = this.options.env ?? process.env;
        for (const secret of record.manifest.permissions.secrets) {
            const ref = record.secretRefs[secret.name];
            const variable = ref?.startsWith('env:') ? ref.slice(4) : undefined;
            const value = variable ? source[variable] : undefined;
            if (value === undefined || value === '') {
                if (secret.required) {
                    throw new PluginStartError(
                        variable
                            ? `the environment variable ${variable} (for ${secret.name}) is not set`
                            : `the secret ${secret.name} is not bound to an environment variable`,
                    );
                }
                continue;
            }
            secrets[secret.name] = value;
        }
        entry.secretValues = Object.values(secrets);

        const runtime = (record.settings[RUNTIME_SETTINGS_KEY] ?? {}) as PluginRuntimeSettings;
        const args = pluginNodeArgs({
            codeDir,
            dataDir,
            main: entryMain(record.manifest),
            maxOldSpaceMiB: runtime.maxOldSpaceMiB,
            maxSemiSpaceMiB: runtime.maxSemiSpaceMiB,
        });
        const redact = (text: string) => redactSecrets(text, entry.secretValues);
        // 挂载命名空间里要保留的目录:代码、数据与预加载脚本所在目录(node 自己的目录由 wrap 保留)
        const launch = (this.options.netIsolation ?? NO_NET_ISOLATION).wrap(
            this.options.nodePath ?? process.execPath,
            args,
            [codeDir, dataDir, dirname(preloadScriptPath())],
        );
        const client = new StdioMcpClient(
            {
                command: launch.command,
                args: launch.args,
                cwd: dataDir,
                envPassthrough: [],
                rawEnv: pluginEnv({
                    pluginId: record.pluginId,
                    dataDir,
                    secrets,
                    timeZone: this.options.timeZone?.(),
                    settings: pluginSettingsValues(record.manifest, record.settings),
                    source,
                }),
                priority: 5,
            },
            {
                timeoutMs: this.options.handshakeTimeoutMs ?? this.options.requestTimeoutMs ?? 30_000,
                redact,
                handler: {
                    request: (method, params) => this.handle(entry, method, params),
                    notify: (method, params) => void this.handle(entry, method, params).catch(() => undefined),
                },
            },
        );
        entry.client = client;
        entry.expectedStop = false;
        client.onClose = (reason) => void this.onClose(entry, client, reason);
        try {
            await client.connect();
        } catch (error) {
            const tail = client.stderrTail.slice(-500);
            client.close();
            entry.client = null;
            throw new PluginStartError(
                redact(`${error instanceof Error ? error.message : String(error)}${tail ? ` — ${tail}` : ''}`),
            );
        }
        entry.state = 'running';
        entry.error = null;
        return client;
    }

    private register(entry: Entry, listed: McpToolInfo[]): void {
        const { record } = entry;
        const declared = new Map(record.granted.tools.map((t) => [t.name, t]));
        const hasNet = record.granted.net.length > 0;
        const defs: ToolDefinition[] = [];
        for (const tool of listed) {
            const permission = typeof tool.name === 'string' ? declared.get(tool.name) : undefined;
            const segment = permission ? toolSegment(tool.name) : null;
            // 未声明的工具不注册;名字必须与声明完全一致(不做折叠,避免 a.b 与 a_b 变成同一个注册名)
            if (!permission || !segment || segment !== tool.name) continue;
            const { risk, preauthorizable } = effectiveRisk(permission, hasNet);
            const name = `plugin.${record.pluginId}.${segment}`;
            const def: ToolDefinition = {
                name,
                description:
                    `${(tool.description ?? '').slice(0, MAX_DESCRIPTION_CHARS)} (plugin "${record.pluginId}")`.trim(),
                parameters:
                    tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object' },
                risk,
                ...(preauthorizable ? {} : { preauthorizable: false as const }),
                source: 'plugin',
                server: record.pluginId,
                untrustedOutput: true,
                // 不能用的账户(插件没开放给它,或安装者已不是管理员)在交给模型的工具列表里就看不到
                enabledFor: (ownerId) => this.usableBy(record.pluginId, ownerId),
                summarize: (input) => {
                    const text = JSON.stringify(input ?? {});
                    return `${record.pluginId}: ${tool.name} ${text.length > 200 ? `${text.slice(0, 199)}…` : text}`;
                },
                execute: (input, context) => this.call(entry, tool.name, name, input, context.ownerId),
            };
            if (permission.constraint === 'domain') {
                def.constraints = { domain: (input) => hostOf(input) };
            }
            defs.push(def);
        }
        entry.tools = defs;
        this.options.registry.replaceGroup(this.groupOf(record.pluginId), defs);
        entry.registered = true;
    }

    /**
     * 这个账户现在能不能调用插件的工具:安装者必须仍是可用的管理员(ownerAllowed);
     * 调用者是安装者本人,或者插件开放给了成员。
     */
    usableBy(pluginId: string, ownerId: string): boolean {
        const entry = this.entries.get(pluginId);
        if (!entry) return false;
        const installer = entry.record.ownerId;
        if (this.options.ownerAllowed?.(installer) === false) return false;
        return ownerId === installer || this.options.sharedWithMembers?.(installer, pluginId) === true;
    }

    private async call(entry: Entry, tool: string, name: string, input: unknown, ownerId: string): Promise<unknown> {
        const installer = entry.record.ownerId;
        if (this.options.ownerAllowed?.(installer) === false) {
            throw new ToolDeniedError('Plugins are only available to admin accounts.');
        }
        if (ownerId !== installer && this.options.sharedWithMembers?.(installer, entry.record.pluginId) !== true) {
            throw new ToolDeniedError('This plugin belongs to another account.');
        }
        if (this.entries.get(entry.record.pluginId) !== entry)
            throw new ToolDeniedError('This plugin is not available.');
        if (entry.state === 'error' || entry.state === 'disabled') {
            throw new ToolDeniedError(`This plugin is not running: ${entry.error ?? entry.state}`);
        }
        let client: StdioMcpClient;
        try {
            client = await this.ensureRunning(entry);
        } catch (error) {
            await this.fail(entry, error);
            throw new ToolDeniedError(`This plugin could not be started: ${entry.error ?? 'unknown error'}`);
        }
        if (entry.idleTimer) clearTimeout(entry.idleTimer);
        try {
            const result = await client.callTool(tool, input, {
                [CALLER_META_KEY]: callerTag(entry.record.pluginId, ownerId),
            });
            const text = result.isError
                ? `[The plugin tool reported an error]\n${resultText(result)}`
                : resultText(result);
            const safe = redactSecrets(text, entry.secretValues);
            const output: UntrustedContent = {
                untrusted: true,
                source: { kind: 'plugin', ref: name },
                content: safe.slice(0, MAX_RESULT_CHARS),
                truncated: safe.length > MAX_RESULT_CHARS,
            };
            return output;
        } finally {
            this.armIdle(entry);
        }
    }

    // ───────────── 宿主 → 插件:知识地图提供者(fatcat/items.*) ─────────────

    /** 调用插件的提供者方法;需要时先启动进程,结果按 schema 校验。 */
    private async pull<T>(
        pluginId: string,
        ownerId: string,
        method: string,
        params: unknown,
        schema: { parse(value: unknown): T },
    ): Promise<T> {
        const entry = this.entries.get(pluginId);
        if (!entry || entry.record.ownerId !== ownerId) throw new ToolDeniedError('This plugin is not available.');
        if (this.options.ownerAllowed?.(ownerId) === false) {
            throw new ToolDeniedError('Plugins are only available to admin accounts.');
        }
        if (entry.state === 'error' || entry.state === 'disabled') {
            throw new ToolDeniedError(`This plugin is not running: ${entry.error ?? entry.state}`);
        }
        let client: StdioMcpClient;
        try {
            client = await this.ensureRunning(entry);
        } catch (error) {
            await this.fail(entry, error);
            throw new ToolDeniedError(`This plugin could not be started: ${entry.error ?? 'unknown error'}`);
        }
        if (entry.idleTimer) clearTimeout(entry.idleTimer);
        try {
            return schema.parse(await client.request(method, params));
        } finally {
            this.armIdle(entry);
        }
    }

    /** 插件当前是否正在运行(不启动它);同步时据此决定要不要为了刷新而拉起进程。 */
    isRunning(pluginId: string): boolean {
        return this.entries.get(pluginId)?.client != null;
    }

    itemsRoots(ownerId: string, pluginId: string, type?: string) {
        return this.pull(pluginId, ownerId, FATCAT_METHODS.itemsRoots, type ? { type } : {}, ItemsListResult);
    }

    itemsChildren(ownerId: string, pluginId: string, type: string, parentId: string, cursor?: string) {
        return this.pull(
            pluginId,
            ownerId,
            FATCAT_METHODS.itemsChildren,
            { type, parentId, ...(cursor ? { cursor } : {}) },
            ItemsListResult,
        );
    }

    async itemsOpen(ownerId: string, pluginId: string, type: string, id: string) {
        const result = await this.pull(pluginId, ownerId, FATCAT_METHODS.itemsOpen, { type, id }, ItemsOpenResult);
        const secrets = this.entries.get(pluginId)?.secretValues ?? [];
        return { ...result, content: redactSecrets(result.content, secrets) };
    }

    // ───────────── fatcat/* 请求(第 3.3 节) ─────────────

    private async handle(entry: Entry, method: string, params: unknown): Promise<unknown> {
        switch (method) {
            case FATCAT_METHODS.log: {
                const parsed = LogParams.safeParse(params);
                if (!parsed.success) throw new McpRpcError('invalid params', -32602);
                const now = this.now();
                entry.logTimes = entry.logTimes.filter((t) => now - t < 60_000);
                if (entry.logTimes.length >= LOG_PER_MINUTE) return {}; // 超出丢弃
                entry.logTimes.push(now);
                const message = redactSecrets(parsed.data.message, entry.secretValues).slice(0, LOG_MAX_CHARS);
                const level = parsed.data.level === 'debug' ? 'info' : parsed.data.level;
                this.options.log?.[level === 'error' ? 'warn' : level]({ plugin: entry.record.pluginId }, message);
                return {};
            }
            case FATCAT_METHODS.heartbeat: {
                const parsed = HeartbeatParams.safeParse(params);
                if (parsed.success) entry.reportedRss = parsed.data.rss;
                return {};
            }
            case FATCAT_METHODS.netFetch: {
                if (entry.record.granted.net.length === 0) return this.deny(entry, method, 'net is not granted');
                const parsed = NetFetchParams.safeParse(params);
                if (!parsed.success) throw new McpRpcError('invalid params', -32602, { code: 'invalid_params' });
                try {
                    return await pluginNetFetch(parsed.data, {
                        domains: entry.record.granted.net,
                        allowFakeIp: this.options.allowFakeIp?.(entry.record.ownerId) === true,
                        ...this.options.netFetchOverrides,
                    });
                } catch (error) {
                    if (error instanceof NetScopeError) return this.deny(entry, method, 'domain is not granted');
                    if (error instanceof WebFetchError) {
                        // 私网地址、fake-IP、带凭据的 URL、非 https 都是策略拒绝:记 denied;其余(超时、连接失败)只是请求失败
                        if (error.code !== undefined && POLICY_FETCH_CODES.has(error.code)) {
                            return this.deny(entry, method, 'destination is not allowed');
                        }
                        throw new McpRpcError(redactSecrets(error.message, entry.secretValues).slice(0, 300), -32003, {
                            code: 'fetch_failed',
                        });
                    }
                    throw error;
                }
            }
            case FATCAT_METHODS.itemsUpsert: {
                const granted = entry.record.granted.items;
                if (!granted) return this.deny(entry, method, 'items is not granted');
                const parsed = ItemsUpsertParams.safeParse(params);
                if (!parsed.success) {
                    if (parsed.error.issues.some((i) => i.message.includes('meta is larger'))) {
                        return this.deny(entry, method, 'meta is larger than 8 KiB', 'quota_exceeded');
                    }
                    throw new McpRpcError('invalid params', -32602, { code: 'invalid_params' });
                }
                const types = new Set(granted.categories.map((c) => c.type));
                if (parsed.data.items.some((item) => !types.has(item.type))) {
                    return this.deny(entry, method, 'item type is not a registered category');
                }
                if (!this.options.upsertItems) {
                    throw new McpRpcError('fatcat/items.upsert is not available in this version', -32601);
                }
                try {
                    return {
                        upserted: this.options.upsertItems(
                            entry.record.ownerId,
                            entry.record.pluginId,
                            parsed.data.items,
                        ),
                    };
                } catch (error) {
                    if (error instanceof PluginQuotaError)
                        return this.deny(entry, method, 'item quota exceeded', 'quota_exceeded');
                    throw error;
                }
            }
            default:
                throw new McpRpcError('Method not found', -32601);
        }
    }

    private deny(
        entry: Entry,
        method: string,
        reason: string,
        code: 'permission_denied' | 'quota_exceeded' = 'permission_denied',
    ): never {
        const now = this.now();
        this.options.onEvent(entry.record.ownerId, {
            pluginId: entry.record.pluginId,
            version: entry.record.version,
            kind: 'denied',
            detail: `${method}: ${reason}`,
        });
        entry.denied = entry.denied.filter((t) => now - t < DENIED_WINDOW_MS);
        entry.denied.push(now);
        if (entry.denied.length > DENIED_LIMIT) {
            const message = 'the plugin was disabled after too many denied requests';
            this.options.onEvent(entry.record.ownerId, {
                pluginId: entry.record.pluginId,
                version: entry.record.version,
                kind: 'disabled',
                detail: message,
            });
            this.options.onState(entry.record.ownerId, entry.record.pluginId, 'disabled', message);
            void this.remove(entry.record.pluginId);
        }
        throw new McpRpcError(code, PLUGIN_RPC_ERRORS[code], { code });
    }

    // ───────────── 停止、崩溃、空闲、内存 ─────────────

    private armIdle(entry: Entry): void {
        if (entry.idleTimer) clearTimeout(entry.idleTimer);
        entry.idleTimer = setTimeout(
            () => void this.stop(entry.record.pluginId, 'idle'),
            this.options.idleMs ?? 600_000,
        );
        entry.idleTimer.unref();
    }

    private async stopProcess(entry: Entry): Promise<void> {
        const client = entry.client;
        entry.expectedStop = true;
        entry.client = null;
        entry.measuredRss = null;
        if (entry.idleTimer) clearTimeout(entry.idleTimer);
        await client?.shutdown(this.options.graceMs ?? 5000, this.options.termMs ?? 2000);
    }

    private async onClose(entry: Entry, client: StdioMcpClient, reason: string): Promise<void> {
        if (entry.client !== client) return; // 已经是计划内的停止或已被替换
        entry.client = null;
        if (entry.expectedStop || this.entries.get(entry.record.pluginId) !== entry) return;
        const now = this.now();
        entry.crashes = entry.crashes.filter((t) => now - t < CRASH_WINDOW_MS);
        entry.crashes.push(now);
        const tail = redactSecrets(client.stderrTail, entry.secretValues).slice(-500);
        this.options.onEvent(entry.record.ownerId, {
            pluginId: entry.record.pluginId,
            version: entry.record.version,
            kind: 'crashed',
            detail: `${reason}${tail ? ` — ${tail}` : ''}`.slice(0, 1000),
        });
        this.options.registry.replaceGroup(this.groupOf(entry.record.pluginId), []);
        entry.registered = false;
        if (entry.crashes.length >= CRASH_LIMIT) {
            const message = `the plugin crashed ${CRASH_LIMIT} times within 5 minutes`;
            entry.state = 'error';
            entry.error = message;
            this.options.onState(entry.record.ownerId, entry.record.pluginId, 'error', message);
            return;
        }
        // 重新拉起并重新注册;失败按启动失败处理
        entry.state = 'starting';
        try {
            const next = await this.ensureRunning(entry);
            this.register(entry, await next.listTools());
            this.armIdle(entry);
        } catch (error) {
            await this.fail(entry, error);
        }
    }

    private async fail(entry: Entry, error: unknown): Promise<void> {
        const message = redactSecrets(error instanceof Error ? error.message : String(error), entry.secretValues);
        entry.state = 'error';
        entry.error = message;
        this.options.registry.replaceGroup(this.groupOf(entry.record.pluginId), []);
        entry.registered = false;
        this.options.onState(entry.record.ownerId, entry.record.pluginId, 'error', message);
        await this.stopProcess(entry);
        entry.state = 'error';
    }

    private startMemoryMonitor(): void {
        if (this.memoryTimer) return;
        this.memoryTimer = setInterval(() => void this.checkMemory(), 30_000);
        this.memoryTimer.unref();
    }

    /** 读各运行中插件的 RSS(Linux /proc、macOS ps;Windows 只用心跳自报),超过用户设的阈值两次就停止。 */
    async checkMemory(): Promise<void> {
        for (const entry of [...this.entries.values()]) {
            const pid = entry.client?.pid;
            if (!entry.client || pid === undefined) continue;
            const measured = await (this.options.readRss ?? readRss)(pid).catch(() => null);
            if (measured !== null) entry.measuredRss = measured;
            const limit = ((entry.record.settings[RUNTIME_SETTINGS_KEY] ?? {}) as PluginRuntimeSettings)
                .memoryThresholdMiB;
            if (!limit) continue;
            const rss = measured ?? entry.reportedRss;
            if (rss !== null && rss > limit * 1024 * 1024) entry.overThreshold += 1;
            else entry.overThreshold = 0;
            if (entry.overThreshold >= 2) {
                entry.overThreshold = 0;
                this.options.onEvent(entry.record.ownerId, {
                    pluginId: entry.record.pluginId,
                    version: entry.record.version,
                    kind: 'memory-threshold',
                    detail: `rss above ${limit} MiB`,
                });
                await this.stopProcess(entry);
                entry.state = 'idle';
            }
        }
    }
}

export class PluginStartError extends Error {
    override readonly name = 'PluginStartError';
}

function hostOf(input: unknown): string | null {
    const url = (input as { url?: unknown } | null)?.url;
    if (typeof url !== 'string') return null;
    try {
        return new URL(url).hostname.toLowerCase();
    } catch {
        return null;
    }
}

async function readRss(pid: number): Promise<number | null> {
    if (process.platform === 'linux') {
        const status = readFileSync(`/proc/${pid}/status`, 'utf8');
        const match = /^VmRSS:\s+(\d+) kB/m.exec(status);
        return match ? Number(match[1]) * 1024 : null;
    }
    if (process.platform === 'darwin') {
        const { stdout } = await execFileAsync('ps', ['-o', 'rss=', '-p', String(pid)]);
        const kb = Number(stdout.trim());
        return Number.isFinite(kb) && kb > 0 ? kb * 1024 : null;
    }
    return null; // Windows:只用插件自报的心跳
}
