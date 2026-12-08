// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 渠道运行器(ADR 0022):启动已启用的渠道,按顺序处理入站消息——去重 → 过滤(群聊、未绑定、非主人)→ 限流 →
// 指令 / 审批回复 → 排队交给 runner;把审批请求与回答推给主人。一个渠道出错只影响它自己(按指数退避重启)。
// 日志只记渠道 id、原因、类型与长度;不记外部账号、正文、令牌与 replyContext。
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import {
    type ApprovalVia,
    DEFAULT_APPROVAL_TIMEOUT_MS,
    type EventBus,
    RunConflictError,
    type RunManager,
} from '@fatcat-ai/agent';
import {
    allocateApprovalCode,
    backoffDelay,
    type ChannelAdapter,
    type ChannelContext,
    type ChannelErrorReport,
    type ChannelTarget,
    type InboundMessage,
    formatMapLeaf,
    formatMapPage,
    MAP_PAGE_SIZE,
    type MapReply,
    markdownToPlainText,
    parseCommand,
    parseMapReply,
    SlidingWindow,
    splitMessage,
} from '../index.js';
import { composeUntrustedBlocks } from '@fatcat-ai/tools';
import type { SecretStore } from '@fatcat-ai/providers';
import type {
    ApprovalWarning,
    Channel,
    ChannelKind,
    ChannelPairing,
    ChannelState,
    ChannelStatus,
    EventEnvelope,
    Item,
} from '@fatcat-ai/shared';
import type { ChannelRecord, ModelProfileRecord, Repositories } from '@fatcat-ai/storage';

/** 中枢写日志只用这两个方法;服务器传 pino 的 logger(ADR 0050 第 2 节)。 */
export interface ChannelLogger {
    info(fields: Record<string, unknown>, msg: string): void;
    warn(fields: Record<string, unknown>, msg: string): void;
}

/** 按渠道类型创建适配器;没有注册的类型启用后显示 error(adapter_unavailable)。 */
export type AdapterFactory = (channel: ChannelRecord) => ChannelAdapter;

export interface ChannelHubOptions {
    repos: Repositories;
    runs: RunManager;
    bus: EventBus;
    secrets: SecretStore;
    /** 这一轮用的模型配置档(会话选的,否则默认的);没有可用的配置档或缺密钥时抛错。由服务器的会话路由提供。 */
    resolveProfile: (ownerId: string, sessionProfileId: string | null) => ModelProfileRecord;
    /** 删除会话:停掉运行、删行、删附件,与 DELETE /sessions 相同。由服务器提供。 */
    removeSessions: (ownerId: string, sessionIds: readonly string[], warn: (err: unknown) => void) => Promise<number>;
    logger: ChannelLogger;
    sourceUrl: string;
    adapters?: Partial<Record<ChannelKind, AdapterFactory>>;
    now?: () => Date;
    random?: () => number;
}

export const PAIRING_TTL_MS = 10 * 60 * 1000;
export const MAX_PAIRING_FAILURES = 5;
export const OWNER_MESSAGES_PER_MINUTE = 20;
/** 会被忽略的消息(陌生人、群聊)每分钟最多写这么多条去重记录,超出只计数。 */
export const IGNORED_MESSAGES_PER_MINUTE = 120;
export const MAX_QUEUE = 5;
/** `/map` 应答窗口:最近一次有效应答后 5 分钟(ADR 0029 第 5 节)。 */
export const MAP_WINDOW_MS = 5 * 60 * 1000;
export const INBOX_RETENTION_MS = 3 * 24 * 60 * 60 * 1000;
export const STOP_TIMEOUT_MS = 5000;
/** 降级提醒:10 分钟内 3 次提醒一次,恢复正常后才会再提醒(ADR 0017 第 5 节)。 */
export const DEGRADED_WINDOW_MS = 10 * 60 * 1000;
export const DEGRADED_THRESHOLD = 3;

export const REPLIES = {
    bound: '已绑定。之后这里的私聊消息会交给助手处理;发送 /help 查看指令。',
    alreadyBound: '这个渠道已经绑定。如需更换主人,请先在 Web「设置 → 渠道」解除绑定。',
    tooFast: '太快了,请稍后再发。',
    busy: '上一条还没处理完,这条没有处理,请稍后再发。',
    noSuchApproval: '没有这个待确认项。',
    alreadyHandled: '已处理。',
    approved: '已确认。',
    rejected: '已拒绝。',
    newSession: '已开始新会话。',
    cleared: '已清空本渠道的当前会话,消息已删除。记忆没有删除。',
    textOnly: '暂时只能看文字,请发文字消息。',
    noModel: '还没有可用的模型配置档,请先在 Web「设置 → 模型与语音 → 概览与模型」添加。',
    failed: '这一轮没有完成,请在 Web 查看详情。',
    empty: '(没有文字回答,请在 Web 查看详情。)',
    degraded: '最近几次回答的记忆召回不完整(检索超时或出错),可以在 Web 查看详情。',
    mapGone: '这一项已经不存在,已刷新列表。',
    mapNoSuchIndex: '没有这个编号。',
    mapAtTop: '已经在顶层。发 /map 重新查看。',
    mapNoNext: '已经是最后一页。',
    mapNoPrev: '已经是第一页。',
    help: [
        '可用指令:',
        '/new 开始新会话',
        '/clear 或「清空」清空本渠道的当前会话(记忆不会删除)',
        '/map 浏览知识地图(之后回复编号、0 返回、「下一页」)',
        '/source 源代码地址',
        '/help 显示这条帮助',
        '需要确认的操作会发来短码,回复「确认 K7」或「拒绝 K7」(K7 换成收到的短码)。',
    ].join('\n'),
} as const;

