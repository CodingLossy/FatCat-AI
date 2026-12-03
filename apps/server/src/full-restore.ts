// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 从完整备份恢复(ADR 0056 第 3 节),离线命令 `backup restore <目录>` 用。任何一步失败都停下,现有数据不变:
// 1 服务器在运行就拒绝;2 校验清单和每个文件;3 备份比程序新就拒绝;4 用当前的主密钥试着解开密钥文件和两步验证;
// 5 把数据目录里现有的内容(除了 .before-restore-* 和 backups/)挪进 .before-restore-<时间>/,不删除,再复制备份内容;
//   主密钥和 backup.json(整个安装的设置,不在备份里)从那个子目录带回来。挪动或复制中途失败时恢复原状。
import { copyFile, mkdir, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { decryptSecrets, keyFingerprint, SECRETS_ENC_FILE } from '@fatcat-ai/providers';
import { openDatabase } from '@fatcat-ai/storage';
import { BACKUP_SETTINGS_FILE } from './backup-service.js';
import { dataDirMasterKey, MASTER_KEY_FILE } from './data-dir.js';
import { type BackupManifest, readManifest, verifyFullBackup } from './full-backup.js';
import { runningServerPid } from './server-lock.js';

export const BEFORE_RESTORE_PREFIX = '.before-restore-';
/** 恢复时留在原处的:以前恢复留下的子目录、备份目录(要恢复的备份可能就在里面)。 */
const STAYS = (name: string) => name.startsWith(BEFORE_RESTORE_PREFIX) || name === 'backups';
/** 从挪走的内容里带回来的:主密钥不在备份里;backup.json 是整个安装的设置。 */
const CARRIED_BACK = [MASTER_KEY_FILE, BACKUP_SETTINGS_FILE];

export type RestoreErrorCode = 'running' | 'invalid' | 'newer' | 'key' | 'failed';

export class RestoreError extends Error {
    constructor(
        readonly code: RestoreErrorCode,
        message: string,
        options?: { cause?: unknown },
    ) {
        super(message, options);
        this.name = 'RestoreError';
    }
}

export interface RestoreOptions {
    dataDir: string;
    /** 要恢复的完整备份目录。 */
    from: string;
    env: NodeJS.ProcessEnv;
    now: Date;
    /** 这个程序认识的最新迁移号。 */
    latestSchema: number;
    /** 测试用:服务器是否在运行。 */
    serverRunning?: (dataDir: string) => boolean;
}

export interface RestoreResult {
    manifest: BackupManifest;
    /** 原有内容挪到的子目录。 */
    movedTo: string;
}

const stamp = (d: Date) =>
    d
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}Z$/, 'Z');
const inside = (parent: string, child: string) => {
    const rel = relative(resolve(parent), resolve(child));
    return rel === '' || (!rel.startsWith('..') && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel));
};

/** 第 4 步:密钥文件是加密的或库里有两步验证时,用恢复后会用到的主密钥试着解开。 */
async function checkMasterKey(options: RestoreOptions, manifest: BackupManifest): Promise<void> {
    let key: Buffer | null = null;
    let keyError: string | null = null;
    try {
        key = dataDirMasterKey(options.dataDir, options.env).current().key;
    } catch (error) {
        keyError = (error as Error).message;
    }
    const need = manifest.masterKeyFingerprint
        ? ` The backup was made with the master key whose fingerprint is ${manifest.masterKeyFingerprint}.`
        : '';
    const fail = (what: string): never => {
        const have = key ? ` The current master key has fingerprint ${keyFingerprint(key)}.` : '';
        throw new RestoreError(
            'key',
            `${what} cannot be decrypted with the current master key${keyError ? ` (${keyError})` : key ? '' : ' (there is none)'}.` +
                `${need}${have} Put that key in master.key in the data directory or set FATCAT_MASTER_KEY, then run this again.`,
        );
    };
    const tryDecrypt = (envelope: string, what: string) => {
        if (!key) fail(what);
        try {
            decryptSecrets(envelope, key!);
        } catch {
            fail(what);
        }
    };

    if (manifest.secrets === 'encrypted') {
        tryDecrypt(await readFile(join(options.from, SECRETS_ENC_FILE), 'utf8'), 'The secrets file in the backup');
    }
    // 库的副本放到临时目录里打开,不在备份目录里留下 -wal / -shm
    const tmp = join(tmpdir(), `fatcat-restore-${process.pid}-${Date.now()}.sqlite`);
    await copyFile(join(options.from, 'db.sqlite'), tmp);
    let envelope: string | undefined;
    try {
        const conn = openDatabase(tmp);
        try {
            const table = conn.sqlite
                .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'totp_credentials'")
                .get();
            if (table) {
                envelope = conn.sqlite
                    .prepare<[], { secretEnc: string }>(
                        'SELECT secret_enc AS "secretEnc" FROM totp_credentials LIMIT 1',
                    )
                    .get()?.secretEnc;
            }
        } finally {
            conn.close();
        }
    } finally {
        for (const suffix of ['', '-wal', '-shm']) await rm(`${tmp}${suffix}`, { force: true });
    }
    if (envelope) tryDecrypt(envelope, 'The two-step verification secret in the backup');
}

