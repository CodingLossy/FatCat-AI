// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 完整备份(ADR 0056 第 2 节):内容、清单、校验、按类别保留、空间不够、同时只跑一个。
import {
    chmodSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { currentSchema, migrations, openDatabase, migrate, type Connection } from '@fatcat-ai/storage';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    BackupError,
    createFullBackup,
    fullBackupDir,
    listFullBackups,
    preUpgradeBackup,
    readManifest,
    verifyFullBackup,
} from './full-backup.js';

let dir: string;
let conn: Connection;

function put(rel: string, content: string) {
    const path = join(dir, ...rel.split('/'));
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content);
}

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'fatcat-full-backup-'));
    conn = openDatabase(join(dir, 'db.sqlite'));
    await migrate(conn.sqlite, migrations);
    put('attachments/acc1/a.png', 'png-bytes');
    put('plugins/p1/index.js', 'console.log(1)');
    put('plugin-data/p1/state.json', '{}');
    put('home/notes.txt', 'hello');
    put('secrets.yaml.enc', 'ENCRYPTED');
    put('master.key', 'THE-KEY');
    put('backups/db-old.sqlite', 'old');
    put('tmp/x', 'tmp');
    put('.before-restore-20261201T000000Z/db.sqlite', 'old data');
});

afterEach(() => {
    conn.close();
    rmSync(dir, { recursive: true, force: true });
});

const backup = (kind: 'daily' | 'manual' | 'pre-upgrade', at: string, extra: object = {}) =>
    createFullBackup({
        sqlite: conn.sqlite,
        dataDir: dir,
        backupDir: fullBackupDir(dir, {}),
        kind,
        now: new Date(at),
        appVersion: '1.2.3',
        schema: currentSchema(conn.sqlite),
        masterKeyFingerprint: 'abcd1234',
        ...extra,
    });