/** 主人的话 + 别人写的内容(按不可信内容标出,ADR 0022 第 5 节)。拼装与剥离的格式定义在 @fatcat-ai/tools。 */
export function composeUserText(message: InboundMessage): string {
    const own = message.text.trim() || message.voice?.transcript.trim() || '';
    return composeUntrustedBlocks(
        own,
        message.quoted.map((q) => ({ kind: q.kind, text: q.text })),
    );
}

export function pairingHash(channelId: string, code: string): string {
    return createHash('sha256').update(`${channelId}:${code}`).digest('hex');
}

/** 外部账号只返回末 4 位。 */
export function maskExternalId(id: string): string {
    return `****${id.slice(-4)}`;
}

export function toChannel(record: ChannelRecord): Channel {
    return {
        id: record.id,
        kind: record.kind,
        label: record.label,
        enabled: record.enabled,
        sessionId: record.sessionId,
        binding: record.binding
            ? { maskedExternalUserId: maskExternalId(record.binding.externalUserId), boundAt: record.binding.boundAt }
            : null,
        notifyDegraded: record.notifyDegraded,
        // 只返回 AppID;AppSecret 与它的引用都不出服务器(ADR 0052 第 2 节)
        ...(record.kind === 'qq' ? { qq: { appId: record.config.appId ?? null } } : {}),
        // 只返回用户名与代理地址;Bot Token 与它的引用都不出服务器(ADR 0059 第 2 节)
        ...(record.kind === 'telegram'
            ? {
                  telegram: {
                      botUsername: record.config.botUsername ?? null,
                      proxyUrl: record.config.proxyUrl ?? null,
                  },
              }
            : {}),
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
    };
}

interface PendingCode {
    callId: string;
    expiresAt: number;
}

/**
 * 审批提醒:有警告时每条 warning.message 单独一行(「注意:…」);过长时只截断警告,「回复…」一句不截断。
 * 因为长度整条丢掉了 N 条警告时,再加一行「还有 N 条警告,请在 Web 查看。」(这一行同样不截断)。
 */
export function approvalReminder(
    summary: string,
    code: string,
    minutes: number,
    warnings: readonly Pick<ApprovalWarning, 'message'>[] | undefined,
    maxBytes: number,
): string {
    const head = `需要确认:${summary}。`;
    const tail = `回复「确认 ${code}」或「拒绝 ${code}」,${minutes} 分钟内有效。`;
    if (!warnings?.length) return `${head}${tail}`;
    const lines = warnings.map((w) => `注意:${w.message}`);
    const full = [head, ...lines, tail].join('\n');
    if (Buffer.byteLength(full) <= maxBytes) return full;
    const budget = maxBytes - Buffer.byteLength(head) - Buffer.byteLength(tail) - 2;
    if (budget < Buffer.byteLength(NO_ROOM_FOR_WARNINGS)) return [head, NO_ROOM_FOR_WARNINGS, tail].join('\n');
    let fit = fitWarnings(lines, budget);
    if (fit.dropped > 0) {
        // 先给「还有 N 条」留出位置(按最多 lines.length 条估算位数),再重排一次
        const noteSize = Buffer.byteLength(MORE_WARNINGS(lines.length)) + 1;
        if (budget < noteSize) return [head, NO_ROOM_FOR_WARNINGS, tail].join('\n');
        fit = fitWarnings(lines, budget - noteSize);
        if (fit.dropped > 0) fit.kept.push(MORE_WARNINGS(fit.dropped));
    }
    return [head, ...fit.kept, tail].join('\n');
}

/** 按顺序放入整行警告;放不下的那一行被截断并算作保留,后面没放进去的才算「丢弃」。 */
function fitWarnings(lines: readonly string[], budget: number): { kept: string[]; dropped: number } {
    let used = 0;
    const kept: string[] = [];
    for (const [i, line] of lines.entries()) {
        const size = Buffer.byteLength(line) + 1;
        if (used + size <= budget) {
            kept.push(line);
            used += size;
            continue;
        }
        const room = budget - used - Buffer.byteLength('…') - 1;
        if (room > 0) {
            kept.push(`${cutBytes(line, room)}…`);
            return { kept, dropped: lines.length - i - 1 };
        }
        return { kept, dropped: lines.length - i };
    }
    return { kept, dropped: 0 };
}

const NO_ROOM_FOR_WARNINGS = '注意:有安全警告,请在 Web 查看。';
const MORE_WARNINGS = (n: number) => `还有 ${n} 条警告,请在 Web 查看。`;

function cutBytes(text: string, max: number): string {
    let out = '';
    let size = 0;
    for (const ch of text) {
        size += Buffer.byteLength(ch);
        if (size > max) break;
        out += ch;
    }
    return out;
}