/** 把 from 里的 names 挪到 to;失败时把已经挪走的挪回去再抛出。 */
async function moveAll(from: string, to: string, names: string[]): Promise<void> {
    const moved: string[] = [];
    try {
        for (const name of names) {
            await rename(join(from, name), join(to, name));
            moved.push(name);
        }
    } catch (error) {
        for (const name of moved.reverse()) await rename(join(to, name), join(from, name)).catch(() => undefined);
        throw error;
    }
}

export async function restoreFullBackup(options: RestoreOptions): Promise<RestoreResult> {
    const { dataDir, from, now } = options;
    // 1. 服务器在运行就拒绝
    const running = options.serverRunning ?? ((dir: string) => runningServerPid(dir) !== null);
    if (running(dataDir)) {
        throw new RestoreError('running', 'The server is running. Stop it first, then run this again.');
    }
    // 要恢复的备份不能在会被挪走的地方
    if (inside(dataDir, from) && !inside(join(dataDir, 'backups'), from)) {
        throw new RestoreError(
            'invalid',
            'The backup is inside the data directory but not under backups/; move it somewhere else first.',
        );
    }
    // 2. 校验
    const manifest = await readManifest(from);
    const problems = manifest ? await verifyFullBackup(from) : ['manifest.json is missing or not a FatCat-AI backup'];
    if (!manifest || problems.length > 0) {
        throw new RestoreError('invalid', `The backup does not match its manifest: ${problems.join('; ')}`);
    }
    // 3. 迁移号
    if (manifest.schema > options.latestSchema) {
        throw new RestoreError(
            'newer',
            `The backup is from a newer version (schema ${manifest.schema}, app ${manifest.appVersion}); ` +
                `this program knows schema ${options.latestSchema}. Upgrade the program first.`,
        );
    }
    // 4. 主密钥
    await checkMasterKey(options, manifest);

    // 5. 挪走现有内容,复制备份
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const movedTo = join(dataDir, `${BEFORE_RESTORE_PREFIX}${stamp(now)}`);
    await mkdir(movedTo, { mode: 0o700 });
    const existing = (await readdir(dataDir)).filter((name) => !STAYS(name));
    try {
        await moveAll(dataDir, movedTo, existing);
    } catch (error) {
        await rm(movedTo, { recursive: true, force: true }).catch(() => undefined);
        throw new RestoreError('failed', `Could not move the current data aside: ${(error as Error).message}`, {
            cause: error,
        });
    }
    try {
        for (const file of manifest.files) {
            const to = join(dataDir, ...file.path.split('/'));
            await mkdir(dirname(to), { recursive: true, mode: 0o700 });
            await copyFile(join(from, ...file.path.split('/')), to);
        }
        for (const name of CARRIED_BACK) {
            const kept = join(movedTo, name);
            if (await stat(kept).catch(() => null)) await copyFile(kept, join(dataDir, name));
        }
    } catch (error) {
        // 复制到一半:删掉复制进来的,把原来的挪回去
        for (const name of await readdir(dataDir)) {
            if (!STAYS(name)) await rm(join(dataDir, name), { recursive: true, force: true });
        }
        const back = await moveAll(movedTo, dataDir, existing).then(
            () => true,
            () => false,
        );
        if (!back) {
            // 挪不回去时什么都不删:原来的内容都还在 movedTo 里
            throw new RestoreError(
                'failed',
                `Restore failed: ${(error as Error).message}. Your previous data is in ${movedTo}; move it back by hand.`,
                { cause: error },
            );
        }
        await rm(movedTo, { recursive: true, force: true }).catch(() => undefined);
        throw new RestoreError('failed', `Restore failed and nothing was changed: ${(error as Error).message}`, {
            cause: error,
        });
    }
    return { manifest, movedTo };
}
