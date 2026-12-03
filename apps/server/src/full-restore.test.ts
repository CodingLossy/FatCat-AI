// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 从完整备份恢复(ADR 0056 第 3 节):端到端恢复、原有内容挪进 .before-restore-*、主密钥带回;
// 服务器在运行、备份被改过、备份更新、主密钥不对时什么都不改。
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encryptSecrets, parseMasterKey } from '@fatcat-ai/providers';
import { createRepositories, currentSchema, migrations, openStorage } from '@fatcat-ai/storage';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runBackupCommand } from './backup-cli.js';
import { createFullBackup, fullBackupDir, isSafeManifestPath } from './full-backup.js';
import { RestoreError, restoreFullBackup } from './full-restore.js';

const KEY = 'ab'.repeat(32);
const OTHER_KEY = 'cd'.repeat(32);
const LATEST = Math.max(...migrations.map((m) => m.id));

let root: string;
let dir: string;
let backupPath: string;

const put = (rel: string, content: string) => {
    const path = join(dir, ...rel.split('/'));
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content);
};
const read = (rel: string) => readFileSync(join(dir, ...rel.split('/')), 'utf8');
const usernames = async () => {
    const { conn } = await openStorage({ dataDir: dir });
    try {
        return (
            conn.sqlite.prepare('SELECT username FROM owners ORDER BY username').all() as { username: string }[]
        ).map((r) => r.username);
    } finally {
        conn.close();
    }
};

beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'fatcat-restore-'));
    dir = join(root, 'data');
    mkdirSync(dir);
    put('master.key', `${KEY}\n`);
    put('secrets.yaml.enc', encryptSecrets('OPENAI_API_KEY: sk-test\n', parseMasterKey(KEY)));
    put('attachments/a/x.png', 'old-png');
    put('home/notes.txt', 'v1');
    put('backup.json', '{"enabled":true,"hour":5,"keep":3}\n');
    const { conn } = await openStorage({ dataDir: dir });
    const repos = createRepositories(conn);
    const owner = repos.owners.create({ username: 'owner', passwordHash: 'x' });
    repos.totp.saveSetup(owner.id, encryptSecrets('JBSWY3DPEHPK3PXP', parseMasterKey(KEY)));
    const { path } = await createFullBackup({
        sqlite: conn.sqlite,
        dataDir: dir,
        backupDir: fullBackupDir(dir, {}),
        kind: 'manual',
        now: new Date('2026-12-03T03:00:00Z'),
        appVersion: '1.2.3',
        schema: currentSchema(conn.sqlite),
        masterKeyFingerprint: 'fp-of-ab',
    });
    backupPath = path;
    // 备份之后的改动:恢复后应该回到备份时的样子
    repos.owners.create({ username: 'later', passwordHash: 'x' });
    conn.close();
    put('home/notes.txt', 'v2');
    put('home/new.txt', 'new');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const restore = (extra: Partial<Parameters<typeof restoreFullBackup>[0]> = {}) =>
    restoreFullBackup({
        dataDir: dir,
        from: backupPath,
        env: {},
        now: new Date('2026-12-03T04:00:00Z'),
        latestSchema: LATEST,
        serverRunning: () => false,
        ...extra,
    });
const unchanged = async () => {
    expect(read('home/notes.txt')).toBe('v2');
    expect(await usernames()).toEqual(['later', 'owner']);
    expect(readdirSync(dir).some((n) => n.startsWith('.before-restore-'))).toBe(false);
};
const failure = (p: Promise<unknown>) =>
    p.then(
        () => null,
        (e: unknown) => e as RestoreError,
    );

describe('restoreFullBackup', () => {
    it('回到备份时的样子;原有内容挪进 .before-restore-*;主密钥、backup.json 和 backups/ 留着', async () => {
        const { movedTo } = await restore();
        expect(movedTo).toBe(join(dir, '.before-restore-20261203T040000Z'));
        expect(await usernames()).toEqual(['owner']);
        expect(read('home/notes.txt')).toBe('v1');
        expect(existsSync(join(dir, 'home', 'new.txt'))).toBe(false);
        expect(read('attachments/a/x.png')).toBe('old-png');
        expect(read('master.key')).toBe(`${KEY}\n`);
        expect(read('backup.json')).toContain('"hour":5');
        expect(existsSync(join(dir, 'manifest.json'))).toBe(false);
        expect(existsSync(join(backupPath, 'manifest.json'))).toBe(true);
        // 原来的内容一样不少,都在子目录里
        expect(readFileSync(join(movedTo, 'home', 'new.txt'), 'utf8')).toBe('new');
        expect(readFileSync(join(movedTo, 'home', 'notes.txt'), 'utf8')).toBe('v2');
        expect(readdirSync(dir).sort()).toEqual([
            '.before-restore-20261203T040000Z',
            'attachments',
            'backup.json',
            'backups',
            'db.sqlite',
            'home',
            'master.key',
            'secrets.yaml.enc',
        ]);
    });

    it('服务器在运行时拒绝', async () => {
        expect((await failure(restore({ serverRunning: () => true })))?.code).toBe('running');
        await unchanged();
    });

    it('备份被改过时拒绝', async () => {
        writeFileSync(join(backupPath, 'home', 'notes.txt'), 'v9');
        const error = await failure(restore());
        expect(error?.code).toBe('invalid');
        expect(error?.message).toContain('home/notes.txt: checksum mismatch');
        await unchanged();
    });

    it('备份比程序新时拒绝', async () => {
        const error = await failure(restore({ latestSchema: 1 }));
        expect(error?.code).toBe('newer');
        await unchanged();
    });

    it('主密钥对不上时拒绝,说明需要哪把钥匙', async () => {
        put('master.key', `${OTHER_KEY}\n`);
        const error = await failure(restore());
        expect(error?.code).toBe('key');
        expect(error?.message).toContain('fp-of-ab');
        await unchanged();
        // 用环境变量给出正确的钥匙就能恢复
        await restore({ env: { FATCAT_MASTER_KEY: KEY } });
        expect(read('home/notes.txt')).toBe('v1');
    });

    it('备份在数据目录里、又不在 backups/ 下时拒绝', async () => {
        const error = await failure(restore({ from: join(dir, 'home') }));
        expect(error?.code).toBe('invalid');
        await unchanged();
    });
});