/** `/map` 的一层列表;页内容现取,不缓存正文。 */
interface MapLevel {
    parent: { id: string; title: string } | null;
    page: number;
    /** cursors[i] 是第 i 页的游标(第 0 页为 undefined);根层不用。 */
    cursors: (string | undefined)[];
    entries: Item[];
    hasNext: boolean;
}

interface MapState {
    expiresAt: number;
    levels: MapLevel[];
}

interface Runtime {
    /** `/map` 状态:只在内存里,重启即忘(ADR 0029 第 5 节)。 */
    map: MapState | null;
    channelId: string;
    ownerId: string;
    adapter: ChannelAdapter | null;
    controller: AbortController | null;
    state: ChannelState;
    lastError: ChannelStatus['lastError'];
    retryAt: string | null;
    lastInboundAt: string | null;
    ignoredCount: number;
    rateLimitedCount: number;
    attempt: number;
    retryTimer: NodeJS.Timeout | null;
    limiter: SlidingWindow;
    /** 被忽略的消息的渠道级上限;超出时只计数,不写去重表。 */
    ignoredLimiter: SlidingWindow;
    /** 本分钟内已经回复过「太快了」。 */
    tooFastSentAt: number | null;
    /** message 为 null 表示「清空」:和普通消息排在同一个队列里,按顺序执行。 */
    queue: { message: InboundMessage | null; target: ChannelTarget }[];
    draining: Promise<void> | null;
    codes: Map<string, PendingCode>;
    /** 已在别处(Web 等)处理的短码 → 原审批的过期时间;只在进程内存里,到期即忘。 */
    handled: Map<string, number>;
    degradedAt: number[];
    degradedAlerted: boolean;
    degradedRuns: Set<string>;
    /** 清空会话后,正在进行的那一轮不再把回答发回渠道。 */
    suppressOutbound: boolean;
    /** 最近一次主人消息的回复目标(推送审批请求时使用)。 */
    target: ChannelTarget | null;
    unsubscribe: (() => void) | null;
}

export class ChannelHub {
    private readonly runtimes = new Map<string, Runtime>();
    private readonly now: () => Date;
    private readonly random: () => number;

    constructor(private readonly options: ChannelHubOptions) {
        this.now = options.now ?? (() => new Date());
        this.random = options.random ?? Math.random;
    }

    private runtime(channel: Pick<ChannelRecord, 'id' | 'ownerId'>): Runtime {
        let rt = this.runtimes.get(channel.id);
        if (!rt) {
            rt = {
                channelId: channel.id,
                ownerId: channel.ownerId,
                map: null,
                adapter: null,
                controller: null,
                state: 'stopped',
                lastError: null,
                retryAt: null,
                lastInboundAt: null,
                ignoredCount: 0,
                rateLimitedCount: 0,
                attempt: 0,
                retryTimer: null,
                limiter: new SlidingWindow(OWNER_MESSAGES_PER_MINUTE, 60_000, () => this.now().getTime()),
                ignoredLimiter: new SlidingWindow(IGNORED_MESSAGES_PER_MINUTE, 60_000, () => this.now().getTime()),
                tooFastSentAt: null,
                queue: [],
                draining: null,
                codes: new Map(),
                handled: new Map(),
                degradedAt: [],
                degradedAlerted: false,
                degradedRuns: new Set(),
                suppressOutbound: false,
                target: null,
                unsubscribe: null,
            };
            this.runtimes.set(channel.id, rt);
        }
        return rt;
    }

    private get log(): ChannelLogger {
        return this.options.logger;
    }

    /** 启动时:启动所有已启用的渠道。 */
    startAll(): void {
        for (const channel of this.options.repos.channels.allEnabled()) void this.start(channel);
    }

    /** 新建 / 修改渠道之后:启用的渠道启动,停用的停止。 */
    async apply(channel: ChannelRecord): Promise<void> {
        const rt = this.runtimes.get(channel.id);
        const active = rt && rt.state !== 'stopped';
        if (channel.enabled && !active) await this.start(channel);
        else if (!channel.enabled && active) await this.stop(channel.id);
    }

    /** 重新扫码之后:停止并按新配置重新启动(停用的渠道只停止)。 */
    async restart(channel: ChannelRecord): Promise<void> {
        await this.stop(channel.id);
        if (channel.enabled) await this.start(channel);
    }

    /** 删除渠道:停止并忘掉运行状态。 */
    async remove(channelId: string): Promise<void> {
        await this.stop(channelId);
        this.runtimes.delete(channelId);
    }

    async stopAll(): Promise<void> {
        await Promise.all([...this.runtimes.keys()].map((id) => this.stop(id)));
    }

    status(channel: Pick<ChannelRecord, 'id' | 'ownerId'>): ChannelStatus {
        const rt = this.runtimes.get(channel.id);
        return {
            state: rt?.state ?? 'stopped',
            lastError: rt?.lastError ?? null,
            retryAt: rt?.retryAt ?? null,
            lastInboundAt: rt?.lastInboundAt ?? null,
            ignoredCount: rt?.ignoredCount ?? 0,
            rateLimitedCount: rt?.rateLimitedCount ?? 0,
        };
    }

    /** 新的配对码(作废上一个);明文只返回这一次,库里只存哈希。 */
    createPairing(channel: ChannelRecord): ChannelPairing {
        const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
        const expiresAt = new Date(this.now().getTime() + PAIRING_TTL_MS);
        this.options.repos.channels.setPairing(channel.id, pairingHash(channel.id, code), expiresAt);
        return { code, expiresAt: expiresAt.toISOString() };
    }

