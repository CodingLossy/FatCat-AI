// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 完整备份(ADR 0056 第 2 节):一个目录,里面是库的一致快照、附件、插件、home/、密钥文件和 manifest.json。
// 服务器运行时也能做:库用 SQLite 备份接口,其他文件在库快照之后复制,复制期间变了的文件记进清单。
// 主密钥(master.key)永远不放进来;backups/、tmp/、.before-restore-*/ 也不放。
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, type Dirent } from 'node:fs';
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { restrictToCurrentUser, SECRETS_ENC_FILE, SECRETS_FILE } from '@fatcat-ai/providers';
import type { Connection } from '@fatcat-ai/storage';

export type BackupKind = 'daily' | 'manual' | 'pre-upgrade';
export const BACKUP_KINDS: readonly BackupKind[] = ['daily', 'manual', 'pre-upgrade'];

/** 每一类默认保留的份数;按类别分开删,互不挤占(第 2.3 节)。每日的份数管理员可以改。 */
export const DEFAULT_KEEP: Record<BackupKind, number> = { daily: 7, manual: 5, 'pre-upgrade': 5 };

export const MANIFEST_FILE = 'manifest.json';
/** 和数据库、密钥文件一起复制的目录(相对数据目录)。 */
export const COPIED_DIRS = ['attachments', 'plugins', 'plugin-data', 'home'] as const;

/** 默认的完整备份目录:<数据目录>/backups/full;FATCAT_AI_BACKUP_DIR 可以改到别的盘。 */
export function fullBackupDir(dataDir: string, env: NodeJS.ProcessEnv = process.env): string {
    const custom = env.FATCAT_AI_BACKUP_DIR?.trim();
    return custom ? custom : join(dataDir, 'backups', 'full');
}

export interface ManifestFile {
    path: string;
    size: number;
    sha256: string;
}

export interface BackupManifest {
    format: 'fatcat-ai-backup';
    version: 1;
    kind: BackupKind;
    createdAt: string;
    appVersion: string;
    /** 最后一个已执行的迁移号;恢复时比较新旧。 */
    schema: number;
    secrets: 'encrypted' | 'plaintext' | 'none';
    /** 主密钥摘要的前几位(keyFingerprint),只用来提示要哪把钥匙;没有主密钥时为 null。 */
    masterKeyFingerprint: string | null;
    files: ManifestFile[];
    /** 复制期间大小或修改时间变了的文件(多半是插件正在写的数据)。 */
    changedWhileCopying: string[];
    /** 没有复制的符号链接等特殊文件。 */
    skipped: string[];
}

export interface FullBackupSummary {
    name: string;
    path: string;
    kind: BackupKind;
    createdAt: string;
    sizeBytes: number;
    schema: number;
    appVersion: string;
    secrets: BackupManifest['secrets'];
}

export class BackupError extends Error {
    constructor(
        readonly code: 'busy' | 'no_space' | 'failed',
        message: string,
        options?: { cause?: unknown },
    ) {
        super(message, options);
        this.name = 'BackupError';
    }
}

export interface CreateFullBackupOptions {
    sqlite: Connection['sqlite'];
    dataDir: string;
    backupDir: string;
    kind: BackupKind;
    now: Date;
    appVersion: string;
    schema: number;
    masterKeyFingerprint: string | null;
    /** 这一类保留的份数;默认 DEFAULT_KEEP。 */
    keep?: number;
    /** 测试用:剩余空间(字节)。 */
    freeBytes?: (dir: string) => Promise<number>;
    /** 测试用:替换收紧目录权限(默认 Windows 上用 icacls 只留当前用户,其他系统 chmod 700)。 */
    restrict?: (dir: string, onWarning: (message: string) => void) => void;
    /** 不影响备份成败的问题(例如收紧权限失败),由调用者写进日志。 */
    onWarning?: (message: string) => void;
}

const NAME = /^full-(\d{8}T\d{6}Z)-(daily|manual|pre-upgrade)$/;
const PARTIAL_SUFFIX = '.partial';
/** 比这更旧的 .partial 目录是之前中断留下的,可以删。 */
const STALE_PARTIAL_MS = 24 * 60 * 60 * 1000;

const running = new Set<string>();

function stamp(date: Date): string {
    return date
        .toISOString()
        .replace(/[-:]/g, '')
        .replace(/\.\d{3}Z$/, 'Z');
}

function parseStamp(value: string): string {
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(value)!;
    return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
}

