// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 每日自动备份(ADR 0056 第 2.3 节):设置的读写和纠正、到点判断、失败后只重试一次。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { currentSchema, migrate, migrations, openDatabase, type Connection } from '@fatcat-ai/storage';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    BackupService,
    dailyBackupDue,
    DEFAULT_AUTO_BACKUP,
    normalizeAutoBackup,
    readAutoBackupSettings,
} from './backup-service.js';

let dir: string;
let conn: Connection;
beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'fatcat-backup-service-'));
    conn = openDatabase(join(dir, 'db.sqlite'));
    await migrate(conn.sqlite, migrations);
});
afterEach(() => {
    conn.close();
    rmSync(dir, { recursive: true, force: true });
});

const local = (y: number, m: number, d: number, h: number, min = 0) => new Date(y, m - 1, d, h, min);

describe('自动备份设置', () => {
    it('不合法的值回到默认,文件坏了也用默认', () => {
        expect(normalizeAutoBackup({ enabled: 'yes', hour: 25, keep: 1.5 })).toEqual(DEFAULT_AUTO_BACKUP);
        expect(normalizeAutoBackup({ enabled: false, hour: 0, keep: 30 })).toEqual({
            enabled: false,
            hour: 0,
            keep: 30,
        });
        expect(readAutoBackupSettings(dir)).toEqual(DEFAULT_AUTO_BACKUP);
        writeFileSync(join(dir, 'backup.json'), '{not json');
        expect(readAutoBackupSettings(dir)).toEqual(DEFAULT_AUTO_BACKUP);
    });

    it('到了钟点、今天还没做才做;关掉就不做', () => {
        const s = DEFAULT_AUTO_BACKUP;
        expect(dailyBackupDue(s, local(2026, 12, 3, 2, 59), null)).toBe(false);
        expect(dailyBackupDue(s, local(2026, 12, 3, 3), null)).toBe(true);
        expect(dailyBackupDue(s, local(2026, 12, 3, 9), local(2026, 12, 3, 3, 1))).toBe(false);
        expect(dailyBackupDue(s, local(2026, 12, 4, 3), local(2026, 12, 3, 3, 1))).toBe(true);
        expect(dailyBackupDue({ ...s, enabled: false }, local(2026, 12, 4, 3), null)).toBe(false);
    });
});

describe('BackupService.tick', () => {
    const service = (now: () => Date, fail: { value: boolean }) =>
        new BackupService({
            dataDir: dir,
            backupDir: join(dir, 'backups', 'full'),
            snapshot: () => {
                if (fail.value) throw new Error('disk on fire');
                return {
                    sqlite: conn.sqlite,
                    appVersion: 'test',
                    schema: currentSchema(conn.sqlite),
                    masterKeyFingerprint: null,
                };
            },
            now,
            log: { info: () => undefined, warn: () => undefined },
        });

    it('一天只做一次', async () => {
        let now = local(2026, 12, 3, 3, 0);
        const svc = service(() => now, { value: false });
        await svc.tick();
        now = local(2026, 12, 3, 3, 1);
        await svc.tick();
        expect((await svc.list()).filter((b) => b.kind === 'daily')).toHaveLength(1);
        expect(svc.lastResult()).toMatchObject({ kind: 'daily', ok: true });
    });

    it('失败后下一次检查再试一次,仍失败就等明天', async () => {
        let now = local(2026, 12, 3, 3, 0);
        const fail = { value: true };
        const svc = service(() => now, fail);
        let attempts = 0;
        const run = svc.run.bind(svc);
        svc.run = (kind) => {
            attempts++;
            return run(kind);
        };
        await svc.tick();
        now = local(2026, 12, 3, 3, 1);
        await svc.tick();
        now = local(2026, 12, 3, 3, 2);
        await svc.tick();
        expect(attempts).toBe(2);
        expect(svc.lastResult()).toMatchObject({ kind: 'daily', ok: false, error: 'disk on fire' });
        fail.value = false;
        now = local(2026, 12, 4, 3, 0);
        await svc.tick();
        expect(attempts).toBe(3);
        expect(svc.lastResult()).toMatchObject({ ok: true });
    });

    it('收紧备份目录权限失败时备份照样成功,日志里记一条警告', async () => {
        const warnings: string[] = [];
        const svc = new BackupService({
            dataDir: dir,
            backupDir: join(dir, 'backups', 'full'),
            snapshot: () => ({
                sqlite: conn.sqlite,
                appVersion: 'test',
                schema: currentSchema(conn.sqlite),
                masterKeyFingerprint: null,
                restrict: (_d: string, warn: (m: string) => void) => warn('could not restrict x (icacls 5)'),
            }),
            now: () => local(2026, 12, 3, 3, 0),
            log: { info: () => undefined, warn: (_, msg) => warnings.push(msg) },
        });
        await svc.run('manual');
        expect(warnings).toEqual(['full backup: could not restrict x (icacls 5)']);
    });

    it('备份目录读不了时检查不抛错(定时器里抛错会让进程退出),只记警告', async () => {
        writeFileSync(join(dir, 'not-a-dir'), 'x');
        const warnings: string[] = [];
        const svc = new BackupService({
            dataDir: dir,
            // 备份目录本身是个文件:readdir 在 Linux 和 Windows 上都报 ENOTDIR。
            // 不能用 not-a-dir/full:Windows 上那是 ENOENT,会被当成「还没有备份」,接着去做备份。
            backupDir: join(dir, 'not-a-dir'),
            snapshot: () => {
                throw new Error('unused');
            },
            now: () => local(2026, 12, 3, 3, 0),
            log: { info: () => undefined, warn: (_, msg) => warnings.push(msg) },
        });
        await expect(svc.tick()).resolves.toBeUndefined();
        expect(warnings).toEqual(['daily backup check failed']);
    });
});