    /** 解除绑定后:待审批的短码一并作废。 */
    unbound(channelId: string): void {
        const rt = this.runtimes.get(channelId);
        if (!rt) return;
        rt.codes.clear();
        rt.handled.clear();
        rt.map = null;
        rt.target = null;
        rt.queue.length = 0;
    }

    /** 每日维护:清理 3 天前的去重记录。 */
    pruneInbox(): number {
        return this.options.repos.channels.pruneInbox(new Date(this.now().getTime() - INBOX_RETENTION_MS));
    }

    /** 等待某个渠道排队的消息都处理完(测试与优雅退出用)。 */
    async idle(channelId?: string): Promise<void> {
        const ids = channelId ? [channelId] : [...this.runtimes.keys()];
        for (const id of ids) {
            while (this.runtimes.get(id)?.draining) await this.runtimes.get(id)!.draining;
        }
    }

    private setError(rt: Runtime, error: ChannelErrorReport): void {
        rt.lastError = { code: error.code, message: error.message, at: this.now().toISOString() };
    }

    private async start(channel: ChannelRecord): Promise<void> {
        const rt = this.runtime(channel);
        if (rt.retryTimer) clearTimeout(rt.retryTimer);
        rt.retryTimer = null;
        rt.retryAt = null;
        const factory = this.options.adapters?.[channel.kind];
        if (!factory) {
            rt.state = 'error';
            this.setError(rt, {
                code: 'adapter_unavailable',
                message: 'This channel type is not available on this server yet.',
            });
            return;
        }
        rt.state = 'starting';
        const adapter = factory(channel);
        const controller = new AbortController();
        rt.adapter = adapter;
        rt.controller = controller;
        rt.unsubscribe ??= this.options.bus.subscribe(channel.ownerId, (envelope, runId) =>
            this.onEvent(rt, envelope, runId),
        );
        const ctx: ChannelContext = {
            channelId: channel.id,
            receive: (message) => this.receive(rt, message),
            report: (state, error) => this.report(rt, adapter, state, error),
            secrets: {
                resolve: (ref) => this.options.secrets.resolve(ref),
                protect: (value) => this.options.secrets.protect(value),
            },
            log: {
                info: (fields, msg) => this.log.info({ ...fields, channelId: channel.id }, msg),
                warn: (fields, msg) => this.log.warn({ ...fields, channelId: channel.id }, msg),
            },
            signal: controller.signal,
        };
        try {
            await adapter.start(ctx);
            if (rt.adapter !== adapter) return;
            if (rt.state === 'starting') rt.state = 'running';
            rt.attempt = 0;
            this.log.info({ channelId: channel.id, kind: channel.kind }, 'channel started');
        } catch (error) {
            if (rt.adapter !== adapter) return;
            this.restartLater(rt, adapter, {
                code: 'start_failed',
                message: error instanceof Error ? error.message.slice(0, 200) : 'The channel failed to start.',
            });
        }
    }

    private report(rt: Runtime, adapter: ChannelAdapter, state: ChannelState, error?: ChannelErrorReport): void {
        if (rt.adapter !== adapter) return;
        if (error) this.setError(rt, error);
        if (state === 'backoff' || state === 'error') {
            this.restartLater(rt, adapter, error ?? { code: 'channel_error', message: 'The channel failed.' });
            return;
        }
        rt.state = state;
        if (state === 'running') rt.attempt = 0;
        this.log.info({ channelId: rt.channelId, state, code: error?.code ?? null }, 'channel state');
    }

    /** 指数退避重启(ADR 0022 第 8 节);needs-login 不重试。 */
    private restartLater(rt: Runtime, adapter: ChannelAdapter, error: ChannelErrorReport): void {
        this.setError(rt, error);
        rt.controller?.abort();
        rt.adapter = null;
        void adapter.stop().catch(() => undefined);
        const delay = backoffDelay(rt.attempt++, this.random);
        rt.state = 'backoff';
        rt.retryAt = new Date(this.now().getTime() + delay).toISOString();
        this.log.warn({ channelId: rt.channelId, code: error.code, delayMs: delay }, 'channel restarting');
        rt.retryTimer = setTimeout(() => {
            rt.retryTimer = null;
            const channel = this.options.repos.channels.byId(rt.channelId);
            if (channel?.enabled) void this.start(channel);
        }, delay);
        rt.retryTimer.unref?.();
    }

    private async stop(channelId: string): Promise<void> {
        const rt = this.runtimes.get(channelId);
        if (!rt) return;
        if (rt.retryTimer) clearTimeout(rt.retryTimer);
        rt.retryTimer = null;
        rt.retryAt = null;
        rt.controller?.abort();
        rt.unsubscribe?.();
        rt.unsubscribe = null;
        const adapter = rt.adapter;
        rt.adapter = null;
        rt.controller = null;
        rt.queue.length = 0;
        rt.codes.clear();
        rt.handled.clear();
        rt.map = null;
        rt.state = 'stopped';
        if (adapter) {
            let timer: NodeJS.Timeout | undefined;
            await Promise.race([
                adapter.stop().catch(() => undefined),
                new Promise<void>((resolve) => {
                    timer = setTimeout(resolve, STOP_TIMEOUT_MS);
                    timer.unref?.();
                }),
            ]);
            clearTimeout(timer);
        }
    }

