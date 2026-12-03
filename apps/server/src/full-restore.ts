// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 从完整备份恢复(ADR 0056 第 3 节),离线命令 `backup restore <目录>` 用。任何一步失败都停下,现有数据不变:
// 1 服务器在运行就拒绝;2 校验清单和每个文件;3 备份比程序新就拒绝;4 用当前的主密钥试着解开密钥文件和两步验证;
// 5 把数据目录里现有的内容(除了 .before-restore-* 和 backups/)挪进 .before-restore-<时间>/,不删除,再复制备份内容;
//   主密钥和 backup.json(整个安装的设置,不在备份里)从那个子目录带回来。挪动或复制中途失败时恢复原状。
import { copyFile, mkdir, readdir, readFile, rename, rm, rmdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { decryptSecrets, keyFingerprint, SECRETS_ENC_FILE } from '@fatcat-ai/providers';
import { openDatabase } from '@fatcat-ai/storage';
import { BACKUP_SETTINGS_FILE } from './backup-service.js';
import { dataDirMasterKey, MASTER_KEY_FILE } from './data-dir.js';
import { type BackupManifest, isSafeManifestPath, readManifest, verifyFullBackup } from './full-backup.js';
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
    /** 测试用:替换改名和复制,模拟中途失败。 */
    fs?: { rename?: typeof rename; copyFile?: typeof copyFile };
}

export interface RestoreResult {
    manifest: BackupManifest;
    /** 原有内容挪到的子目录。 */
    movedTo: string;
}

/** 清单里的路径拼到 base 下;跳出 base 的(包括 Windows 的 ..\\ 和盘符)一律拒绝。 */
function safeTarget(base: string, rel: string): string {
    const target = resolve(base, ...rel.split('/'));
    if (!isSafeManifestPath(rel) || !inside(base, target) || resolve(base) === target) {
        throw new RestoreError('invalid', `${rel}: unsafe path in the manifest`);
    }
    return target;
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

/** 把 names 从 from 挪到 to。stopOnError 时遇到第一个错误就停;否则尽量都挪。返回挪成的、没挪成的和第一个错误。 */
async function moveEach(
    move: typeof rename,
    from: string,
    to: string,
    names: readonly string[],
    stopOnError: boolean,
): Promise<{ moved: string[]; failed: string[]; error: unknown }> {
    const moved: string[] = [];
    const failed: string[] = [];
    let error: unknown = null;
    for (const name of names) {
        try {
            await move(join(from, name), join(to, name));
            moved.push(name);
        } catch (e) {
            error ??= e;
            failed.push(name);
            if (stopOnError) break;
        }
    }
    return { moved, failed, error };
}

/** 原来的内容已经全部挪回去之后,删掉空的子目录。只用非递归的 rmdir:目录不空就删不掉,不会误删数据。 */
const removeIfEmpty = (dir: string) => rmdir(dir).catch(() => undefined);

/** 挪回失败时什么都不删,告诉用户原来的数据在哪里。 */
function leftBehind(movedTo: string, failed: string[], cause: unknown, why: string): RestoreError {
    return new RestoreError(
        'failed',
        `${why} Some of your previous data could not be moved back (${failed.join(', ')}): ` +
            `it is still in ${movedTo}. Nothing was deleted; move it back into the data directory by hand.`,
        { cause },
    );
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

    // 清单里的每个路径拼出来都还在数据目录和备份目录里面(verifyFullBackup 已经拦过一次,这里再按真实路径确认)
    for (const file of manifest.files) {
        safeTarget(dataDir, file.path);
        safeTarget(from, file.path);
    }

    // 5. 挪走现有内容,复制备份
    const move = options.fs?.rename ?? rename;
    const copy = options.fs?.copyFile ?? copyFile;
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    const movedTo = join(dataDir, `${BEFORE_RESTORE_PREFIX}${stamp(now)}`);
    await mkdir(movedTo, { mode: 0o700 });
    const existing = (await readdir(dataDir)).filter((name) => !STAYS(name));
    const away = await moveEach(move, dataDir, movedTo, existing, true);
    if (away.error) {
        const why = `Could not move the current data aside: ${(away.error as Error).message}.`;
        const back = await moveEach(move, movedTo, dataDir, away.moved, false);
        if (back.failed.length > 0) throw leftBehind(movedTo, back.failed, away.error, why);
        await removeIfEmpty(movedTo);
        throw new RestoreError('failed', `${why} Nothing was changed.`, { cause: away.error });
    }
    try {
        for (const file of manifest.files) {
            const to = safeTarget(dataDir, file.path);
            await mkdir(dirname(to), { recursive: true, mode: 0o700 });
            await copy(safeTarget(from, file.path), to);
        }
        for (const name of CARRIED_BACK) {
            const kept = join(movedTo, name);
            if (await stat(kept).catch(() => null)) await copy(kept, join(dataDir, name));
        }
    } catch (error) {
        const why = `Restore failed: ${(error as Error).message}.`;
        // 复制到一半:数据目录里现在只有从备份复制进来的(原来的都在 movedTo 里),删掉它们,再把原来的挪回去
        for (const name of await readdir(dataDir)) {
            if (!STAYS(name)) await rm(join(dataDir, name), { recursive: true, force: true });
        }
        const back = await moveEach(move, movedTo, dataDir, existing, false);
        if (back.failed.length > 0) throw leftBehind(movedTo, back.failed, error, why);
        await removeIfEmpty(movedTo);
        throw new RestoreError('failed', `${why} Nothing was changed.`, { cause: error });
    }
    return { manifest, movedTo };
}
