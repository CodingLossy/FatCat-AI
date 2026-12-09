// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 设置页「通知推送」一节(ADR 0045 第 5 节):总开关、在这台设备上接收、已订阅的设备、发送测试通知。
// 通知只含通用文字和本站链接;推送服务(Google / Apple / Mozilla / Microsoft)只看到加密后的内容。
import type { PushSubscription as PushSubscriptionDto } from '@fatcat-ai/shared';
import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from './api.js';
import { SettingsGroup, Switch } from './controls.js';
import { useI18n } from './i18n.js';

/** 这个浏览器能不能收 Web Push:要有 service worker(只在生产构建注册)、PushManager 和 Notification。 */
export function pushSupported(): boolean {
    return (
        typeof window !== 'undefined' &&
        'serviceWorker' in navigator &&
        'PushManager' in window &&
        'Notification' in window
    );
}

/** VAPID 公钥(base64url)转成 applicationServerKey。 */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
    const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
    const out = new Uint8Array(new ArrayBuffer(raw.length));
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
}

/** 这台设备在服务器上的订阅 id(只存 id,不存 endpoint 或钥匙),用于「这台设备不再接收」。 */
const STORAGE_KEY = 'fatcat.pushSubscriptionId';
function remember(id: string | null): void {
    try {
        if (id) localStorage.setItem(STORAGE_KEY, id);
        else localStorage.removeItem(STORAGE_KEY);
    } catch {
        // 存不下就算了:服务器端的记录仍可在列表里手动删除
    }
}
function remembered(): string | null {
    try {
        return localStorage.getItem(STORAGE_KEY);
    } catch {
        return null;
    }
}

async function currentSubscription(): Promise<PushSubscription | null> {
    if (!pushSupported()) return null;
    const registration = await navigator.serviceWorker.getRegistration();
    return (await registration?.pushManager.getSubscription()) ?? null;
}

export function PushSection({
    enabled,
    onToggle,
}: {
    enabled: boolean;
    onToggle: (enabled: boolean) => Promise<void>;
}) {
    const { t, locale } = useI18n();
    const [subs, setSubs] = useState<PushSubscriptionDto[] | null>(null);
    const [available, setAvailable] = useState(true);
    const [here, setHere] = useState<boolean>(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);

    const load = useCallback(async () => {
        try {
            setSubs((await api.push.list()).items);
            setHere((await currentSubscription()) !== null);
        } catch {
            setAvailable(false); // 老服务器没有这个接口:整节不显示
        }
    }, []);

    useEffect(() => {
        let alive = true;
        Promise.all([api.push.list(), currentSubscription()])
            .then(([page, sub]) => {
                if (!alive) return;
                setSubs(page.items);
                setHere(sub !== null);
            })
            .catch(() => alive && setAvailable(false));
        return () => {
            alive = false;
        };
    }, []);

    if (!available || !subs) return null;

    const run = async (work: () => Promise<void>) => {
        setBusy(true);
        setError(null);
        setNotice(null);
        try {
            await work();
        } catch (e) {
            setError(errorText(e));
        } finally {
            setBusy(false);
        }
    };

    const subscribeHere = () =>
        run(async () => {
            if ((await Notification.requestPermission()) !== 'granted') {
                setError(t('push.permissionDenied'));
                return;
            }
            const config = await api.push.config();
            if (!config.publicKey) return;
            const registration = await navigator.serviceWorker.ready;
            const existing = await registration.pushManager.getSubscription();
            // 服务器换过密钥时旧订阅不能再用,先退订
            if (existing) await existing.unsubscribe();
            const sub = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: keyBytes(config.publicKey),
            });
            const json = sub.toJSON();
            const created = await api.push.subscribe({
                endpoint: sub.endpoint,
                keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' },
                label: t('push.thisDeviceLabel'),
            });
            remember(created.id);
            await load();
        });

    const unsubscribeHere = () =>
        run(async () => {
            await (await currentSubscription())?.unsubscribe();
            const id = remembered();
            if (id && subs.some((s) => s.id === id)) await api.push.remove(id);
            remember(null);
            await load();
        });

    const remove = (id: string) =>
        run(async () => {
            await api.push.remove(id);
            await load();
        });

    const test = () =>
        run(async () => {
            const result = await api.push.test();
            setNotice(t('push.testResult', { sent: result.sent, failed: result.failed }));
            await load();
        });

    const fmt = (iso: string) => new Date(iso).toLocaleString(locale);

    return (
        <SettingsGroup id="push" title={t('push.title')}>
            <Switch
                name="pushEnabled"
                label={t('push.enabled')}
                hint={t('push.enabledHint')}
                checked={enabled}
                disabled={busy}
                onChange={(next) => void run(() => onToggle(next).then(load))}
            />
            {error ? (
                <p className="error" role="alert">
                    {error}
                </p>
            ) : null}
            {notice ? (
                <p className="small" role="status">
                    {notice}
                </p>
            ) : null}
            {enabled ? (
                <>
                    {pushSupported() ? (
                        <span className="row">
                            {here ? (
                                <button type="button" onClick={() => void unsubscribeHere()} disabled={busy}>
                                    {t('push.stopHere')}
                                </button>
                            ) : (
                                <button
                                    type="button"
                                    className="primary"
                                    onClick={() => void subscribeHere()}
                                    disabled={busy}
                                >
                                    {t('push.receiveHere')}
                                </button>
                            )}
                            <button type="button" onClick={() => void test()} disabled={busy || subs.length === 0}>
                                {t('push.test')}
                            </button>
                        </span>
                    ) : (
                        <p className="small muted">{t('push.unsupported')}</p>
                    )}
                    {subs.length === 0 ? <p className="small muted">{t('push.none')}</p> : null}
                    <ul className="list" aria-label={t('push.subscriptions')}>
                        {subs.map((s) => (
                            <li key={s.id} className="row spread" data-push-id={s.id}>
                                <span>
                                    <strong>{s.label}</strong>
                                    <br />
                                    <span className="small muted">
                                        {new URL(s.origin).hostname}
                                        {' · '}
                                        {s.lastSuccessAt
                                            ? t('push.lastSuccess', { at: fmt(s.lastSuccessAt) })
                                            : t('push.since', { at: fmt(s.createdAt) })}
                                    </span>
                                </span>
                                <button
                                    type="button"
                                    className="danger"
                                    onClick={() => void remove(s.id)}
                                    disabled={busy}
                                >
                                    {t('push.remove')}
                                </button>
                            </li>
                        ))}
                    </ul>
                </>
            ) : null}
        </SettingsGroup>
    );
}