    private ignore(rt: Runtime, reason: string): void {
        rt.ignoredCount += 1;
        this.log.info({ channelId: rt.channelId, reason }, 'channel message ignored');
    }

    /** rethrow:任务推送用,发送失败时抛给调用方(任务运行记失败,ADR 0052 第 1 节第 5 条);其余只记错误。 */
    private async send(
        rt: Runtime,
        target: ChannelTarget,
        markdown: string,
        plain = false,
        rethrow = false,
    ): Promise<void> {
        const adapter = rt.adapter;
        if (!adapter) return;
        const { markup, maxTextBytes } = adapter.capabilities;
        // plain:已经是纯文本(如 /map 列表,里面有不可信标题),不再按 Markdown 转换
        const text = markup === 'none' && !plain ? markdownToPlainText(markdown) : markdown;
        try {
            for (const part of splitMessage(text, maxTextBytes)) await adapter.send(target, { text: part });
        } catch (error) {
            this.setError(rt, {
                code: 'send_failed',
                message: error instanceof Error ? error.message.slice(0, 200) : 'Sending failed.',
            });
            this.log.warn({ channelId: rt.channelId, length: text.length }, 'channel send failed');
            if (rethrow) throw error;
        }
    }

    /**
     * 定时任务的推送(ADR 0034 第 3 节):只发给这个渠道已绑定的主人,不接受任何别的目标。
     * 审批已由调用方(channel.push 工具)完成;渠道没有运行、没有绑定或不属于主人时抛错。
     */
    async push(ownerId: string, channelId: string, markdown: string): Promise<void> {
        const channel = this.options.repos.channels.get(ownerId, channelId);
        const rt = this.runtimes.get(channelId);
        if (!channel?.enabled || !channel.binding || !rt?.adapter) {
            throw new Error('the channel is not running or has no bound owner account');
        }
        // 只发给绑定的主人:rt.target 与绑定账号不一致时退回绑定账号
        const target =
            rt.target?.externalUserId === channel.binding.externalUserId
                ? rt.target
                : { externalUserId: channel.binding.externalUserId };
        await this.send(rt, target, markdown, false, true);
    }

    /** 入站消息:去重 → 过滤 → 限流 → 指令或排队(ADR 0022 第 3、4、8 节)。 */
    private async receive(rt: Runtime, message: InboundMessage): Promise<void> {
        const { channels } = this.options.repos;
        if (!rt.adapter) return;
        const channel = channels.byId(rt.channelId);
        if (!channel) return;
        // 带引用的消息即使正文整条是「确认 K7」也不算审批,按普通消息处理(ADR 0022 第 5 节)
        const parsed = parseCommand(message.text);
        const command = parsed?.type === 'approval' && message.quoted.length > 0 ? null : parsed;
        // 一定会被忽略的消息(群聊、未绑定时的非绑定指令或错误的绑定码、非主人)超过渠道级上限时只计数,不写去重表
        const ignoreReason =
            message.chat !== 'direct'
                ? 'group'
                : !channel.binding
                  ? command?.type === 'bind'
                      ? this.pairingValid(channel, command.code)
                          ? null
                          : 'bad-code'
                      : 'unbound'
                  : channel.binding.externalUserId !== message.externalUserId
                    ? 'not-owner'
                    : null;
        if (ignoreReason && !rt.ignoredLimiter.take()) {
            rt.ignoredCount += 1;
            // 失败次数照常累计:超过上限不能绕过 5 次锁定
            if (ignoreReason === 'bad-code') this.failPairing(channel);
            return;
        }
        // 去重在过滤之前:被忽略的消息也会去重
        if (!channels.recordInbound(rt.channelId, message.externalMessageId)) {
            this.log.info({ channelId: rt.channelId, reason: 'duplicate' }, 'channel message dropped');
            return;
        }
        rt.lastInboundAt = this.now().toISOString();
        if (ignoreReason) {
            if (ignoreReason === 'bad-code') this.failPairing(channel);
            return this.ignore(rt, ignoreReason);
        }
        const target: ChannelTarget = {
            externalUserId: message.externalUserId,
            ...(message.replyContext ? { replyContext: message.replyContext } : {}),
        };
        if (!channel.binding) {
            if (command?.type === 'bind') return this.bind(rt, channel, message.externalUserId, target);
            return;
        }

        // 主人的私聊消息(指令也计入限流)
        if (!rt.limiter.take()) {
            rt.rateLimitedCount += 1;
            const nowMs = this.now().getTime();
            if (rt.tooFastSentAt === null || nowMs - rt.tooFastSentAt >= 60_000) {
                rt.tooFastSentAt = nowMs;
                await this.send(rt, target, REPLIES.tooFast);
            }
            return;
        }
        rt.target = target;
        this.log.info(
            { channelId: rt.channelId, type: command?.type ?? 'text', length: message.text.length },
            'channel message',
        );
        if (!command && message.quoted.length === 0 && rt.map) {
            if (rt.map.expiresAt <= this.now().getTime()) rt.map = null;
            else {
                const reply = parseMapReply(message.text);
                if (reply) return this.mapReply(rt, target, reply);
            }
        }
        switch (command?.type) {
            case 'map':
                return this.mapStart(rt, target);
            case 'bind':
                return this.send(rt, target, REPLIES.alreadyBound);
            case 'approval':
                return this.approve(rt, target, command.decision, command.code);
            case 'new': {
                const session = this.options.repos.sessions.create(channel.ownerId, { title: channel.label });
                channels.setSession(channel.id, session.id);
                return this.send(rt, target, REPLIES.newSession);
            }
            case 'clear':
                return this.requestClear(rt, channel, target);
            case 'source':
                return this.send(rt, target, this.options.sourceUrl);
            case 'help':
                return this.send(rt, target, REPLIES.help);
            default:
                break;
        }
        if (!composeUserText(message)) return this.send(rt, target, REPLIES.textOnly);
        if (rt.draining && rt.queue.length >= MAX_QUEUE) return this.send(rt, target, REPLIES.busy);
        rt.queue.push({ message, target });
        // 不等这一轮结束:审批回复要能在这一轮等待审批时进来
        rt.draining ??= this.drain(rt).finally(() => {
            rt.draining = null;
        });
    }

