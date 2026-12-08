// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import type { Channel, ChannelKind, ChannelPairing, ChannelStatus, WechatLoginState } from '@fatcat-ai/shared';
import { FatCatApiError } from '@fatcat-ai/client';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { api, errorText } from './api.js';
import { useI18n } from './i18n.js';
import { QrCode } from './QrCode.js';

type Row = Channel & { status: ChannelStatus | null };

/**
 * 设置页「渠道」(ADR 0022):列出渠道、启用 / 停用、生成配对码、显示绑定的账号与最近错误、降级提醒开关。
 * 微信:扫码登录(ADR 0024)在本页渲染二维码并每 2 秒轮询状态。QQ 官方机器人(ADR 0052):填写 AppID 与 AppSecret,
 * AppSecret 提交后清空、不回显。Telegram(ADR 0059):填写 BotFather 给的令牌(服务器先校验)与可选的 HTTP 代理,
 * 配对时给出 t.me 深链接。配对码只在生成时显示一次。
 */
export function Channels() {
    const { t, locale } = useI18n();
    const [items, setItems] = useState<Row[] | null>(null);
    const [label, setLabel] = useState('');
    const [kind, setKind] = useState<ChannelKind>('wechat');
    const [qqForm, setQqForm] = useState<{ channelId: string; appId: string; appSecret: string } | null>(null);
    const [tgForm, setTgForm] = useState<{ channelId: string; botToken: string; proxyUrl: string } | null>(null);
    const [pairing, setPairing] = useState<(ChannelPairing & { channelId: string; minutes: number }) | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [login, setLogin] = useState<{ channelId: string; qrContent: string; state: WechatLoginState } | null>(null);

    const reload = useCallback(
        () =>
            api.channels
                .list()
                .then((page) =>
                    Promise.all(
                        page.items.map(async (c) => ({
                            ...c,
                            status: await api.channels.status(c.id).catch(() => null),
                        })),
                    ),
                )
                .then(setItems)
                .catch((e: unknown) => setError(errorText(e))),
        [],
    );

    useEffect(() => {
        void reload();
    }, [reload]);

    // 有渠道在启动或等待重试时每 2 秒刷新一次
    const busy = items?.some((c) => c.status?.state === 'starting' || c.status?.state === 'backoff') ?? false;
    useEffect(() => {
        if (!busy) return;
        const timer = setInterval(() => void reload(), 2000);
        return () => clearInterval(timer);
    }, [busy, reload]);

    // 扫码进行中每 2 秒查询一次状态;确认后刷新列表(渠道会用新令牌重启)
    const loginChannel =
        login && (login.state.state === 'pending' || login.state.state === 'scanned') ? login.channelId : null;
    useEffect(() => {
        if (!loginChannel) return;
        const timer = setInterval(() => {
            api.channels
                .wechatLoginState(loginChannel)
                .then((state) => {
                    setLogin((prev) => (prev?.channelId === loginChannel ? { ...prev, state } : prev));
                    if (state.state === 'confirmed') void reload();
                })
                .catch((e: unknown) => {
                    // 例如服务器重启后扫码记录没了(404):停止轮询,提示重新扫码
                    setError(errorText(e));
                    setLogin((prev) =>
                        prev?.channelId === loginChannel ? { ...prev, state: { state: 'failed', code: 'lost' } } : prev,
                    );
                });
        }, 2000);
        return () => clearInterval(timer);
    }, [loginChannel, reload]);

    const run = async (action: () => Promise<unknown>) => {
        setError(null);
        try {
            await action();
        } catch (err) {
            setError(errorText(err));
        }
        await reload();
    };

    const add = (e: FormEvent) => {
        e.preventDefault();
        void run(async () => {
            await api.channels.add({ kind, label: label.trim() || kindName(kind) });
            setLabel('');
        });
    };

    const kindName = (k: string) =>
        k === 'wechat'
            ? t('channels.kind.wechat')
            : k === 'qq'
              ? t('channels.kind.qq')
              : k === 'telegram'
                ? t('channels.kind.telegram')
                : t('channels.kindUnknown');
    // QQ 与 Telegram 没有扫码:needs-login 的意思是还没填或凭据被拒
    const stateName = (c: Row) =>
        (c.kind === 'qq' || c.kind === 'telegram') && c.status?.state === 'needs-login'
            ? t('channels.state.needs-credentials')
            : t(`channels.state.${c.status!.state}`);
    const errorMessage = (error: NonNullable<ChannelStatus['lastError']>) => {
        const known = [
            'qq_credentials_invalid',
            'qq_intent_not_permitted',
            'qq_bot_unavailable',
            'telegram_token_invalid',
            'telegram_conflict',
            'telegram_proxy_needs_newer_node',
            'telegram_proxy_unreachable',
        ] as const;
        const code = known.find((k) => k === error.code);
        return code ? t(`channels.error.${code}`) : error.message;
    };
    const saveQq = (e: FormEvent) => {
        e.preventDefault();
        if (!qqForm) return;
        const { channelId, appId, appSecret } = qqForm;
        void run(async () => {
            await api.channels.qqCredentials(channelId, { appId: appId.trim(), appSecret });
            setQqForm(null);
        });
    };
    const saveTelegram = (e: FormEvent) => {
        e.preventDefault();
        if (!tgForm) return;
        const { channelId, botToken } = tgForm;
        void run(async () => {
            try {
                await api.channels.telegramCredentials(channelId, { botToken: botToken.trim() });
            } catch (err) {
                // 令牌被拒或连不上 Telegram / 代理:按当前语言说明,什么都没保存
                const code = err instanceof FatCatApiError ? err.problem.code : null;
                if (code === 'telegram_token_invalid')
                    throw new Error(t('channels.error.telegram_token_invalid'), { cause: err });
                if (code === 'channel_unreachable') throw new Error(t('channels.telegram.unreachable'), { cause: err });
                throw err;
            }
            setTgForm(null);
        });
    };
    const saveTelegramProxy = (channelId: string, proxyUrl: string | null) =>
        void run(async () => {
            await api.channels.telegramProxy(channelId, { proxyUrl });
            setTgForm((prev) => (prev?.channelId === channelId ? { ...prev, proxyUrl: proxyUrl ?? '' } : prev));
        });

    return (
        <section>
            <h2>{t('channels.title')}</h2>
            {error ? <p className="error">{error}</p> : null}
            {items?.length === 0 ? <p className="muted">{t('channels.empty')}</p> : null}
            <ul className="list">
                {items?.map((c) => (
                    <li key={c.id} className="card" data-channel={c.id}>
                        <div className="row spread">
                            <div>
                                <strong>{c.label}</strong>
                                <span className="small muted">
                                    {' · '}
                                    {kindName(c.kind)}
                                    {c.status ? ` · ${stateName(c)}` : ''}
                                </span>
                                <div className="small muted">
                                    {c.binding
                                        ? t('channels.boundTo', {
                                              id: c.binding.maskedExternalUserId,
                                              at: new Date(c.binding.boundAt).toLocaleString(locale),
                                          })
                                        : t('channels.unbound')}
                                    {c.status
                                        ? ` · ${t('channels.counts', {
                                              ignored: c.status.ignoredCount,
                                              limited: c.status.rateLimitedCount,
                                          })}`
                                        : ''}
                                </div>
                                {c.status?.lastError ? (
                                    <div className="small error">
                                        {t('channels.lastError', { message: errorMessage(c.status.lastError) })}
                                    </div>
                                ) : null}
                            </div>
                            <div className="row">
                                {c.kind === 'wechat' ? (
                                    <button
                                        type="button"
                                        onClick={() =>
                                            void run(async () => {
                                                const start = await api.channels.wechatLogin(c.id);
                                                setLogin({
                                                    channelId: c.id,
                                                    qrContent: start.qrContent,
                                                    state: { state: 'pending' },
                                                });
                                            })
                                        }
                                    >
                                        {t('channels.wechatLogin')}
                                    </button>
                                ) : null}
                                {c.kind === 'qq' ? (
                                    <button
                                        type="button"
                                        aria-expanded={qqForm?.channelId === c.id}
                                        onClick={() =>
                                            setQqForm((prev) =>
                                                prev?.channelId === c.id
                                                    ? null
                                                    : { channelId: c.id, appId: c.qq?.appId ?? '', appSecret: '' },
                                            )
                                        }
                                    >
                                        {t('channels.qq.title')}
                                    </button>
                                ) : null}
                                {c.kind === 'telegram' ? (
                                    <button
                                        type="button"
                                        aria-expanded={tgForm?.channelId === c.id}
                                        onClick={() =>
                                            setTgForm((prev) =>
                                                prev?.channelId === c.id
                                                    ? null
                                                    : {
                                                          channelId: c.id,
                                                          botToken: '',
                                                          proxyUrl: c.telegram?.proxyUrl ?? '',
                                                      },
                                            )
                                        }
                                    >
                                        {t('channels.telegram.title')}
                                    </button>
                                ) : null}
                                {c.binding ? (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            if (window.confirm(t('channels.unbindConfirm'))) {
                                                void run(() => api.channels.unbind(c.id));
                                            }
                                        }}
                                    >
                                        {t('channels.unbind')}
                                    </button>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() =>
                                            void run(async () => {
                                                const p = await api.channels.pair(c.id);
                                                setPairing({
                                                    ...p,
                                                    channelId: c.id,
                                                    minutes: Math.max(
                                                        1,
                                                        Math.round((Date.parse(p.expiresAt) - Date.now()) / 60_000),
                                                    ),
                                                });
                                            })
                                        }
                                    >
                                        {t('channels.pair')}
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => void run(() => api.channels.update(c.id, { enabled: !c.enabled }))}
                                >
                                    {c.enabled ? t('channels.disable') : t('channels.enable')}
                                </button>
                                <button
                                    type="button"
                                    className="danger"
                                    onClick={() => {
                                        if (window.confirm(t('channels.removeConfirm', { name: c.label }))) {
                                            void run(() => api.channels.remove(c.id));
                                        }
                                    }}
                                >
                                    {t('channels.remove')}
                                </button>
                            </div>
                        </div>
                        {login?.channelId === c.id ? (
                            <div className="qr-login" role="status">
                                {login.state.state === 'pending' || login.state.state === 'scanned' ? (
                                    <QrCode value={login.qrContent} label={t('channels.wechatQr')} />
                                ) : null}
                                <p className="small">
                                    {t(`channels.login.${login.state.state}`)}
                                    {login.state.code ? ` (${login.state.code})` : ''}
                                </p>
                            </div>
                        ) : null}
                        {c.kind === 'qq' ? (
                            <p className="small muted" data-qq-app-id>
                                {c.qq?.appId
                                    ? t('channels.qq.saved', { appId: c.qq.appId })
                                    : t('channels.qq.notSaved')}
                            </p>
                        ) : null}
                        {qqForm?.channelId === c.id ? (
                            <form className="form qq-credentials" onSubmit={saveQq}>
                                <p className="small muted">{t('channels.qq.hint')}</p>
                                <label>
                                    {t('channels.qq.appId')}
                                    <input
                                        inputMode="numeric"
                                        autoComplete="off"
                                        required
                                        pattern="\d{1,32}"
                                        maxLength={32}
                                        value={qqForm.appId}
                                        onChange={(e) => setQqForm({ ...qqForm, appId: e.target.value })}
                                    />
                                </label>
                                <label>
                                    {t('channels.qq.appSecret')}
                                    <input
                                        type="password"
                                        autoComplete="new-password"
                                        required
                                        maxLength={128}
                                        value={qqForm.appSecret}
                                        onChange={(e) => setQqForm({ ...qqForm, appSecret: e.target.value })}
                                    />
                                </label>
                                <button type="submit" className="primary">
                                    {t('channels.qq.save')}
                                </button>
                            </form>
                        ) : null}
                        {c.kind === 'telegram' ? (
                            <p className="small muted" data-telegram-bot>
                                {c.telegram?.botUsername
                                    ? t('channels.telegram.saved', { username: c.telegram.botUsername })
                                    : t('channels.telegram.notSaved')}
                                {c.telegram?.proxyUrl
                                    ? ` · ${t('channels.telegram.proxyCurrent', { url: c.telegram.proxyUrl })}`
                                    : ''}
                            </p>
                        ) : null}
                        {tgForm?.channelId === c.id ? (
                            <div className="telegram-settings">
                                <form className="form telegram-credentials" onSubmit={saveTelegram}>
                                    <p className="small muted">{t('channels.telegram.hint')}</p>
                                    <label>
                                        {t('channels.telegram.token')}
                                        <input
                                            type="password"
                                            autoComplete="new-password"
                                            required
                                            maxLength={128}
                                            value={tgForm.botToken}
                                            onChange={(e) => setTgForm({ ...tgForm, botToken: e.target.value })}
                                        />
                                    </label>
                                    <button type="submit" className="primary">
                                        {t('channels.telegram.save')}
                                    </button>
                                </form>
                                <form
                                    className="form telegram-proxy"
                                    onSubmit={(e) => {
                                        e.preventDefault();
                                        saveTelegramProxy(c.id, tgForm.proxyUrl.trim() || null);
                                    }}
                                >
                                    <p className="small muted">{t('channels.telegram.proxyHint')}</p>
                                    <label>
                                        {t('channels.telegram.proxy')}
                                        <input
                                            type="url"
                                            inputMode="url"
                                            autoComplete="off"
                                            placeholder="http://127.0.0.1:7890"
                                            maxLength={256}
                                            value={tgForm.proxyUrl}
                                            onChange={(e) => setTgForm({ ...tgForm, proxyUrl: e.target.value })}
                                        />
                                    </label>
                                    <div className="row">
                                        <button type="submit">{t('channels.telegram.proxySave')}</button>
                                        {c.telegram?.proxyUrl ? (
                                            <button type="button" onClick={() => saveTelegramProxy(c.id, null)}>
                                                {t('channels.telegram.proxyClear')}
                                            </button>
                                        ) : null}
                                    </div>
                                </form>
                            </div>
                        ) : null}
                        {pairing?.channelId === c.id && !c.binding ? (
                            <p className="small" role="status">
                                <code>{pairing.code}</code>{' '}
                                {t('channels.pairHint', {
                                    code: pairing.code,
                                    minutes: pairing.minutes,
                                })}
                                {c.kind === 'telegram' && c.telegram?.botUsername ? (
                                    <>
                                        {' '}
                                        <a
                                            href={`https://t.me/${encodeURIComponent(c.telegram.botUsername)}?start=${pairing.code}`}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                        >
                                            {t('channels.telegram.openLink')}
                                        </a>
                                    </>
                                ) : null}
                            </p>
                        ) : null}
                        <label className="small">
                            <input
                                type="checkbox"
                                checked={c.notifyDegraded}
                                onChange={(e) =>
                                    void run(() => api.channels.update(c.id, { notifyDegraded: e.target.checked }))
                                }
                            />{' '}
                            {t('channels.notifyDegraded')}
                        </label>
                    </li>
                ))}
            </ul>
            <form className="card form" onSubmit={add}>
                <select
                    aria-label={t('channels.kindPick')}
                    value={kind}
                    onChange={(e) => setKind(e.target.value as ChannelKind)}
                >
                    <option value="wechat">{t('channels.kind.wechat')}</option>
                    <option value="qq">{t('channels.kind.qq')}</option>
                    <option value="telegram">{t('channels.kind.telegram')}</option>
                </select>
                <input
                    aria-label={t('channels.label')}
                    placeholder={`${t('channels.label')} (${kindName(kind)})`}
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    maxLength={40}
                />
                <button type="submit" className="primary">
                    {t('channels.add')}
                </button>
            </form>
        </section>
    );
}
