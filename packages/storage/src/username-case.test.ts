// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 用户名不区分大小写(ADR 0053 第 15 节):迁移 0026 的预检与唯一索引、登录查找、邀请码、离线改名。
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAccountRepository } from './accounts.js';
import { openDatabase, type Connection } from './db.js';
import { migrate, MigrationError } from './migrate.js';
import { migrations } from './migrations/index.js';
import { createRepositories } from './repos.js';

let dir: string;
let conn: Connection;
const now = () => new Date('2026-11-30T00:00:00.000Z');
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fatcat-m26-'));
    conn = openDatabase(join(dir, 'db.sqlite'));
});
afterEach(() => {
    conn.close();
    rmSync(dir, { recursive: true, force: true });
});

const upTo = (id: number) =>
    migrate(
        conn.sqlite,
        migrations.filter((m) => m.id <= id),
        { backupDir: join(dir, 'b') },
    );
const addOwner = (id: string, username: string, at: string) =>
    conn.sqlite
        .prepare(
            `INSERT INTO owners (id, username, password_hash, created_at, updated_at, role) VALUES (?, ?, 'h', ?, ?, 'member')`,
        )
        .run(id, username, at, at);
const usernames = () =>
    (conn.sqlite.prepare('SELECT username FROM owners ORDER BY created_at').all() as { username: string }[]).map(
        (r) => r.username,
    );

describe('migration 0026', () => {
    it('有只差大小写的账户时拒绝,列出每组用户名,什么都不改;改名后再迁移就过', async () => {
        await upTo(25);
        addOwner('o1', 'owner', '2026-01-01');
        addOwner('o2', 'OWNER', '2026-01-02');
        addOwner('o3', 'Kid', '2026-01-03');
        addOwner('o4', 'kid', '2026-01-04');
        addOwner('o5', 'kid2', '2026-01-05');
        const error = await upTo(26).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(MigrationError);
        const message = (error as Error).message;
        expect(message).toContain('"owner", "OWNER"');
        expect(message).toContain('"Kid", "kid"');
        expect(message).not.toContain('kid2');
        expect(message).toContain('auth rename-user');
        // 有备份,迁移没记上,索引没建
        expect((error as MigrationError).backupPath && existsSync((error as MigrationError).backupPath!)).toBe(true);
        expect(conn.sqlite.prepare('SELECT max(id) AS id FROM schema_migrations').get()).toEqual({ id: 25 });
        expect(conn.sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'owners_username_nocase'").get()).toBe(
            undefined,
        );

        // 还没升级的库上也能改名;旧名字要写完全一致
        const accounts = createAccountRepository(conn, now);
        expect(accounts.renameByUsername('Owner', 'owner2')).toEqual({ status: 'not_found' }); // 两个都不完全一致,不猜
        expect(accounts.renameByUsername('OWNER', 'Owner')).toEqual({ status: 'taken' }); // 和 owner 只差大小写
        expect(accounts.renameByUsername('OWNER', 'owner2')).toMatchObject({
            status: 'ok',
            from: 'OWNER',
            to: 'owner2',
        });
        expect(accounts.renameByUsername('Kid', 'kid3')).toMatchObject({ status: 'ok' });
        const audit = conn.sqlite
            .prepare("SELECT owner_id AS o FROM audit_log WHERE tool_name = 'auth.rename-user'")
            .all();
        expect(audit).toEqual([{ o: 'o2' }, { o: 'o3' }]);

        expect((await upTo(26)).applied).toEqual([26]);
        expect(usernames()).toEqual(['owner', 'owner2', 'kid3', 'kid', 'kid2']);
    });

    it('迁移之后:只差大小写的名字进不了库,登录查找和改名不区分大小写,显示保留原来的写法', async () => {
        await upTo(26);
        const repos = createRepositories(conn, { now });
        const admin = repos.owners.create({ username: 'Owner', passwordHash: 'h' });
        expect(() => repos.owners.create({ username: 'OWNER', passwordHash: 'h' })).toThrow(/UNIQUE/);
        expect(repos.owners.getByUsername('owner')?.id).toBe(admin.id);
        expect(repos.owners.getByUsername('OWNER')?.username).toBe('Owner');
        expect(repos.owners.getByUsername('owner ')).toBeNull();

        const accounts = createAccountRepository(conn, now);
        expect(accounts.findByUsername('oWnEr')).toEqual({ id: admin.id, username: 'Owner' });
        // 只改自己名字的大小写可以
        expect(accounts.renameByUsername('owner', 'OWNER')).toMatchObject({ status: 'ok', from: 'Owner', to: 'OWNER' });
        expect(accounts.renameByUsername('nobody', 'x12')).toEqual({ status: 'not_found' });
    });

    it('邀请码建账户:和已有账户只差大小写算被占用,码不被消耗', async () => {
        await upTo(26);
        const repos = createRepositories(conn, { now });
        const admin = repos.owners.create({ username: 'owner', passwordHash: 'h' });
        const accounts = createAccountRepository(conn, now);
        expect(
            accounts.createCode({
                adminId: admin.id,
                kind: 'invite',
                targetOwnerId: null,
                codeHash: 'c1',
                expiresAt: new Date('2026-12-01T00:00:00.000Z'),
            }),
        ).toBe(true);
        const join = (username: string) =>
            accounts.acceptInvite('c1', { username, passwordHash: 'p', displayName: null });
        expect(join('OWNER')).toEqual({ status: 'username_taken' });
        expect(accounts.isCodeUsable('c1', 'invite')).toBe(true);
        expect(join('Kid')).toMatchObject({ status: 'ok', owner: { username: 'Kid' } });
    });
});