    private mapOwnerItem(rt: Runtime, id: string): Item | null {
        const item = this.options.repos.items.get(rt.ownerId, id);
        return item && !item.deletedAt ? item : null;
    }

    /**
     * 读一页(只读主人的条目;隐藏的历史版本不列出)。子层先按页大小取、再过滤隐藏项,
     * 所以一页可能少于 9 项(「下一页」仍按游标是否有后续判断),不影响正确性。
     */
    private mapLoad(rt: Runtime, level: MapLevel, page: number): void {
        const { items } = this.options.repos;
        const visible = (list: Item[]) => list.filter((i) => (i.meta as { hidden?: unknown } | null)?.hidden !== true);
        level.page = page;
        if (!level.parent) {
            const all = visible(items.roots(rt.ownerId));
            level.entries = all.slice(page * MAP_PAGE_SIZE, (page + 1) * MAP_PAGE_SIZE);
            level.hasNext = all.length > (page + 1) * MAP_PAGE_SIZE;
            return;
        }
        const result = items.children(rt.ownerId, level.parent.id, {
            limit: MAP_PAGE_SIZE,
            sort: 'position',
            ...(level.cursors[page] ? { cursor: level.cursors[page] } : {}),
        });
        level.entries = visible(result.items);
        level.hasNext = result.nextCursor !== null;
        if (result.nextCursor) level.cursors[page + 1] = result.nextCursor;
    }

    private mapRender(level: MapLevel, state: MapState): string {
        return formatMapPage({
            path: state.levels.flatMap((l) => (l.parent ? [l.parent.title] : [])),
            entries: level.entries.map((e) => ({ title: e.title, count: e.kind === 'category' ? e.contentCount : 0 })),
            page: level.page,
            hasPrev: level.page > 0,
            hasNext: level.hasNext,
        });
    }

    private mapStart(rt: Runtime, target: ChannelTarget): Promise<void> {
        const level: MapLevel = { parent: null, page: 0, cursors: [], entries: [], hasNext: false };
        this.mapLoad(rt, level, 0);
        rt.map = { expiresAt: this.now().getTime() + MAP_WINDOW_MS, levels: [level] };
        return this.send(rt, target, this.mapRender(level, rt.map), true);
    }

    /** `/map` 窗口里的应答。回复不写入会话,也不进模型。 */
    private async mapReply(rt: Runtime, target: ChannelTarget, reply: MapReply): Promise<void> {
        const state = rt.map!;
        state.expiresAt = this.now().getTime() + MAP_WINDOW_MS;
        const level = state.levels[state.levels.length - 1]!;
        const show = (text: string) => this.send(rt, target, text, true);
        switch (reply.type) {
            case 'back': {
                if (state.levels.length === 1) return show(REPLIES.mapAtTop);
                state.levels.pop();
                const parent = state.levels[state.levels.length - 1]!;
                this.mapLoad(rt, parent, parent.page);
                return show(this.mapRender(parent, state));
            }
            case 'next':
            case 'prev': {
                if (reply.type === 'next' ? !level.hasNext : level.page === 0)
                    return show(reply.type === 'next' ? REPLIES.mapNoNext : REPLIES.mapNoPrev);
                this.mapLoad(rt, level, level.page + (reply.type === 'next' ? 1 : -1));
                return show(this.mapRender(level, state));
            }
            case 'open': {
                const entry = level.entries[reply.index - 1];
                if (!entry) return show(REPLIES.mapNoSuchIndex);
                const item = this.mapOwnerItem(rt, entry.id);
                if (!item) {
                    this.mapLoad(rt, level, level.page);
                    return show(`${REPLIES.mapGone}\n${this.mapRender(level, state)}`);
                }
                if (item.kind === 'content' && item.childCount === 0) {
                    return show(formatMapLeaf({ title: item.title, type: item.type, summary: item.summary }));
                }
                const next: MapLevel = {
                    parent: { id: item.id, title: item.title },
                    page: 0,
                    cursors: [],
                    entries: [],
                    hasNext: false,
                };
                this.mapLoad(rt, next, 0);
                state.levels.push(next);
                return show(this.mapRender(next, state));
            }
        }
    }

