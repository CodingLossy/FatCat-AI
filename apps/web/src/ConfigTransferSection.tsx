// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 设置页「备份与迁移」里的配置导入导出(ADR 0056 第 4 节):每个账户都能用。
// 导出下载一个 JSON 文件(不含密钥值);导入先选文件看预览,逐项选择导入 / 覆盖 / 跳过,再应用。
import {
    type ConfigImportChoice,
    type ConfigImportItem,
    type ConfigImportResult,
    configItemKey,
    MAX_CONFIG_BYTES,
} from '@fatcat-ai/shared';
import { type ChangeEvent, useState } from 'react';
import { api, errorText } from './api.js';
import { useI18n } from './i18n.js';

/** 下载一段 JSON(浏览器里生成文件,不经过服务器)。 */
function download(name: string, data: unknown) {
    const url = URL.createObjectURL(new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

const choicesFor = (item: ConfigImportItem): ConfigImportChoice[] =>
    item.status === 'new'
        ? ['import', 'skip']
        : item.status === 'exists' && item.canOverwrite
          ? ['skip', 'overwrite']
          : [];

export function ConfigTransferSection() {
    const { t } = useI18n();
    const [busy, setBusy] = useState(false);
    const [exportNote, setExportNote] = useState<string | null>(null);
    const [exportError, setExportError] = useState<string | null>(null);
    const [config, setConfig] = useState<unknown>(null);
    const [preview, setPreview] = useState<ConfigImportResult | null>(null);
    const [choices, setChoices] = useState<Record<string, ConfigImportChoice>>({});
    const [note, setNote] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const doExport = async () => {
        setBusy(true);
        setExportError(null);
        setExportNote(null);
        try {
            const { config: file, removed } = await api.config.export();
            download(`fatcat-ai-config-${new Date().toISOString().slice(0, 10)}.json`, file);
            setExportNote(
                removed.length === 0
                    ? t('config.exported')
                    : t('config.exportedRemoved', { fields: removed.join(', ') }),
            );
        } catch (e) {
            setExportError(errorText(e));
        } finally {
            setBusy(false);
        }
    };

    const loadPreview = async (file: unknown, picked: Record<string, ConfigImportChoice>) => {
        const result = await api.config.import({ config: file, choices: picked }, { dryRun: true });
        setPreview(result);
    };

    const pick = async (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        setNote(null);
        setError(null);
        setPreview(null);
        setChoices({});
        if (!file) return;
        if (file.size > MAX_CONFIG_BYTES) {
            setError(t('config.tooLarge'));
            return;
        }
        setBusy(true);
        try {
            const parsed: unknown = JSON.parse(await file.text());
            setConfig(parsed);
            await loadPreview(parsed, {});
        } catch (e) {
            setError(e instanceof SyntaxError ? t('config.notJson') : errorText(e));
        } finally {
            setBusy(false);
        }
    };

    const choose = (item: ConfigImportItem, choice: ConfigImportChoice) =>
        setChoices((prev) => ({ ...prev, [configItemKey(item)]: choice }));
    const actionOf = (item: ConfigImportItem) => choices[configItemKey(item)] ?? item.action;
    const toApply = preview?.items.filter((i) => choicesFor(i).length > 0 && actionOf(i) !== 'skip').length ?? 0;

    const apply = async () => {
        setBusy(true);
        setError(null);
        setNote(null);
        try {
            const result = await api.config.import({ config, choices });
            setNote(t('config.imported', { n: result.applied }));
            setPreview(null);
            setConfig(null);
            setChoices({});
        } catch (e) {
            setError(errorText(e));
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <section className="card form" aria-label={t('config.exportTitle')}>
                <h2>{t('config.exportTitle')}</h2>
                <p className="small muted">{t('config.exportHint')}</p>
                <span className="row">
                    <button type="button" disabled={busy} onClick={() => void doExport()}>
                        {t('config.export')}
                    </button>
                </span>
                {exportNote ? (
                    <p className="small" role="status">
                        {exportNote}
                    </p>
                ) : null}
                {exportError ? (
                    <p className="small error" role="alert">
                        {exportError}
                    </p>
                ) : null}
            </section>
            <section className="card form" aria-label={t('config.importTitle')}>
                <h2>{t('config.importTitle')}</h2>
                <p className="small muted">{t('config.importHint')}</p>
                <label>
                    {t('config.chooseFile')}
                    <input
                        type="file"
                        name="configFile"
                        accept="application/json,.json"
                        disabled={busy}
                        onChange={(e) => void pick(e)}
                    />
                </label>
                {preview ? (
                    <>
                        <ul className="list" data-testid="config-preview">
                            {preview.items.map((item) => {
                                const options = choicesFor(item);
                                const key = configItemKey(item);
                                const label = item.section === 'settings' ? t('config.settingsName') : item.name;
                                const isSettings = item.section === 'settings' && item.status === 'exists';
                                return (
                                    <li key={key} className="row spread" data-item={key}>
                                        <span>
                                            <span className="badge">{t(`config.section.${item.section}`)}</span>{' '}
                                            <strong>{label}</strong>
                                            <br />
                                            <span className="small muted">
                                                {isSettings
                                                    ? t('config.settingsExists')
                                                    : t(`config.status.${item.status}`)}
                                                {item.reason && !isSettings ? ` · ${item.reason}` : ''}
                                            </span>
                                        </span>
                                        {options.length > 0 ? (
                                            <select
                                                aria-label={t('config.choiceFor', { name: label })}
                                                value={actionOf(item)}
                                                onChange={(e) => choose(item, e.target.value as ConfigImportChoice)}
                                            >
                                                {options.map((o) => (
                                                    <option key={o} value={o}>
                                                        {t(`config.choice.${o}`)}
                                                    </option>
                                                ))}
                                            </select>
                                        ) : null}
                                    </li>
                                );
                            })}
                        </ul>
                        <p className="small muted">{t('config.disabledNote')}</p>
                        <span className="row">
                            <button
                                type="button"
                                className="primary"
                                disabled={busy || toApply === 0}
                                onClick={() => void apply()}
                            >
                                {t('config.apply', { n: toApply })}
                            </button>
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                    setPreview(null);
                                    setConfig(null);
                                    setChoices({});
                                }}
                            >
                                {t('nav.cancel')}
                            </button>
                        </span>
                    </>
                ) : null}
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
        </>
    );
}