/** 读不了的文件或目录:跳过、记进清单,不让整份备份失败(附件、插件、home 里一个坏文件不该挡住备份和升级)。 */
const UNREADABLE = new Set(['EACCES', 'EPERM', 'EBUSY', 'ELOOP', 'EISDIR', 'ENOTDIR', 'EIO']);
const isUnreadable = (error: unknown) => UNREADABLE.has((error as NodeJS.ErrnoException).code ?? '');

/** 递归列出 dir 下的普通文件(相对 root 的路径,用 / 分隔);符号链接等和读不了的目录放进 skipped。 */
async function walk(root: string, dir: string, files: string[], skipped: string[]): Promise<void> {
    let entries: Dirent[];
    try {
        entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        if (isUnreadable(error)) {
            skipped.push(`${relative(root, dir).split(sep).join('/')}/`);
            return;
        }
        throw error;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        const full = join(dir, entry.name);
        const rel = relative(root, full).split(sep).join('/');
        if (entry.isDirectory()) await walk(root, full, files, skipped);
        else if (entry.isFile()) files.push(rel);
        else skipped.push(rel);
    }
}

async function sizeOf(path: string): Promise<number> {
    try {
        const s = await lstat(path);
        if (s.isFile()) return s.size;
        if (!s.isDirectory()) return 0;
        let total = 0;
        for (const entry of await readdir(path)) total += await sizeOf(join(path, entry));
        return total;
    } catch {
        return 0;
    }
}

async function hashFile(path: string): Promise<string> {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
    return hash.digest('hex');
}

/** 边复制边算 SHA-256;目标文件权限 600。 */
async function copyWithHash(from: string, to: string): Promise<string> {
    await mkdir(dirname(to), { recursive: true, mode: 0o700 });
    const hash = createHash('sha256');
    const tap = new Transform({
        transform(chunk: Buffer, _encoding, done) {
            hash.update(chunk);
            done(null, chunk);
        },
    });
    await pipeline(createReadStream(from), tap, createWriteStream(to, { mode: 0o600 }));
    return hash.digest('hex');
}

async function defaultFreeBytes(dir: string): Promise<number> {
    const s = await statfs(dir);
    return Number(s.bavail) * Number(s.bsize);
}

/** 删掉之前中断留下的 .partial 目录(超过一天的;更新的可能是另一个进程正在做的)。 */
async function removeStalePartials(backupDir: string, now: Date): Promise<void> {
    for (const entry of await readdir(backupDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !entry.name.endsWith(PARTIAL_SUFFIX)) continue;
        const path = join(backupDir, entry.name);
        const s = await stat(path).catch(() => null);
        if (s && now.getTime() - s.mtimeMs > STALE_PARTIAL_MS) await rm(path, { recursive: true, force: true });
    }
}

/** 同一类只留最近 keep 份(按名字里的时间排序)。 */
export async function pruneFullBackups(backupDir: string, kind: BackupKind, keep: number): Promise<string[]> {
    const mine = (await readdir(backupDir)).filter((name) => NAME.exec(name)?.[2] === kind).sort();
    const removed = mine.slice(0, Math.max(0, mine.length - keep));
    for (const name of removed) await rm(join(backupDir, name), { recursive: true, force: true });
    return removed;
}

