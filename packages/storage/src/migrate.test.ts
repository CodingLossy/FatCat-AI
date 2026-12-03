// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Connection } from './db.js';
import { backupDatabase, checksum, currentSchema, migrate, MigrationError, type Migration } from './migrate.js';
import { migrations } from './migrations/index.js';

let dir: string;
let conns: Connection[];

function open(name = 'db.sqlite'): Connection {
    const conn = openDatabase(join(dir, name));
    conns.push(conn);
    return conn;
}

const tableExists = (conn: Connection, name: string) =>
    conn.sqlite.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !== undefined;

beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fatcat-migrate-'));
    conns = [];
});

afterEach(() => {
    for (const c of conns) c.close();
    rmSync(dir, { recursive: true, force: true });
});

describe('连接参数', () => {
    it('每个新连接都开启外键,文件库使用 WAL', async () => {
        const a = open();
        await migrate(a.sqlite, migrations);
        const b = open();
        for (const c of [a, b]) {
            expect(c.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
            expect(c.sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
            expect(c.sqlite.pragma('busy_timeout', { simple: true })).toBe(5000);
            // 页缓存 4 MiB(ADR 0005 第 2 节、ADR 0018 第 7 节)
            expect(c.sqlite.pragma('cache_size', { simple: true })).toBe(-4000);
        }
    });

    it(':memory: 库同样开启外键', () => {
        const c = openDatabase(':memory:');
        conns.push(c);
        expect(c.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
        expect(c.sqlite.pragma('cache_size', { simple: true })).toBe(-4000);
    });
});

describe('migrate', () => {
    it('空库迁移到最新,再次执行无待执行迁移', async () => {
        const c = open();
        const first = await migrate(c.sqlite, migrations, { backupDir: join(dir, 'backups') });
        expect(first.applied).toEqual(migrations.map((m) => m.id));
        expect(first.backupPath).toBeNull(); // 空库无需备份
        const second = await migrate(c.sqlite, migrations, { backupDir: join(dir, 'backups') });
        expect(second.applied).toEqual([]);
        const row = c.sqlite.prepare('SELECT checksum FROM schema_migrations WHERE id = 1').get() as {
            checksum: string;
        };
        expect(row.checksum).toBe(checksum(migrations[0]!.sql));
        expect(c.sqlite.pragma('foreign_key_check')).toEqual([]);
    });

    it('0022 accounts:1.0 的主人升级为管理员、数据不变,单主人触发器换成最后一个管理员保护', async () => {
        const c = open();
        await migrate(c.sqlite, migrations.slice(0, 21), { backupDir: join(dir, 'backups') });
        const at = '2026-10-01T00:00:00.000Z';
        c.sqlite
            .prepare(
                "INSERT INTO owners (id, username, password_hash, created_at, updated_at) VALUES ('o1', 'me', 'h', ?, ?)",
            )
            .run(at, at);
        const result = await migrate(
            c.sqlite,
            migrations.filter((m) => m.id <= 22),
            { backupDir: join(dir, 'backups') },
        );
        expect(result.applied).toEqual([22]);
        expect(result.backupPath).not.toBeNull();
        expect(c.sqlite.prepare('SELECT * FROM owners').all()).toEqual([
            {
                id: 'o1',
                username: 'me',
                password_hash: 'h',
                created_at: at,
                updated_at: at,
                role: 'admin',
                display_name: null,
                disabled_at: null,
            },
        ]);
        const triggers = (
            c.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'owners'").all() as {
                name: string;
            }[]
        ).map((r) => r.name);
        expect(triggers.sort()).toEqual([
            'trg_owners_first_admin',
            'trg_owners_last_admin_delete',
            'trg_owners_last_admin_update',
        ]);
        c.sqlite
            .prepare(
                "INSERT INTO owners (id, username, password_hash, created_at, updated_at) VALUES ('o2', 'kid', 'h', ?, ?)",
            )
            .run(at, at);
        expect(c.sqlite.prepare("SELECT role FROM owners WHERE id = 'o2'").get()).toEqual({ role: 'member' });
    });

    it('已执行的迁移被修改时拒绝启动', async () => {
        const c = open();
        await migrate(c.sqlite, [{ id: 1, name: 'a', sql: 'CREATE TABLE a (x)' }]);
        await expect(migrate(c.sqlite, [{ id: 1, name: 'a', sql: 'CREATE TABLE a (y)' }])).rejects.toThrow(
            /modified after it was applied/,
        );
    });

    it('库中有本版本不认识的迁移时拒绝启动', async () => {
        const c = open();
        await migrate(c.sqlite, [
            { id: 1, name: 'a', sql: 'CREATE TABLE a (x)' },
            { id: 2, name: 'b', sql: 'CREATE TABLE b (x)' },
        ]);
        await expect(migrate(c.sqlite, [{ id: 1, name: 'a', sql: 'CREATE TABLE a (x)' }])).rejects.toThrow(
            /unknown to this version/,
        );
    });

    it('迁移 id 必须从 1 连续', async () => {
        const c = open();
        await expect(migrate(c.sqlite, [{ id: 2, name: 'b', sql: 'SELECT 1' }])).rejects.toThrow(/contiguous/);
    });

    it('失败时整批回滚,并保留迁移前的备份', async () => {
        const c = open();
        const m1: Migration = { id: 1, name: 'one', sql: "CREATE TABLE one (x); INSERT INTO one VALUES ('keep');" };
        await migrate(c.sqlite, [m1], { backupDir: join(dir, 'backups') });

        const bad: Migration[] = [
            m1,
            { id: 2, name: 'two', sql: 'CREATE TABLE two (x)' },
            { id: 3, name: 'three', sql: 'CREATE TABLE broken (' },
        ];
        const error = await migrate(c.sqlite, bad, { backupDir: join(dir, 'backups') }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(MigrationError);
        const backupPath = (error as MigrationError).backupPath;
        expect(backupPath).not.toBeNull();
        expect(existsSync(backupPath!)).toBe(true);
        expect((error as Error).message).toContain('migration 2 (two) failed');

        // 2 和 3 在同一事务中,全部回滚
        expect(tableExists(c, 'two')).toBe(false);
        expect(c.sqlite.prepare('SELECT max(id) AS m FROM schema_migrations').get()).toEqual({ m: 1 });

        // 备份可以打开,且包含迁移前的数据
        const restored = openDatabase(backupPath!);
        conns.push(restored);
        expect(restored.sqlite.prepare('SELECT x FROM one').get()).toEqual({ x: 'keep' });
    });

    it('beforeMigrate:有数据且有待执行迁移时在迁移前调用;抛错时不迁移;currentSchema 是最后的迁移号', async () => {
        const c = open();
        expect(currentSchema(c.sqlite)).toBe(0);
        const m1: Migration = { id: 1, name: 'one', sql: "CREATE TABLE one (x); INSERT INTO one VALUES ('keep');" };
        const calls: number[] = [];
        // 空库(没有用户表)不调用
        await migrate(c.sqlite, [m1], { beforeMigrate: async (n) => void calls.push(n) });
        expect(calls).toEqual([]);
        expect(currentSchema(c.sqlite)).toBe(1);

        const m2: Migration = { id: 2, name: 'two', sql: 'CREATE TABLE two (x)' };
        const error = await migrate(c.sqlite, [m1, m2], {
            beforeMigrate: async (n) => {
                calls.push(n);
                throw new Error('no space');
            },
        }).catch((e: unknown) => e);
        expect((error as Error).message).toBe('no space');
        expect(calls).toEqual([2]);
        expect(tableExists(c, 'two')).toBe(false);
        expect(currentSchema(c.sqlite)).toBe(1);

        await migrate(c.sqlite, [m1, m2], { beforeMigrate: async (n) => void calls.push(n) });
        expect(calls).toEqual([2, 2]);
        expect(currentSchema(c.sqlite)).toBe(2);
        // 没有待执行的迁移时不调用
        await migrate(c.sqlite, [m1, m2], { beforeMigrate: async (n) => void calls.push(n) });
        expect(calls).toEqual([2, 2]);
    });

    it('只保留最近 N 份备份', async () => {
        const c = open();
        let ms = Date.parse('2026-11-03T00:00:00Z');
        const now = () => new Date((ms += 1000));
        const list: Migration[] = [];
        for (let i = 1; i <= 4; i++) {
            list.push({ id: i, name: `m${i}`, sql: `CREATE TABLE t${i} (x)` });
            await migrate(c.sqlite, [...list], { backupDir: join(dir, 'backups'), keepBackups: 2, now });
        }
        // 第 1 次是空库不备份,之后 3 次各备份一份,只保留 2 份
        expect(readdirSync(join(dir, 'backups'))).toHaveLength(2);
    });

    it('删除账户的备份单独计数,连删 6 个账户也不会挤掉迁移前的备份', async () => {
        const c = open();
        let ms = Date.parse('2026-11-03T00:00:00Z');
        const now = () => new Date((ms += 1000));
        const backups = join(dir, 'backups');
        await migrate(c.sqlite, [{ id: 1, name: 'm1', sql: 'CREATE TABLE t1 (x)' }], { backupDir: backups, now });
        await migrate(
            c.sqlite,
            [
                { id: 1, name: 'm1', sql: 'CREATE TABLE t1 (x)' },
                { id: 2, name: 'm2', sql: 'CREATE TABLE t2 (x)' },
            ],
            { backupDir: backups, now },
        );
        for (let i = 0; i < 6; i++) await backupDatabase(c.sqlite, backups, 'delete-account', now());
        const files = readdirSync(backups);
        expect(files.filter((f) => f.endsWith('-pre-0002.sqlite'))).toHaveLength(1);
        expect(files.filter((f) => f.endsWith('-pre-delete-account.sqlite'))).toHaveLength(5);
    });

    describe('rebuild 迁移', () => {
        const base: Migration = {
            id: 1,
            name: 'base',
            sql: `CREATE TABLE parent (id TEXT PRIMARY KEY);
                  CREATE TABLE child (id TEXT PRIMARY KEY, parent_id TEXT);
                  INSERT INTO parent VALUES ('p1');
                  INSERT INTO child VALUES ('c1', 'p1');`,
        };
        const rebuildSql = (extra = '') => `
            CREATE TABLE child_new (id TEXT PRIMARY KEY, parent_id TEXT REFERENCES parent(id) ON DELETE CASCADE);
            INSERT INTO child_new SELECT id, parent_id FROM child;
            ${extra}
            DROP TABLE child;
            ALTER TABLE child_new RENAME TO child;`;

        it('关闭外键执行,完成后恢复并生效', async () => {
            const c = open();
            await migrate(c.sqlite, [base]);
            await migrate(c.sqlite, [base, { id: 2, name: 'fk', sql: rebuildSql(), rebuild: true }]);
            expect(c.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
            c.sqlite.prepare("DELETE FROM parent WHERE id = 'p1'").run();
            expect(c.sqlite.prepare('SELECT count(*) AS n FROM child').get()).toEqual({ n: 0 });
        });

        it('foreign_key_check 有违规时回滚', async () => {
            const c = open();
            await migrate(c.sqlite, [base]);
            const orphan = "INSERT INTO child_new VALUES ('c2', 'missing');";
            await expect(
                migrate(c.sqlite, [base, { id: 2, name: 'fk', sql: rebuildSql(orphan), rebuild: true }]),
            ).rejects.toThrow(/foreign_key_check/);
            expect(c.sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
            expect(tableExists(c, 'child_new')).toBe(false);
            expect(c.sqlite.prepare('SELECT max(id) AS m FROM schema_migrations').get()).toEqual({ m: 1 });
        });
    });
});
