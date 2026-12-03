// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 设置页「备份」一节(ADR 0056 第 2、5 节):备份目录、最近一次结果、完整备份列表、立即备份、每日自动备份的设置。
// 整个安装共用,只有管理员能看能改。没有下载和恢复:恢复只能在服务器本机离线做,主密钥不在备份里。
import type { AutoBackupSettings, BackupStatus } from '@fatcat-ai/shared';
import { useCallback, useEffect, useState } from 'react';
import { api, errorText } from './api.js';
import { Switch } from './controls.js';
import { useI18n } from './i18n.js';
import { useIsAdmin } from './role.js';

const mib = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MiB`;
const HOURS = Array.from({ length: 24 }, (_, h) => h);

export function BackupSection() {
    const { t, locale } = useI18n();
    const isAdmin = useIsAdmin();
    const [status, setStatus] = useState<BackupStatus | null>(null);
    const [available, setAvailable] = useState(true); // 老服务器没有这个接口(404):整节不显示
    const [draft, setDraft] = useState<AutoBackupSettings | null>(null);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    // 每日设置那张卡片自己的结果提示(放在保存按钮旁边)
    const [settingsNote, setSettingsNote] = useState<string | null>(null);
    const [settingsError, setSettingsError] = useState<string | null>(null);

    const reload = useCallback(
        () =>
            api.admin.backups.status().then((s) => {
                setStatus(s);
                setDraft(s.settings);
            }),
        [],
    );
    useEffect(() => {
        if (isAdmin !== true) return;
        reload().catch(() => setAvailable(false));
    }, [isAdmin, reload]);

    if (isAdmin === false) {
        return (
            <section className="card form" aria-label={t('backup.title')}>
                <h2>{t('backup.title')}</h2>
                <p className="muted small" data-testid="admin-only">
                    {t('admin.onlyNote')}
                </p>
            </section>
        );
    }
    if (!available || !status || !draft) return null;

    const when = (iso: string) => new Date(iso).toLocaleString(locale);
    const backupNow = async () => {
        setBusy(true);
        setError(null);
        setNote(null);
        try {
            const created = await api.admin.backups.create();
            setNote(t('backup.created', { name: created.name }));
        } catch (e) {
            setError(errorText(e));
        } finally {
            setBusy(false);
            await reload().catch(() => undefined);
        }
    };
    const save = async () => {
        setBusy(true);
        setSettingsError(null);
        setSettingsNote(null);
        try {
            const saved = await api.admin.backups.updateSettings(draft);
            setDraft(saved);
            setStatus({ ...status, settings: saved });
            setSettingsNote(t('backup.saved'));
        } catch (e) {
            setSettingsError(errorText(e));
        } finally {
            setBusy(false);
        }
    };
    const changed =
        draft.enabled !== status.settings.enabled ||
        draft.hour !== status.settings.hour ||
        draft.keep !== status.settings.keep;

    return (
        <>
            <section className="card form" aria-label={t('backup.title')}>
                <h2>{t('backup.title')}</h2>
                <p className="small muted">{t('backup.hint')}</p>
                <dl className="small">
                    <dt>{t('backup.directory')}</dt>
                    <dd>
                        <code data-testid="backup-dir">{status.directory}</code>
                    </dd>
                    <dt>{t('backup.last')}</dt>
                    <dd data-testid="backup-last">
                        {status.last === null
                            ? t('backup.lastNone')
                            : status.last.ok
                              ? t('backup.lastOk', {
                                    at: when(status.last.at),
                                    kind: t(`backup.kind.${status.last.kind}`),
                                })
                              : t('backup.lastFailed', {
                                    at: when(status.last.at),
                                    kind: t(`backup.kind.${status.last.kind}`),
                                    error: status.last.error ?? '',
                                })}
                    </dd>
                </dl>
                {status.backups.length === 0 ? <p className="muted small">{t('backup.empty')}</p> : null}
                {status.backups.length > 0 ? (
                    <ul className="list" data-testid="backup-list">
                        {status.backups.map((b) => (
                            <li key={b.name} className="row spread" data-backup={b.name}>
                                <span>
                                    <strong>{when(b.createdAt)}</strong>{' '}
                                    <span className="badge">{t(`backup.kind.${b.kind}`)}</span>
                                    <br />
                                    <code className="small">{b.name}</code>
                                </span>
                                <span className="small muted">
                                    {mib(b.sizeBytes)} · {t('backup.schema', { n: b.schema })}
                                    {b.secrets === 'plaintext' ? (
                                        <>
                                            {' · '}
                                            <span className="warn">{t('backup.plaintext')}</span>
                                        </>
                                    ) : null}
                                </span>
                            </li>
                        ))}
                    </ul>
                ) : null}
                <span className="row">
                    <button type="button" className="primary" disabled={busy} onClick={() => void backupNow()}>
                        {busy ? t('backup.running') : t('backup.now')}
                    </button>
                </span>
                <p className="small muted">{t('backup.masterKeyNote')}</p>
                <p className="small muted">{t('backup.restoreNote')}</p>
                {note ? (
                    <p className="small" role="status">
                        {note}
                    </p>
                ) : null}
                {error ? (
                    <p className="small error" role="alert">
                        {error}
                    </p>
                ) : null}
            </section>
            <section className="card form" aria-label={t('backup.daily')}>
                <h2>{t('backup.daily')}</h2>
                <Switch
                    name="autoBackup"
                    label={t('backup.dailyEnabled')}
                    hint={t('backup.dailyHint')}
                    checked={draft.enabled}
                    onChange={(enabled) => setDraft({ ...draft, enabled })}
                />
                <span className="row">
                    <label>
                        {t('backup.hour')}
                        <select
                            name="backupHour"
                            value={draft.hour}
                            disabled={!draft.enabled}
                            onChange={(e) => setDraft({ ...draft, hour: Number(e.target.value) })}
                        >
                            {HOURS.map((h) => (
                                <option key={h} value={h}>
                                    {`${String(h).padStart(2, '0')}:00`}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label>
                        {t('backup.keep')}
                        <input
                            name="backupKeep"
                            type="number"
                            min={1}
                            max={30}
                            value={draft.keep}
                            disabled={!draft.enabled}
                            onChange={(e) => setDraft({ ...draft, keep: Math.trunc(Number(e.target.value)) })}
                        />
                    </label>
                </span>
                <span className="row">
                    <button
                        type="button"
                        disabled={busy || !changed || !(draft.keep >= 1 && draft.keep <= 30)}
                        onClick={() => void save()}
                    >
                        {t('backup.save')}
                    </button>
                </span>
                {settingsNote ? (
                    <p className="small" role="status">
                        {settingsNote}
                    </p>
                ) : null}
                {settingsError ? (
                    <p className="small error" role="alert">
                        {settingsError}
                    </p>
                ) : null}
            </section>
        </>
    );
}