describe('backup restore 命令', () => {
    it('成功时退出码 0 并告诉下一步;失败时 1', async () => {
        const out: string[] = [];
        const err: string[] = [];
        const io = {
            dataDir: dir,
            env: {},
            out: (l: string) => out.push(l),
            err: (l: string) => err.push(l),
            now: () => new Date('2026-12-03T04:00:00Z'),
            serverRunning: () => false,
        };
        expect(await runBackupCommand(['restore', join(root, 'nope')], io)).toBe(1);
        expect(err[0]).toContain('manifest.json is missing');
        expect(await runBackupCommand(['restore', backupPath], io)).toBe(0);
        expect(out[1]).toBe(`Your previous data is in ${join(dir, '.before-restore-20261203T040000Z')}.`);
        expect(out.join('\n')).not.toContain('sk-test');
    });
});

describe('恢复中途失败', () => {
    it('复制到一半失败:原来的数据全部挪回,空子目录删掉', async () => {
        let n = 0;
        const error = await failure(
            restore({
                fs: {
                    copyFile: async (a, b) => {
                        if (++n === 3) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
                        await copyFile(a, b);
                    },
                },
            }),
        );
        expect(error?.code).toBe('failed');
        expect(error?.message).toContain('Nothing was changed');
        expect(read('home/new.txt')).toBe('new');
        await unchanged();
    });

    it('挪回也失败时什么都不删,告诉原来的数据在哪里', async () => {
        let copies = 0;
        const error = await failure(
            restore({
                fs: {
                    copyFile: async (a, b) => {
                        if (++copies === 2) throw new Error('disk full');
                        await copyFile(a, b);
                    },
                    // 挪回 home 时失败(Windows 上文件被占用)
                    rename: async (a, b) => {
                        if (String(b) === join(dir, 'home')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
                        await rename(a, b);
                    },
                },
            }),
        );
        const movedTo = join(dir, '.before-restore-20261203T040000Z');
        expect(error?.code).toBe('failed');
        expect(error?.message).toContain(movedTo);
        expect(error?.message).toContain('home');
        // 没挪回去的还在子目录里,一个字节都没删
        expect(readFileSync(join(movedTo, 'home', 'new.txt'), 'utf8')).toBe('new');
        expect(readFileSync(join(movedTo, 'home', 'notes.txt'), 'utf8')).toBe('v2');
        expect(read('master.key')).toBe(`${KEY}\n`);
    });

    it('挪走现有内容时失败:已挪走的挪回去,什么都不改', async () => {
        let n = 0;
        const error = await failure(
            restore({
                fs: {
                    rename: async (a, b) => {
                        if (++n === 3) throw Object.assign(new Error('in use'), { code: 'EBUSY' });
                        await rename(a, b);
                    },
                },
            }),
        );
        expect(error?.code).toBe('failed');
        expect(error?.message).toContain('Nothing was changed');
        await unchanged();
    });

    it('清单里有反斜杠、盘符或 .. 的路径时拒绝,什么都不改', async () => {
        for (const bad of ['..\\..\\evil.txt', 'C:/evil.txt', 'home/../../evil.txt', 'home/./x', 'a\u0000b']) {
            expect(isSafeManifestPath(bad), bad).toBe(false);
        }
        expect(isSafeManifestPath('home/notes.txt')).toBe(true);
        const manifestPath = join(backupPath, 'manifest.json');
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { files: { path: string }[] };
        manifest.files[0]!.path = '..\\..\\evil.txt';
        writeFileSync(manifestPath, JSON.stringify(manifest));
        const error = await failure(restore());
        expect(error?.code).toBe('invalid');
        expect(error?.message).toContain('unsafe path');
        expect(existsSync(join(root, 'evil.txt'))).toBe(false);
        await unchanged();
    });
});
