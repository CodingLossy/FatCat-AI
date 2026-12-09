// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// Web Push 通知(ADR 0045 第 5 节)。只在设置里打开后才工作;通知只含通用文字和本站深链,
// 不含对话、邮件、任务名或审批内容。VAPID 私钥在本机生成后存进 secrets.yaml(可加密,ADR 0026),不进日志。
import type { EventEnvelope, PushConfig, PushPayload, PushSubscription, PushTestResult } from '@fatcat-ai/shared';
import type { SecretStore } from '@fatcat-ai/providers';
import { newId, type PushSubscriptionRecord, type Repositories, type TaskRunRecord } from '@fatcat-ai/storage';
import { encryptPayload, generateVapidKeys, vapidAuthorization, vapidPublicKey, type VapidKeys } from './web-push.js';

export const VAPID_SECRET_KEY = 'WEB_PUSH_VAPID_PRIVATE_KEY';
/** 每个账户最多保留的订阅数;超出时丢掉最早的。 */
export const MAX_PUSH_SUBSCRIPTIONS = 20;
/** 推送服务替离线设备保留通知的时长(秒):审批一小时后多半已过期。 */
const TTL_SECONDS = 60 * 60;
const SEND_TIMEOUT_MS = 10_000;

/**
 * 允许的推送服务主机(后缀匹配)。endpoint 由浏览器给出,但请求是服务器发的,只接受已知的浏览器推送服务,
 * 防止把服务器变成向任意地址(包括内网)发请求的跳板。
 */
export const PUSH_SERVICE_HOSTS = [
    'fcm.googleapis.com', // Chrome / Android / 国内各安卓浏览器的 Chromium 内核
    'push.services.mozilla.com', // Firefox
    'push.apple.com', // Safari(macOS、iOS 16.4+ 主屏 Web App)
    'notify.windows.com', // Edge(WNS)
] as const;

export function isAllowedPushEndpoint(endpoint: string, hosts: readonly string[] = PUSH_SERVICE_HOSTS): boolean {
    let url: URL;
    try {
        url = new URL(endpoint);
    } catch {
        return false;
    }
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false;
    const host = url.hostname.toLowerCase();
    return hosts.some((h) => host === h || host.endsWith(`.${h}`));
}

export class PushError extends Error {
    constructor(
        readonly code: 'push_disabled' | 'push_endpoint_not_allowed' | 'push_unavailable',
        message: string,
    ) {
        super(message);
    }
}

type Kind = PushPayload['kind'];

const TEXT: Record<'zh-CN' | 'en', Record<Kind, { title: string; body: string }>> = {
    'zh-CN': {
        approval: { title: 'FatCat-AI', body: '有一条操作等你审批' },
        task: { title: 'FatCat-AI', body: '一个任务运行结束了' },
        test: { title: 'FatCat-AI', body: '这是一条测试通知' },
    },
    en: {
        approval: { title: 'FatCat-AI', body: 'An action is waiting for your approval' },
        task: { title: 'FatCat-AI', body: 'A task has finished' },
        test: { title: 'FatCat-AI', body: 'This is a test notification' },
    },
};

export interface PushLogger {
    warn(fields: Record<string, unknown>, message: string): void;
}

export interface PushServiceOptions {
    repos: Repositories;
    secrets: SecretStore;
    /** VAPID 的 sub:项目源码地址(不含任何用户信息)。 */
    subject: string;
    logger: PushLogger;
    fetch?: typeof fetch;
    now?: () => Date;
    /** 测试用:换掉允许的推送服务主机。 */
    hosts?: readonly string[];
}

const originOf = (endpoint: string) => new URL(endpoint).origin;

export class PushService {
    private readonly fetchImpl: typeof fetch;
    private readonly now: () => Date;
    private readonly hosts: readonly string[];
    private keys: VapidKeys | null = null;

    constructor(private readonly options: PushServiceOptions) {
        this.fetchImpl = options.fetch ?? fetch;
        this.now = options.now ?? (() => new Date());
        this.hosts = options.hosts ?? PUSH_SERVICE_HOSTS;
    }