    /** 配对码是否正确、未过期、未被锁定(只读,不计数)。 */
    private pairingValid(channel: ChannelRecord, code: string): boolean {
        const pairing = this.options.repos.channels.getPairing(channel.id);
        if (!pairing) return false;
        const expected = Buffer.from(pairing.codeHash, 'hex');
        const actual = Buffer.from(pairingHash(channel.id, code), 'hex');
        return (
            Date.parse(pairing.expiresAt) > this.now().getTime() &&
            pairing.failedAttempts < MAX_PAIRING_FAILURES &&
            expected.length === actual.length &&
            timingSafeEqual(expected, actual)
        );
    }

    /** 失败计数;没有配对码或已过期时不计数(ADR 0022 第 14 节),累计 5 次后作废,需要在 Web 重新生成。 */
    private failPairing(channel: ChannelRecord): void {
        const { channels } = this.options.repos;
        const pairing = channels.getPairing(channel.id);
        if (!pairing || Date.parse(pairing.expiresAt) <= this.now().getTime()) return;
        channels.failPairing(channel.id);
        if (pairing.failedAttempts + 1 >= MAX_PAIRING_FAILURES) channels.deletePairing(channel.id);
    }

    /** 码错误的绑定消息在 receive 里已按「忽略」处理;走到这里的码是对的。 */
    private bind(rt: Runtime, channel: ChannelRecord, sender: string, target: ChannelTarget) {
        const { channels } = this.options.repos;
        if (channels.bind(channel.id, sender)) {
            channels.deletePairing(channel.id);
            rt.target = target;
            this.log.info({ channelId: channel.id }, 'channel bound');
            return this.send(rt, target, REPLIES.bound);
        }
        this.failPairing(channel);
        this.log.info({ channelId: channel.id, reason: 'bind-conflict' }, 'channel pairing failed');
    }

    private approve(rt: Runtime, target: ChannelTarget, decision: 'approve' | 'reject', code: string) {
        const nowMs = this.now().getTime();
        this.purgeCodes(rt, nowMs);
        const pending = rt.codes.get(code);
        if (!pending) {
            // 只有「本渠道的审批在别处已处理」才说已处理;其余(不存在、过期、别的渠道、重启后)一律说没有
            return this.send(rt, target, rt.handled.has(code) ? REPLIES.alreadyHandled : REPLIES.noSuchApproval);
        }
        rt.codes.delete(code);
        const via: ApprovalVia = { channelId: rt.channelId };
        const outcome = this.options.runs.resolveApproval(rt.ownerId, pending.callId, decision, undefined, via);
        if (outcome !== 'resolved') return this.send(rt, target, REPLIES.alreadyHandled);
        return this.send(rt, target, decision === 'approve' ? REPLIES.approved : REPLIES.rejected);
    }

    private purgeCodes(rt: Runtime, nowMs: number): void {
        for (const [c, p] of rt.codes) if (p.expiresAt <= nowMs) rt.codes.delete(c);
        for (const [c, expiresAt] of rt.handled) if (expiresAt <= nowMs) rt.handled.delete(c);
    }

    /**
     * 「清空」排进同一个队列:先丢掉还没开始的消息、停掉进行中的运行,
     * 等这一轮结束后再删会话,之后的新消息落在新会话里。
     */
    private async requestClear(rt: Runtime, channel: ChannelRecord, target: ChannelTarget): Promise<void> {
        rt.suppressOutbound = true;
        rt.queue.length = 0;
        const { repos, runs } = this.options;
        const activeRunId = channel.sessionId
            ? repos.sessions.get(channel.ownerId, channel.sessionId)?.activeRunId
            : null;
        if (activeRunId) await runs.stop(activeRunId);
        rt.queue.push({ message: null, target });
        rt.draining ??= this.drain(rt).finally(() => {
            rt.draining = null;
        });
    }

    /** 只删除这个渠道当前的会话(停掉运行、删掉附件),不碰别的对话,也不删记忆。 */
    private async clearChannel(rt: Runtime, target: ChannelTarget): Promise<void> {
        const channel = this.options.repos.channels.byId(rt.channelId);
        if (channel?.sessionId) {
            await this.options.removeSessions(channel.ownerId, [channel.sessionId], (err) =>
                this.log.warn({ err, channelId: channel.id }, 'attachment cleanup failed'),
            );
        }
        rt.suppressOutbound = false;
        await this.send(rt, target, REPLIES.cleared);
    }

    private async drain(rt: Runtime): Promise<void> {
        for (let next = rt.queue.shift(); next; next = rt.queue.shift()) {
            try {
                if (next.message) await this.turn(rt, next.message, next.target);
                else await this.clearChannel(rt, next.target);
            } catch (error) {
                this.log.warn({ err: error, channelId: rt.channelId }, 'channel turn failed');
                await this.send(rt, next.target, REPLIES.failed);
            }
            if (!rt.adapter) return;
        }
    }