describe('createFullBackup', () => {
    it('复制库快照、密钥文件、附件、插件、home;不放主密钥、backups、tmp、.before-restore', async () => {
        const { path, manifest } = await backup('manual', '2026-12-03T03:00:00Z');
        expect(path).toBe(join(dir, 'backups', 'full', 'full-20261203T030000Z-manual'));
        const paths = manifest.files.map((f) => f.path).sort();
        expect(paths).toEqual([
            'attachments/acc1/a.png',
            'db.sqlite',
            'home/notes.txt',
            'plugin-data/p1/state.json',
            'plugins/p1/index.js',
            'secrets.yaml.enc',
        ]);
        expect(manifest).toMatchObject({
            format: 'fatcat-ai-backup',
            version: 1,
            kind: 'manual',
            appVersion: '1.2.3',
            schema: migrations.length,
            secrets: 'encrypted',
            masterKeyFingerprint: 'abcd1234',
        });
        expect(existsSync(join(path, 'master.key'))).toBe(false);
        expect(readFileSync(join(path, 'attachments', 'acc1', 'a.png'), 'utf8')).toBe('png-bytes');
        // 库快照能打开,迁移号一致
        const copy = openDatabase(join(path, 'db.sqlite'));
        expect(currentSchema(copy.sqlite)).toBe(migrations.length);
        copy.close();
        expect(await verifyFullBackup(path)).toEqual([]);
        expect(readdirSync(join(dir, 'backups', 'full'))).toEqual(['full-20261203T030000Z-manual']);
    });

    it('密钥文件没加密时清单写 plaintext', async () => {
        rmSync(join(dir, 'secrets.yaml.enc'));
        put('secrets.yaml', 'KEY: value');
        const { manifest } = await backup('manual', '2026-12-03T03:00:00Z');
        expect(manifest.secrets).toBe('plaintext');
    });

    it('改了一个字节、少了文件时校验失败', async () => {
        const { path } = await backup('manual', '2026-12-03T03:00:00Z');
        writeFileSync(join(path, 'home', 'notes.txt'), 'hellO');
        rmSync(join(path, 'plugins', 'p1', 'index.js'));
        expect((await verifyFullBackup(path)).sort()).toEqual([
            'home/notes.txt: checksum mismatch',
            'plugins/p1/index.js: missing',
        ]);
        rmSync(join(path, 'manifest.json'));
        expect(await verifyFullBackup(path)).toEqual(['manifest.json is missing or not a FatCat-AI backup manifest']);
    });

    it('清单里的路径不能跳出备份目录', async () => {
        const { path } = await backup('manual', '2026-12-03T03:00:00Z');
        const manifest = (await readManifest(path))!;
        manifest.files.push({ path: '../../etc/passwd', size: 1, sha256: 'x' });
        writeFileSync(join(path, 'manifest.json'), JSON.stringify(manifest));
        expect(await verifyFullBackup(path)).toEqual(['../../etc/passwd: unsafe path']);
    });

    it('按类别保留:每日的只删每日的,手动的不受影响', async () => {
        await backup('manual', '2026-12-01T10:00:00Z');
        for (let day = 1; day <= 4; day++) {
            await backup('daily', `2026-12-0${day}T03:00:00Z`, { keep: 2 });
        }
        const names = (await listFullBackups(fullBackupDir(dir, {}))).map((b) => b.name);
        expect(names).toEqual([
            'full-20261204T030000Z-daily',
            'full-20261203T030000Z-daily',
            'full-20261201T100000Z-manual',
        ]);
    });

    it('空间不够时不开始,不留下半成品', async () => {
        const error = await backup('manual', '2026-12-03T03:00:00Z', { freeBytes: async () => 10 }).catch(
            (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(BackupError);
        expect((error as BackupError).code).toBe('no_space');
        expect(readdirSync(join(dir, 'backups', 'full'))).toEqual([]);
    });

    // root 读得了 000 权限的文件,只在普通用户下跑
    it.skipIf(process.getuid?.() === 0 || process.platform === 'win32')(
        '读不了的文件跳过并记进清单,备份照样成功',
        async () => {
            put('home/locked.txt', 'secret');
            chmodSync(join(dir, 'home', 'locked.txt'), 0o000);
            mkdirSync(join(dir, 'plugins', 'closed'));
            chmodSync(join(dir, 'plugins', 'closed'), 0o000);
            try {
                const { path, manifest } = await backup('manual', '2026-12-03T03:00:00Z');
                expect(manifest.skipped.sort()).toEqual(['home/locked.txt', 'plugins/closed/']);
                expect(manifest.files.map((f) => f.path)).not.toContain('home/locked.txt');
                expect(existsSync(join(path, 'home', 'locked.txt'))).toBe(false);
                expect(await verifyFullBackup(path)).toEqual([]);
            } finally {
                chmodSync(join(dir, 'home', 'locked.txt'), 0o600);
                chmodSync(join(dir, 'plugins', 'closed'), 0o700);
            }
        },
    );

    it('写任何文件之前先把备份目录收紧为当前用户(Windows 上 mode 不起作用)', async () => {
        const seen: { dir: string; empty: boolean }[] = [];
        const { path } = await backup('manual', '2026-12-03T03:00:00Z', {
            restrict: (d: string) => seen.push({ dir: d, empty: readdirSync(d).length === 0 }),
        });
        expect(seen).toEqual([{ dir: `${path}.partial`, empty: true }]);
    });

    it('收紧权限失败时备份照样成功,并把警告交给调用者写日志', async () => {
        const warnings: string[] = [];
        const { manifest } = await backup('manual', '2026-12-03T03:00:00Z', {
            restrict: (_d: string, warn: (m: string) => void) =>
                warn('could not restrict full-x.partial to the current user (icacls 5)'),
            onWarning: (m: string) => warnings.push(m),
        });
        expect(manifest.files.length).toBeGreaterThan(0);
        expect(warnings).toEqual(['could not restrict full-x.partial to the current user (icacls 5)']);
    });

    it('同一个备份目录同时只跑一个', async () => {
        const first = backup('manual', '2026-12-03T03:00:00Z');
        const second = await backup('daily', '2026-12-03T03:00:01Z').catch((e: unknown) => e);
        expect((second as BackupError).code).toBe('busy');
        await first;
    });

    it('FATCAT_AI_BACKUP_DIR 改备份目录', () => {
        expect(fullBackupDir(dir, { FATCAT_AI_BACKUP_DIR: '/mnt/other' })).toBe('/mnt/other');
        expect(fullBackupDir(dir, { FATCAT_AI_BACKUP_DIR: ' ' })).toBe(join(dir, 'backups', 'full'));
    });
});

describe('preUpgradeBackup', () => {
    const logs: string[] = [];
    const log = {
        info: (_: object, msg: string) => logs.push(`info ${msg}`),
        warn: (_: object, msg: string) => logs.push(`warn ${msg}`),
    };
    const options = () => ({
        sqlite: conn.sqlite,
        dataDir: dir,
        backupDir: fullBackupDir(dir, {}),
        now: new Date('2026-12-03T03:00:00Z'),
        appVersion: '1.2.3',
        schema: 1,
        masterKeyFingerprint: null,
        freeBytes: async () => 10,
    });

    it('做不成时默认拒绝升级,消息里写明怎么绕过', async () => {
        const error = await preUpgradeBackup(options(), {}, log).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(BackupError);
        expect((error as BackupError).code).toBe('no_space');
        expect((error as Error).message).toContain('FATCAT_AI_SKIP_PRE_UPGRADE_BACKUP=1');
        expect((error as Error).message).toContain('FATCAT_AI_BACKUP_DIR');
    });

    it('设置 FATCAT_AI_SKIP_PRE_UPGRADE_BACKUP=1 时记警告、照常升级', async () => {
        logs.length = 0;
        expect(await preUpgradeBackup(options(), { FATCAT_AI_SKIP_PRE_UPGRADE_BACKUP: '1' }, log)).toBe('skipped');
        expect(logs).toEqual([expect.stringMatching(/^warn full backup before upgrade failed; continuing/)]);
        expect(await preUpgradeBackup({ ...options(), freeBytes: async () => 1e12 }, {}, log)).toBe('done');
    });
});