    enabled(ownerId: string): boolean {
        return this.options.repos.settings.get(ownerId).push?.enabled === true;
    }

    /** 读取或在首次使用时生成 VAPID 密钥;secrets 写不进去(例如加密文件的主密钥不可用)时抛 push_unavailable。 */
    private vapid(): VapidKeys {
        if (this.keys) return this.keys;
        const { secrets } = this.options;
        let stored: string | null;
        try {
            stored = secrets.resolve(`file:${VAPID_SECRET_KEY}`);
        } catch {
            throw new PushError('push_unavailable', 'The secrets file cannot be read.');
        }
        if (stored) {
            try {
                this.keys = { privateKey: stored, publicKey: vapidPublicKey(stored) };
                return this.keys;
            } catch {
                throw new PushError('push_unavailable', `${VAPID_SECRET_KEY} in secrets.yaml is not a valid key.`);
            }
        }
        const fresh = generateVapidKeys();
        try {
            secrets.write(VAPID_SECRET_KEY, fresh.privateKey, this.now());
        } catch {
            throw new PushError('push_unavailable', 'The push key cannot be saved to secrets.yaml.');
        }
        this.keys = fresh;
        return fresh;
    }

    config(ownerId: string): PushConfig {
        if (!this.enabled(ownerId)) return { enabled: false, publicKey: null };
        return { enabled: true, publicKey: this.vapid().publicKey };
    }

    private toDto(r: PushSubscriptionRecord): PushSubscription {
        return {
            id: r.id,
            label: r.label,
            origin: originOf(r.endpoint),
            deviceId: r.deviceId,
            createdAt: r.createdAt,
            lastSuccessAt: r.lastSuccessAt,
        };
    }

    /** 当前有效的订阅:去掉所属设备已被吊销的(顺手从存储里删掉)。 */
    private live(ownerId: string): PushSubscriptionRecord[] {
        const { settings, devices } = this.options.repos;
        const all = settings.pushSubscriptions(ownerId);
        const active = new Set(devices.list(ownerId).map((d) => d.id));
        const kept = all.filter((s) => s.deviceId === null || active.has(s.deviceId));
        if (kept.length !== all.length) settings.setPushSubscriptions(ownerId, kept);
        return kept;
    }

    list(ownerId: string): PushSubscription[] {
        return this.live(ownerId).map((r) => this.toDto(r));
    }

    /** 新增或更新订阅(同一个 endpoint 只留一条)。 */
    subscribe(
        ownerId: string,
        input: { endpoint: string; keys: { p256dh: string; auth: string }; label?: string | undefined },
        deviceId: string | null,
    ): PushSubscription {
        if (!this.enabled(ownerId)) throw new PushError('push_disabled', 'Push notifications are turned off.');
        if (!isAllowedPushEndpoint(input.endpoint, this.hosts)) {
            throw new PushError('push_endpoint_not_allowed', 'The endpoint is not a known browser push service.');
        }
        const others = this.live(ownerId).filter((s) => s.endpoint !== input.endpoint);
        const record: PushSubscriptionRecord = {
            id: newId(),
            endpoint: input.endpoint,
            p256dh: input.keys.p256dh,
            auth: input.keys.auth,
            label: input.label ?? (deviceId ? 'Device' : 'Browser'),
            deviceId,
            createdAt: this.now().toISOString(),
            lastSuccessAt: null,
        };
        const next = [...others, record].slice(-MAX_PUSH_SUBSCRIPTIONS);
        this.options.repos.settings.setPushSubscriptions(ownerId, next);
        return this.toDto(record);
    }

    remove(ownerId: string, id: string): boolean {
        const all = this.options.repos.settings.pushSubscriptions(ownerId);
        const next = all.filter((s) => s.id !== id);
        if (next.length === all.length) return false;
        this.options.repos.settings.setPushSubscriptions(ownerId, next);
        return true;
    }