    /** 一轮:写进渠道的当前会话,等 runner 跑完,把最终回答降级后发回。 */
    private async turn(rt: Runtime, message: InboundMessage, target: ChannelTarget): Promise<void> {
        rt.suppressOutbound = false;
        const { repos, runs } = this.options;
        const channel = repos.channels.byId(rt.channelId);
        if (!channel?.binding) return;
        let sessionId = channel.sessionId;
        if (!sessionId || !repos.sessions.get(channel.ownerId, sessionId)) {
            sessionId = repos.sessions.create(channel.ownerId, { title: channel.label }).id;
            repos.channels.setSession(channel.id, sessionId);
        }
        // 转发 / 引用 / 链接卡片:置会话的 untrustedContentSeen,之后的对外发送类工具都需要审批(ADR 0016 第 7 节)
        if (message.quoted.length > 0) repos.sessions.markUntrusted(sessionId);
        let profile;
        try {
            const session = repos.sessions.get(channel.ownerId, sessionId);
            profile = this.options.resolveProfile(channel.ownerId, session?.modelProfileId ?? null);
        } catch {
            return this.send(rt, target, REPLIES.noModel);
        }
        const text = composeUserText(message);
        let started;
        for (let attempt = 0; ; attempt++) {
            try {
                started = runs.start({ ownerId: channel.ownerId, sessionId, profile, text });
                break;
            } catch (error) {
                // Web 正在同一会话里跑:等它结束再开始,不并发起第二轮
                if (!(error instanceof RunConflictError) || attempt >= 3) throw error;
                await this.waitForRun(channel.ownerId, error.activeRunId);
            }
        }
        const status = await this.waitForRun(channel.ownerId, started.runId);
        if (!rt.adapter || rt.suppressOutbound) return;
        // 这一轮进行中在 Web 解除或更换了绑定:回答不发给旧主人
        if (repos.channels.byId(rt.channelId)?.binding?.externalUserId !== target.externalUserId) return;
        if (status !== 'succeeded') return this.send(rt, target, REPLIES.failed);
        const reply = repos.messages.get(channel.ownerId, started.assistantMessageId);
        const answer = (reply?.parts ?? [])
            .map((p) => (p.type === 'text' ? p.text : ''))
            .join('')
            .trim();
        await this.send(rt, target, answer || REPLIES.empty);
    }

    /** 等待运行结束;返回最终状态。 */
    private waitForRun(ownerId: string, runId: string): Promise<string> {
        const { repos, bus } = this.options;
        return new Promise((resolve) => {
            const check = () => {
                const status = repos.runs.get(ownerId, runId)?.status;
                if (!status || status === 'succeeded' || status === 'failed' || status === 'cancelled') {
                    unsubscribe();
                    resolve(status ?? 'failed');
                }
            };
            const unsubscribe = bus.subscribe(ownerId, (envelope, id) => {
                if (id !== runId) return;
                const type = envelope.event.type;
                if (type === 'run-finished' || type === 'run-failed') check();
            });
            check();
        });
    }

    /** 审批请求推给主人;审批在别处处理后作废短码;连续降级时提醒(ADR 0022 第 6、7 节)。 */
    private onEvent(rt: Runtime, envelope: EventEnvelope, runId: string | null): void {
        const event = envelope.event;
        if (event.type === 'approval-resolved') {
            for (const [code, p] of rt.codes) {
                if (p.callId !== event.callId) continue;
                rt.codes.delete(code);
                rt.handled.set(code, p.expiresAt);
            }
            return;
        }
        if (event.type !== 'approval-required' && event.type !== 'memory-used' && event.type !== 'run-finished') {
            return;
        }
        const channel = this.options.repos.channels.byId(rt.channelId);
        if (!channel?.binding || !rt.adapter || envelope.sessionId === null) return;
        if (envelope.sessionId !== channel.sessionId) return;
        const target = rt.target ?? { externalUserId: channel.binding.externalUserId };
        if (event.type === 'approval-required') {
            this.purgeCodes(rt, this.now().getTime());
            // 避开「已处理」的短码,免得旧短码误指向新的审批
            const code = allocateApprovalCode(new Set([...rt.codes.keys(), ...rt.handled.keys()]), this.random);
            if (!code) return;
            const expiresAt = event.expiresAt
                ? Date.parse(event.expiresAt)
                : this.now().getTime() + DEFAULT_APPROVAL_TIMEOUT_MS;
            rt.codes.set(code, { callId: event.callId, expiresAt });
            const minutes = Math.max(1, Math.ceil((expiresAt - this.now().getTime()) / 60_000));
            const maxBytes = rt.adapter.capabilities.maxTextBytes;
            void this.send(rt, target, approvalReminder(event.summary, code, minutes, event.warnings, maxBytes));
            return;
        }
        if (!channel.notifyDegraded || runId === null) return;
        if (event.type === 'memory-used') {
            if (!event.degraded?.length) return;
            rt.degradedRuns.add(runId);
            const nowMs = this.now().getTime();
            rt.degradedAt = [...rt.degradedAt.filter((t) => t > nowMs - DEGRADED_WINDOW_MS), nowMs];
            if (!rt.degradedAlerted && rt.degradedAt.length >= DEGRADED_THRESHOLD) {
                rt.degradedAlerted = true;
                void this.send(rt, target, REPLIES.degraded);
            }
            return;
        }
        // run-finished:这一轮没有降级就算恢复正常
        if (!rt.degradedRuns.delete(runId)) {
            rt.degradedAlerted = false;
            rt.degradedAt = [];
        }
    }
}