/** 做一份完整备份,返回它的目录和清单。同一个备份目录同一时间只跑一个。 */
export async function createFullBackup(
    options: CreateFullBackupOptions,
): Promise<{ path: string; manifest: BackupManifest }> {
    const { dataDir, backupDir, kind, now } = options;
    if (running.has(backupDir)) throw new BackupError('busy', 'A backup is already running.');
    running.add(backupDir);
    const name = `full-${stamp(now)}-${kind}`;
    const target = join(backupDir, name);
    const partial = `${target}${PARTIAL_SUFFIX}`;
    try {
        await mkdir(backupDir, { recursive: true, mode: 0o700 });
        await removeStalePartials(backupDir, now);
        if (existsSync(target)) throw new BackupError('busy', `${name} already exists.`);

        // 估算大小 × 1.2 超过剩余空间就不开始(第 2.2 节)
        const dbPath = join(dataDir, 'db.sqlite');
        let estimate = (await sizeOf(dbPath)) + (await sizeOf(`${dbPath}-wal`));
        for (const d of COPIED_DIRS) estimate += await sizeOf(join(dataDir, d));
        for (const f of [SECRETS_FILE, SECRETS_ENC_FILE]) estimate += await sizeOf(join(dataDir, f));
        const free = await (options.freeBytes ?? defaultFreeBytes)(backupDir);
        if (estimate * 1.2 > free) {
            throw new BackupError(
                'no_space',
                `Not enough free space in ${backupDir}: need about ${Math.ceil((estimate * 1.2) / 1048576)} MiB, ` +
                    `${Math.floor(free / 1048576)} MiB free.`,
            );
        }

        await rm(partial, { recursive: true, force: true });
        await mkdir(partial, { mode: 0o700 });
        // Windows 上 mode 不起作用:写任何文件之前先把目录收紧为当前用户,里面的文件都继承这个权限
        const warn = options.onWarning ?? (() => undefined);
        (options.restrict ?? ((dir, onWarning) => restrictToCurrentUser(dir, { isDirectory: true, onWarning })))(
            partial,
            warn,
        );
        const files: ManifestFile[] = [];
        const changed: string[] = [];
        const skipped: string[] = [];

        // 1. 库的一致快照
        const dbCopy = join(partial, 'db.sqlite');
        await options.sqlite.backup(dbCopy);
        await chmod(dbCopy, 0o600);
        files.push({ path: 'db.sqlite', size: (await stat(dbCopy)).size, sha256: await hashFile(dbCopy) });

        // 2. 密钥文件原样复制(加密的优先)
        let secrets: BackupManifest['secrets'] = 'none';
        for (const [file, state] of [
            [SECRETS_ENC_FILE, 'encrypted'],
            [SECRETS_FILE, 'plaintext'],
        ] as const) {
            const from = join(dataDir, file);
            if (!existsSync(from)) continue;
            const sha256 = await copyWithHash(from, join(partial, file));
            files.push({ path: file, size: (await stat(join(partial, file))).size, sha256 });
            secrets = state;
            break;
        }

        // 3. 附件、插件、插件数据、工作目录
        for (const d of COPIED_DIRS) {
            const list: string[] = [];
            await walk(dataDir, join(dataDir, d), list, skipped);
            for (const rel of list) {
                const from = join(dataDir, ...rel.split('/'));
                const before = await stat(from).catch(() => null);
                if (!before) {
                    changed.push(rel);
                    continue;
                }
                const to = join(partial, ...rel.split('/'));
                let sha256: string;
                try {
                    sha256 = await copyWithHash(from, to);
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                        changed.push(rel);
                    } else if (isUnreadable(error)) {
                        skipped.push(rel);
                    } else {
                        throw error;
                    }
                    await rm(to, { force: true }).catch(() => undefined);
                    continue;
                }
                const after = await stat(from).catch(() => null);
                const copied = await stat(to);
                if (!after || after.size !== before.size || after.mtimeMs !== before.mtimeMs) changed.push(rel);
                files.push({ path: rel, size: copied.size, sha256 });
            }
        }

        const manifest: BackupManifest = {
            format: 'fatcat-ai-backup',
            version: 1,
            kind,
            createdAt: now.toISOString(),
            appVersion: options.appVersion,
            schema: options.schema,
            secrets,
            masterKeyFingerprint: options.masterKeyFingerprint,
            files,
            changedWhileCopying: changed,
            skipped,
        };
        await writeFile(join(partial, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
        await rename(partial, target);
        await pruneFullBackups(backupDir, kind, options.keep ?? DEFAULT_KEEP[kind]);
        return { path: target, manifest };
    } catch (error) {
        await rm(partial, { recursive: true, force: true }).catch(() => undefined);
        if (error instanceof BackupError) throw error;
        throw new BackupError('failed', `Backup failed: ${(error as Error).message}`, { cause: error });
    } finally {
        running.delete(backupDir);
    }
}

/** 读清单;不是完整备份时返回 null。 */
export async function readManifest(path: string): Promise<BackupManifest | null> {
    try {
        const parsed = JSON.parse(await readFile(join(path, MANIFEST_FILE), 'utf8')) as Partial<BackupManifest>;
        if (parsed.format !== 'fatcat-ai-backup' || parsed.version !== 1 || !Array.isArray(parsed.files)) return null;
        return parsed as BackupManifest;
    } catch {
        return null;
    }
}

/** 列出备份目录里的完整备份,新的在前;没有清单或清单不对的跳过。 */
export async function listFullBackups(backupDir: string): Promise<FullBackupSummary[]> {
    let names: string[];
    try {
        names = await readdir(backupDir);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
    }
    const out: FullBackupSummary[] = [];
    for (const name of names
        .filter((n) => NAME.test(n))
        .sort()
        .reverse()) {
        const path = join(backupDir, name);
        const manifest = await readManifest(path);
        if (!manifest) continue;
        out.push({
            name,
            path,
            kind: manifest.kind,
            createdAt: manifest.createdAt ?? parseStamp(NAME.exec(name)![1]!),
            sizeBytes: manifest.files.reduce((sum, f) => sum + f.size, 0),
            schema: manifest.schema,
            appVersion: manifest.appVersion,
            secrets: manifest.secrets,
        });
    }
    return out;
}

/**
 * 清单里的路径只能是用 / 分隔的相对路径:没有空段、`.`、`..`,段里没有 \\ 或 :(Windows 上 `..\\x` 和盘符会跳出目录),
 * 也没有控制字符。备份可能来自别人,恢复前必须校验。
 */
export function isSafeManifestPath(path: string): boolean {
    if (typeof path !== 'string' || path === '' || path.startsWith('/')) return false;
    return path
        .split('/')
        .every(
            (part) =>
                part !== '' &&
                part !== '.' &&
                part !== '..' &&
                ![...part].some((ch) => ch === '\\' || ch === ':' || ch.charCodeAt(0) < 0x20),
        );
}

/** 按清单逐个校验大小和 SHA-256;返回发现的问题(空数组表示完好)。不改任何东西。 */
export async function verifyFullBackup(path: string): Promise<string[]> {
    const manifest = await readManifest(path);
    if (!manifest) return [`${MANIFEST_FILE} is missing or not a FatCat-AI backup manifest`];
    const problems: string[] = [];
    for (const file of manifest.files) {
        if (!isSafeManifestPath(file.path)) {
            problems.push(`${file.path}: unsafe path`);
            continue;
        }
        const full = join(path, ...file.path.split('/'));
        const s = await stat(full).catch(() => null);
        if (!s || !s.isFile()) {
            problems.push(`${file.path}: missing`);
            continue;
        }
        if (s.size !== file.size) {
            problems.push(`${file.path}: size ${s.size}, expected ${file.size}`);
            continue;
        }
        if ((await hashFile(full)) !== file.sha256) problems.push(`${file.path}: checksum mismatch`);
    }
    return problems;
}

export const SKIP_PRE_UPGRADE_ENV = 'FATCAT_AI_SKIP_PRE_UPGRADE_BACKUP';

/**
 * 升级前的完整备份(ADR 0056 第 2.3 节)。默认做不成就不升级;设置 FATCAT_AI_SKIP_PRE_UPGRADE_BACKUP=1 时
 * 只记警告、照常升级(迁移自己的单库备份 backups/db-…-pre-NNNN.sqlite 仍然会做)。
 * 返回 'done' / 'skipped';不允许跳过时抛 BackupError,消息里写明三种解决办法。
 */
export async function preUpgradeBackup(
    options: Omit<CreateFullBackupOptions, 'kind'>,
    env: NodeJS.ProcessEnv,
    log: { info: (obj: object, msg: string) => void; warn: (obj: object, msg: string) => void },
): Promise<'done' | 'skipped'> {
    try {
        const { path, manifest } = await createFullBackup({
            onWarning: (message) => log.warn({}, `full backup before upgrade: ${message}`),
            ...options,
            kind: 'pre-upgrade',
        });
        log.info({ path, skipped: manifest.skipped.length }, 'full backup before upgrade');
        return 'done';
    } catch (error) {
        const message = (error as Error).message;
        if (/^(1|true|yes)$/i.test(env[SKIP_PRE_UPGRADE_ENV]?.trim() ?? '')) {
            log.warn(
                { err: message },
                `full backup before upgrade failed; continuing because ${SKIP_PRE_UPGRADE_ENV} is set ` +
                    '(the database alone is still backed up under backups/)',
            );
            return 'skipped';
        }
        throw new BackupError(
            error instanceof BackupError ? error.code : 'failed',
            `${message} The database was not upgraded. Free some space, point FATCAT_AI_BACKUP_DIR at another disk, ` +
                `or set ${SKIP_PRE_UPGRADE_ENV}=1 to upgrade without a full backup (the database alone is still backed up).`,
            { cause: error },
        );
    }
}