    private payload(ownerId: string, kind: Kind, url: string): PushPayload {
        const locale = this.options.repos.settings.get(ownerId).locale === 'en' ? 'en' : 'zh-CN';
        return { kind, ...TEXT[locale][kind], url };
    }

    /** 给账户的全部订阅发一条通知。推送关闭时什么都不做;推送服务答复 404 / 410 的订阅会被删除。 */
    async notify(ownerId: string, kind: Kind, url: string): Promise<PushTestResult> {
        const result = { sent: 0, failed: 0, removed: 0 };
        if (!this.enabled(ownerId)) return result;
        const subs = this.live(ownerId);
        if (subs.length === 0) return result;
        let keys: VapidKeys;
        try {
            keys = this.vapid();
        } catch (error) {
            this.options.logger.warn({ code: (error as PushError).code }, 'push skipped: no VAPID key');
            return { ...result, failed: subs.length };
        }
        const body = Buffer.from(JSON.stringify(this.payload(ownerId, kind, url)));
        const gone = new Set<string>();
        const delivered = new Set<string>();
        await Promise.all(
            subs.map(async (s) => {
                try {
                    const status = await this.send(s, body, keys, kind === 'approval' ? 'high' : 'normal');
                    if (status >= 200 && status < 300) {
                        result.sent += 1;
                        delivered.add(s.id);
                    } else if (status === 404 || status === 410) {
                        gone.add(s.id);
                    } else {
                        result.failed += 1;
                        // 只记推送服务的 origin 与状态码,不记 endpoint 全文(其路径就是该设备的标识)
                        this.options.logger.warn({ origin: originOf(s.endpoint), status }, 'push rejected');
                    }
                } catch (error) {
                    result.failed += 1;
                    this.options.logger.warn(
                        { origin: originOf(s.endpoint), code: (error as { name?: string }).name ?? 'error' },
                        'push failed',
                    );
                }
            }),
        );
        if (gone.size > 0 || delivered.size > 0) {
            const at = this.now().toISOString();
            const current = this.options.repos.settings.pushSubscriptions(ownerId);
            const next = current
                .filter((s) => !gone.has(s.id))
                .map((s) => (delivered.has(s.id) ? { ...s, lastSuccessAt: at } : s));
            result.removed = current.length - next.length;
            this.options.repos.settings.setPushSubscriptions(ownerId, next);
        }
        return result;
    }

    private async send(s: PushSubscriptionRecord, body: Buffer, keys: VapidKeys, urgency: string): Promise<number> {
        // 发送前再检查一次:存储里的 endpoint 也必须是允许的推送服务
        if (!isAllowedPushEndpoint(s.endpoint, this.hosts)) return 410;
        const encrypted = encryptPayload(body, { p256dh: s.p256dh, auth: s.auth });
        const response = await this.fetchImpl(s.endpoint, {
            method: 'POST',
            headers: {
                Authorization: vapidAuthorization(s.endpoint, keys, this.options.subject, this.now()),
                'Content-Encoding': 'aes128gcm',
                'Content-Type': 'application/octet-stream',
                TTL: String(TTL_SECONDS),
                Urgency: urgency,
            },
            body: new Uint8Array(encrypted),
            redirect: 'error',
            signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
        });
        await response.body?.cancel();
        return response.status;
    }

    /** 事件总线监听:新的审批请求。深链只指向会话页,不带审批内容。 */
    onEvent(ownerId: string, envelope: EventEnvelope): void {
        if (envelope.event.type !== 'approval-required') return;
        const url = envelope.sessionId ? `/s/${envelope.sessionId}` : '/';
        void this.notify(ownerId, 'approval', url);
    }

    /** 调度器监听:用户任务的一次运行成功或失败。系统任务(记忆整理等)不通知。 */
    onTaskRun(run: TaskRunRecord): void {
        if (run.status !== 'succeeded' && run.status !== 'failed') return;
        const task = this.options.repos.tasks.getById(run.taskId);
        if (!task || task.kind !== 'user') return;
        void this.notify(task.ownerId, 'task', '/tasks');
    }
}
