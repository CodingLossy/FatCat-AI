// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 自动完整备份(ADR 0056 第 2.3 节):每天一次(默认 03:00,服务器时区,保留 7 份),管理员可以改时间、份数或关掉。
// 设置是整个安装的,写在数据目录的 backup.json(不属于哪个账户);最近一次结果只在内存里,同时写日志。
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    BackupError,
    type BackupKind,
    createFullBackup,
    DEFAULT_KEEP,
    type FullBackupSummary,
    listFullBackups,
} from './full-backup.js';

export const BACKUP_SETTINGS_FILE = 'backup.json';

export interface AutoBackupSettings {
    enabled: boolean;
    /** 每天几点(0–23,服务器时区)。 */
    hour: number;
    /** 自动备份保留几份(1–30)。 */
    keep: number;
}

export const DEFAULT_AUTO_BACKUP: AutoBackupSettings = { enabled: true, hour: 3, keep: DEFAULT_KEEP.daily };

export function normalizeAutoBackup(value: unknown): AutoBackupSettings {
    const v = (value ?? {}) as Partial<AutoBackupSettings>;
    const int = (x: unknown, min: number, max: number, fallback: number) =>
        typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max ? x : fallback;
    return {
        enabled: typeof v.enabled === 'boolean' ? v.enabled : DEFAULT_AUTO_BACKUP.enabled,
        hour: int(v.hour, 0, 23, DEFAULT_AUTO_BACKUP.hour),
        keep: int(v.keep, 1, 30, DEFAULT_AUTO_BACKUP.keep),
    };
}

export function readAutoBackupSettings(dataDir: string): AutoBackupSettings {
    const path = join(dataDir, BACKUP_SETTINGS_FILE);
    if (!existsSync(path)) return { ...DEFAULT_AUTO_BACKUP };
    try {
        return normalizeAutoBackup(JSON.parse(readFileSync(path, 'utf8')));
    } catch {
        return { ...DEFAULT_AUTO_BACKUP };
    }
}

export function writeAutoBackupSettings(dataDir: string, settings: AutoBackupSettings): void {
    const path = join(dataDir, BACKUP_SETTINGS_FILE);
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(normalizeAutoBackup(settings), null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
}

/** 本地日期(服务器时区),用来判断今天是否已经做过自动备份。 */
const localDay = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

/** 现在该不该做每天的自动备份:开着、已经到了设定的钟点、今天还没有做过。 */
export function dailyBackupDue(settings: AutoBackupSettings, now: Date, lastDaily: Date | null): boolean {
    if (!settings.enabled) return false;
    if (now.getHours() < settings.hour) return false;
    return lastDaily === null || localDay(lastDaily) !== localDay(now);
}

export interface BackupRunResult {
    kind: BackupKind;
    at: string;
    ok: boolean;
    /** 成功时的备份目录名。 */
    name?: string;
    error?: string;
}

export interface BackupServiceDeps {
    dataDir: string;
    backupDir: string;
    /** 做一份备份所需的、随时可能变的东西(库连接、迁移号、主密钥指纹)。 */
    snapshot: () => Omit<Parameters<typeof createFullBackup>[0], 'dataDir' | 'backupDir' | 'kind' | 'now' | 'keep'>;
    now?: () => Date;
    log: {
        info: (obj: object, msg: string) => void;
        warn: (obj: object, msg: string) => void;
    };
    /** 检查间隔,默认一分钟。 */
    intervalMs?: number;
}

export class BackupService {
    private timer: ReturnType<typeof setInterval> | null = null;
    private last: BackupRunResult | null = null;
    private retried = false;
    private readonly now: () => Date;

    constructor(private readonly deps: BackupServiceDeps) {
        this.now = deps.now ?? (() => new Date());
    }

    get backupDir(): string {
        return this.deps.backupDir;
    }

    settings(): AutoBackupSettings {
        return readAutoBackupSettings(this.deps.dataDir);
    }

    updateSettings(patch: Partial<AutoBackupSettings>): AutoBackupSettings {
        const next = normalizeAutoBackup({ ...this.settings(), ...patch });
        writeAutoBackupSettings(this.deps.dataDir, next);
        return next;
    }

    lastResult(): BackupRunResult | null {
        return this.last;
    }

    list(): Promise<FullBackupSummary[]> {
        return listFullBackups(this.deps.backupDir);
    }

    /** 做一份备份;失败抛 BackupError,同时记下结果。 */
    async run(kind: BackupKind): Promise<FullBackupSummary> {
        const now = this.now();
        const keep = kind === 'daily' ? this.settings().keep : DEFAULT_KEEP[kind];
        try {
            const { path, manifest } = await createFullBackup({
                ...this.deps.snapshot(),
                dataDir: this.deps.dataDir,
                backupDir: this.deps.backupDir,
                kind,
                now,
                keep,
                onWarning: (message) => this.deps.log.warn({ kind }, `full backup: ${message}`),
            });
            const name = path.split(/[\\/]/).pop()!;
            this.last = { kind, at: now.toISOString(), ok: true, name };
            this.deps.log.info(
                { kind, path, files: manifest.files.length, changed: manifest.changedWhileCopying.length },
                'full backup created',
            );
            return {
                name,
                path,
                kind,
                createdAt: manifest.createdAt,
                sizeBytes: manifest.files.reduce((sum, f) => sum + f.size, 0),
                schema: manifest.schema,
                appVersion: manifest.appVersion,
                secrets: manifest.secrets,
            };
        } catch (error) {
            const message = (error as Error).message;
            // 有一个正在跑时不覆盖它的结果
            if (!(error instanceof BackupError && error.code === 'busy')) {
                this.last = { kind, at: now.toISOString(), ok: false, error: message };
            }
            this.deps.log.warn({ kind, err: message }, 'full backup failed');
            throw error;
        }
    }

    /** 检查一次每日备份;失败时下一次检查再试一次,仍失败就等明天。不会抛错(定时器里调用,抛错会让进程退出)。 */
    async tick(): Promise<void> {
        try {
            await this.check();
        } catch (error) {
            this.deps.log.warn({ err: (error as Error).message }, 'daily backup check failed');
        }
    }

    private async check(): Promise<void> {
        const now = this.now();
        const settings = this.settings();
        const daily = (await this.list()).find((b) => b.kind === 'daily');
        const lastDaily = daily ? new Date(daily.createdAt) : null;
        const failedToday =
            this.last?.kind === 'daily' && !this.last.ok && localDay(new Date(this.last.at)) === localDay(now);
        if (!dailyBackupDue(settings, now, lastDaily)) return;
        if (failedToday && this.retried) return;
        if (failedToday) this.retried = true;
        else this.retried = false;
        await this.run('daily').catch(() => undefined);
    }

    start(): void {
        if (this.timer) return;
        this.timer = setInterval(() => void this.tick(), this.deps.intervalMs ?? 60_000);
        this.timer.unref?.();
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = null;
    }
}
