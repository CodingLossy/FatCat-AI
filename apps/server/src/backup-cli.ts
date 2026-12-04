// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 离线命令(ADR 0056 第 2、3 节):backup create / list / verify 服务器运行时也能用(库用 SQLite 备份接口);
// backup restore 要求服务器已停止。输出里只有路径、大小和数量,没有任何密钥。
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { keyFingerprint } from '@fatcat-ai/providers';
import { currentSchema, migrations, openDatabase } from '@fatcat-ai/storage';
import { dataDirMasterKey } from './data-dir.js';
import { BackupError, createFullBackup, fullBackupDir, listFullBackups, verifyFullBackup } from './full-backup.js';
import { RestoreError, restoreFullBackup } from './full-restore.js';
import { SERVER_VERSION } from './version.js';

export const BACKUP_USAGE = `Usage:
  backup create
      Make a full backup (database snapshot, attachments, plugins, home/, the secrets file and a manifest)
      in the backup directory. The master key is never included; keep it somewhere else.
      Works whether or not the server is running.
  backup list
      List full backups, newest first: name, kind, size, schema number and whether the secrets file is encrypted.
  backup verify <directory>
      Check every file of a backup against its manifest (size and SHA-256). Changes nothing.
  backup restore <directory>
      Restore a full backup. The server must be stopped. Checks the backup and the master key first; then moves
      everything in the data directory (except backups/) into .before-restore-<time>/ (nothing is deleted) and
      copies the backup in. The master key stays as it is.
The backup directory is <data directory>/backups/full, or FATCAT_AI_BACKUP_DIR when it is set.`;

export interface BackupCommandIo {
    dataDir: string;
    env: NodeJS.ProcessEnv;
    out: (line: string) => void;
    err: (line: string) => void;
    now?: () => Date;
    /** 这个程序认识的最新迁移号(restore 用;默认取 @fatcat-ai/storage 的迁移列表)。 */
    latestSchema?: number;
    /** 测试用:服务器是否在运行。 */
    serverRunning?: (dataDir: string) => boolean;
}

const mib = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MiB`;

/** 返回进程退出码。 */
export async function runBackupCommand(argv: readonly string[], io: BackupCommandIo): Promise<number> {
    const [command, ...rest] = argv;
    const backupDir = fullBackupDir(io.dataDir, io.env);
    if (command === 'list' && rest.length === 0) {
        const backups = await listFullBackups(backupDir);
        if (backups.length === 0) {
            io.out(`No full backups in ${backupDir}.`);
            return 0;
        }
        for (const b of backups) {
            io.out(`${b.name}  ${b.kind}  ${mib(b.sizeBytes)}  schema ${b.schema}  secrets ${b.secrets}`);
        }
        return 0;
    }
    if (command === 'verify' && rest.length === 1 && rest[0]) {
        const problems = await verifyFullBackup(rest[0]);
        if (problems.length === 0) {
            io.out(`OK: every file in ${rest[0]} matches its manifest.`);
            return 0;
        }
        for (const p of problems) io.err(p);
        io.err(`${problems.length} problem(s) found; do not restore from this backup.`);
        return 1;
    }
    if (command === 'restore' && rest.length === 1 && rest[0]) {
        const from = resolve(rest[0]);
        try {
            const { manifest, movedTo } = await restoreFullBackup({
                dataDir: io.dataDir,
                from,
                env: io.env,
                now: (io.now ?? (() => new Date()))(),
                latestSchema: io.latestSchema ?? Math.max(...migrations.map((m) => m.id)),
                ...(io.serverRunning ? { serverRunning: io.serverRunning } : {}),
            });
            io.out(
                `Restored ${manifest.files.length} files from ${from} (schema ${manifest.schema}, app ${manifest.appVersion}).`,
            );
            io.out(`Your previous data is in ${movedTo}.`);
            io.out('Next: start the server (it runs any newer migrations as usual). When everything looks right,');
            io.out(`you can delete ${movedTo}.`);
            return 0;
        } catch (error) {
            io.err(error instanceof RestoreError ? error.message : `Restore failed: ${(error as Error).message}`);
            return 1;
        }
    }
    if (command === 'create' && rest.length === 0) {
        const dbPath = join(io.dataDir, 'db.sqlite');
        if (!existsSync(dbPath)) {
            io.err('There is no database in the data directory, so there is nothing to back up.');
            return 1;
        }
        let fingerprint: string | null = null;
        try {
            const key = dataDirMasterKey(io.dataDir, io.env).current().key;
            fingerprint = key ? keyFingerprint(key) : null;
        } catch {
            // 主密钥来源格式不对:备份照做,清单里不写指纹
        }
        const conn = openDatabase(dbPath);
        try {
            const { path, manifest } = await createFullBackup({
                sqlite: conn.sqlite,
                dataDir: io.dataDir,
                backupDir,
                kind: 'manual',
                now: (io.now ?? (() => new Date()))(),
                appVersion: SERVER_VERSION,
                schema: currentSchema(conn.sqlite),
                masterKeyFingerprint: fingerprint,
                onWarning: (message) => io.err(`Warning: ${message}`),
            });
            const size = manifest.files.reduce((sum, f) => sum + f.size, 0);
            io.out(`Backup: ${path}`);
            io.out(
                `${manifest.files.length} files, ${mib(size)}, schema ${manifest.schema}, secrets ${manifest.secrets}.`,
            );
            if (manifest.changedWhileCopying.length > 0) {
                io.out(
                    `${manifest.changedWhileCopying.length} file(s) changed while copying (listed in the manifest); ` +
                        'stop the server and run this again if you need them exactly.',
                );
            }
            if (manifest.secrets === 'plaintext') {
                io.out('The secrets file is not encrypted, so this backup contains plaintext keys; encrypt it first.');
            }
            io.out('The master key is not in the backup. Keep it somewhere else; restoring needs it.');
            return 0;
        } catch (error) {
            io.err(error instanceof BackupError ? error.message : `Backup failed: ${(error as Error).message}`);
            return 1;
        } finally {
            conn.close();
        }
    }
    io.err(
        `${command && !['create', 'list', 'verify', 'restore'].includes(command) ? `unknown command "${command}"` : 'unexpected arguments'}\n${BACKUP_USAGE}`,
    );
    return 2;
}
