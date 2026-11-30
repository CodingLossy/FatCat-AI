// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { decryptSecrets, encryptSecrets, parseMasterKey } from '@fatcat-ai/providers';
import { createRepositories, openStorage } from '@fatcat-ai/storage';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readNewPassword, runAuthCommand } from './auth-cli.js';
import { runSecretsCommand } from './secrets-cli.js';
import { createTestServer, jsonBody } from './test-helpers.js';

const OLD_KEY = 'ab'.repeat(32);
const NEW_KEY = 'cd'.repeat(32);
const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

let dir: string;
let out: string[];
let err: string[];
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fatcat-auth-cli-'));
    out = [];
    err = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** 建一个已启用 TOTP 的数据目录:一个会话、一份用 OLD_KEY 加密的共享密钥、10 个恢复码。 */
async function seed() {
    const { conn } = await openStorage({ dataDir: dir });
    const repos = createRepositories(conn);
    const owner = repos.owners.create({ username: 'owner', passwordHash: 'x' });
    repos.authSessions.create({
        idHash: 's1',
        ownerId: owner.id,
        csrfHash: 'c',
        expiresAt: new Date(Date.now() + 1e6),
    });
    repos.totp.saveSetup(owner.id, encryptSecrets(SECRET, parseMasterKey(OLD_KEY)));
    repos.totp.enable({
        ownerId: owner.id,
        step: 1,
        codes: Array.from({ length: 10 }, (_, i) => ({ salt: `s${i}`, codeHash: `h${i}` })),
        keepSessionHash: 's1',
    });
    return { conn, repos, ownerId: owner.id };
}

describe('auth reset-totp', () => {
    it('removes the credential and recovery codes, signs everyone out and writes an audit entry', async () => {
        const { conn, repos, ownerId } = await seed();
        const code = runAuthCommand(['reset-totp'], { dataDir: dir, out: (l) => out.push(l), err: (l) => err.push(l) });
        expect(code).toBe(0);
        expect(repos.totp.get(ownerId)).toBeNull();
        expect(repos.totp.recoveryCodesRemaining(ownerId)).toBe(0);
        expect(repos.authSessions.getValid('s1')).toBeNull();
        const audit = conn.sqlite.prepare("SELECT summary FROM audit_log WHERE tool_name = 'auth.reset-totp'").all();
        expect(audit).toEqual([{ summary: 'TOTP 已本机重置' }]);
        conn.close();
        expect(runAuthCommand(['reset-totp'], { dataDir: dir, out: (l) => out.push(l), err: (l) => err.push(l) })).toBe(
            0,
        );
        expect(out.join('\n')).toContain('nothing was changed');
        expect(runAuthCommand(['nope'], { dataDir: dir, out: () => undefined, err: (l) => err.push(l) })).toBe(2);
    });
});

describe('auth reset-totp with several accounts (ADR 0053)', () => {
    it('needs a username and resets only that account', async () => {
        const { conn, repos, ownerId } = await seed();
        const kid = repos.owners.create({ username: 'kid', passwordHash: 'x' });
        repos.authSessions.create({
            idHash: 'k1',
            ownerId: kid.id,
            csrfHash: 'c',
            expiresAt: new Date(Date.now() + 1e6),
        });
        repos.totp.saveSetup(kid.id, encryptSecrets(SECRET, parseMasterKey(OLD_KEY)));
        repos.totp.enable({ ownerId: kid.id, step: 1, codes: [{ salt: 's', codeHash: 'h' }], keepSessionHash: 'k1' });
        const io = { dataDir: dir, out: (l: string) => out.push(l), err: (l: string) => err.push(l) };

        expect(runAuthCommand(['reset-totp'], io)).toBe(2);
        expect(err.join('\n')).toContain('auth reset-totp <username>');
        expect(runAuthCommand(['reset-totp', 'nobody'], io)).toBe(1);
        expect(repos.totp.get(kid.id)).not.toBeNull();

        expect(runAuthCommand(['reset-totp', 'kid'], io)).toBe(0);
        expect(repos.totp.get(kid.id)).toBeNull();
        expect(repos.authSessions.getValid('k1')).toBeNull();
        // 别的账户不受影响
        expect(repos.totp.get(ownerId)).not.toBeNull();
        expect(repos.authSessions.getValid('s1')).not.toBeNull();
        conn.close();
    });
});

describe('secrets rekey with a TOTP secret in the database', () => {
    const run = (argv: string[], extra: Record<string, unknown> = {}) =>
        runSecretsCommand(argv, { dataDir: dir, env: {}, out: (l) => out.push(l), err: (l) => err.push(l), ...extra });

    it('re-encrypts the stored secret together with the key file and master.key', async () => {
        const { conn, repos, ownerId } = await seed();
        writeFileSync(join(dir, 'master.key'), `${OLD_KEY}\n`);
        writeFileSync(join(dir, 'secrets.yaml'), "MODEL_KEY: 'sk-test-0000000000'\n");
        expect(run(['migrate'])).toBe(0);
        writeFileSync(join(dir, 'new.key'), `${NEW_KEY}\n`);
        expect(run(['rekey', '--new-key-file', join(dir, 'new.key')])).toBe(0);
        const stored = repos.totp.get(ownerId)!.secretEnc;
        expect(decryptSecrets(stored, parseMasterKey(NEW_KEY))).toBe(SECRET);
        expect(() => decryptSecrets(stored, parseMasterKey(OLD_KEY))).toThrow();
        expect(out.join('\n')).toContain('1 TOTP secret');
        expect(out.join('\n') + err.join('\n')).not.toContain(SECRET);
        conn.close();
    });

    it('rolls the database back when master.key cannot be replaced', async () => {
        const { conn, repos, ownerId } = await seed();
        writeFileSync(join(dir, 'master.key'), `${OLD_KEY}\n`);
        writeFileSync(join(dir, 'secrets.yaml'), "MODEL_KEY: 'sk-test-0000000000'\n");
        expect(run(['migrate'])).toBe(0);
        const before = repos.totp.get(ownerId)!.secretEnc;
        writeFileSync(join(dir, 'new.key'), `${NEW_KEY}\n`);
        const code = run(['rekey', '--new-key-file', join(dir, 'new.key')], {
            replaceMasterKey: () => {
                throw Object.assign(new Error('busy'), { code: 'EBUSY' });
            },
        });
        expect(code).toBe(1);
        expect(repos.totp.get(ownerId)!.secretEnc).toBe(before);
        conn.close();
    });
});

describe('auth reset-password', () => {
    const io = (password: string | null) => ({
        dataDir: dir,
        out: (l: string) => out.push(l),
        err: (l: string) => err.push(l),
        readPassword: () => Promise.resolve(password),
    });

    it('sets the new password, signs that account out everywhere, keeps TOTP and writes an audit entry', async () => {
        const { conn, repos, ownerId } = await seed();
        const other = repos.owners.create({ username: 'kid', passwordHash: 'kid-hash' });
        repos.authSessions.create({
            idHash: 's2',
            ownerId: other.id,
            csrfHash: 'c',
            expiresAt: new Date(Date.now() + 1e6),
        });
        const before = conn.sqlite.prepare('SELECT password_hash AS h FROM owners WHERE id = ?').get(ownerId) as {
            h: string;
        };

        expect(await runAuthCommand(['reset-password', 'owner'], io('a brand new password 1'))).toBe(0);
        const after = conn.sqlite.prepare('SELECT password_hash AS h FROM owners WHERE id = ?').get(ownerId) as {
            h: string;
        };
        expect(after.h).not.toBe(before.h);
        expect(after.h.startsWith('scrypt$')).toBe(true);
        expect(repos.authSessions.getValid('s1')).toBeNull();
        expect(repos.totp.get(ownerId)?.enabled).toBe(true);
        // 别的账户不受影响
        expect(repos.authSessions.getValid('s2')).not.toBeNull();
        const audit = conn.sqlite
            .prepare("SELECT owner_id AS ownerId FROM audit_log WHERE tool_name = 'auth.reset-password'")
            .all();
        expect(audit).toEqual([{ ownerId }]);
        expect(out.join('\n')).not.toContain('a brand new password 1');
        conn.close();
    });

    it('changes nothing for an unknown user, a short password, a mismatch or a missing username', async () => {
        const { conn } = await seed();
        const hash = () => (conn.sqlite.prepare('SELECT password_hash AS h FROM owners').get() as { h: string }).h;
        const start = hash();
        expect(await runAuthCommand(['reset-password', 'nobody'], io('a brand new password 1'))).toBe(1);
        expect(await runAuthCommand(['reset-password', 'owner'], io('short'))).toBe(1);
        expect(await runAuthCommand(['reset-password', 'owner'], io(null))).toBe(1);
        expect(await runAuthCommand(['reset-password'], io('a brand new password 1'))).toBe(2);
        expect(hash()).toBe(start);
        expect(err.join('\n')).toContain('no account named "nobody"');
        conn.close();
    });

    it('a PowerShell pipe (UTF-8 BOM + CRLF) is saved without the BOM and can sign in', async () => {
        const s = await createTestServer();
        try {
            s.repos.owners.create({ username: 'member1', passwordHash: 'not-a-real-hash' });
            const password = 'correct horse battery staple';
            // PowerShell 5.1: EF BB BF, then the text, then CR LF.
            const stdin = Readable.from([
                Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(`${password}\r\n`, 'utf8')]),
            ]);
            let read: string | null = 'unset';
            const code = await runAuthCommand(['reset-password', 'member1'], {
                dataDir: s.dir,
                out: (l) => out.push(l),
                err: (l) => err.push(l),
                readPassword: async () => {
                    read = await readNewPassword(stdin);
                    return read;
                },
            });
            expect(code).toBe(0);
            expect(read).toBe(password);
            const ok = await s.app.request('/api/v1/auth/login', jsonBody({ username: 'member1', password }));
            expect(ok.status).toBe(200);
            const withBom = await s.app.request(
                '/api/v1/auth/login',
                jsonBody({ username: 'member1', password: `\uFEFF${password}` }),
            );
            expect(withBom.status).toBe(401);
            expect(out.join('\n')).not.toContain(password);
        } finally {
            await s.cleanup();
        }
    });
});

describe('usernames ignore case (ADR 0053 section 15)', () => {
    const io = (password: string | null = null) => ({
        dataDir: dir,
        out: (l: string) => out.push(l),
        err: (l: string) => err.push(l),
        readPassword: () => Promise.resolve(password),
    });

    it('auth rename-user renames, keeps the password and sessions, writes an audit entry and refuses clashes', async () => {
        const { conn, repos, ownerId } = await seed();
        repos.owners.create({ username: 'kid', passwordHash: 'kid-hash' });
        expect(runAuthCommand(['rename-user', 'OWNER', 'Mum'], io())).toBe(0);
        expect(repos.owners.get(ownerId)?.username).toBe('Mum');
        expect(repos.owners.get(ownerId)?.passwordHash).toBe('x');
        expect(repos.authSessions.getValid('s1')).not.toBeNull();
        expect(out.join('\n')).toContain('"owner" is now "Mum"');
        const audit = conn.sqlite
            .prepare("SELECT owner_id AS o FROM audit_log WHERE tool_name = 'auth.rename-user'")
            .all();
        expect(audit).toEqual([{ o: ownerId }]);

        expect(runAuthCommand(['rename-user', 'mum', 'KID'], io())).toBe(1);
        expect(err.join('\n')).toContain('already named "KID"');
        expect(runAuthCommand(['rename-user', 'nobody', 'abc'], io())).toBe(1);
        expect(runAuthCommand(['rename-user', 'mum', 'a b'], io())).toBe(1);
        expect(runAuthCommand(['rename-user', 'mum'], io())).toBe(2);
        expect(repos.owners.get(ownerId)?.username).toBe('Mum');
        conn.close();
    });

    it('reset-totp and reset-password find the account whatever the case', async () => {
        const { conn, repos, ownerId } = await seed();
        repos.owners.create({ username: 'kid', passwordHash: 'kid-hash' });
        expect(runAuthCommand(['reset-totp', 'Owner'], io())).toBe(0);
        expect(repos.totp.get(ownerId)).toBeNull();
        expect(await runAuthCommand(['reset-password', 'OWNER'], io('a brand new password 1'))).toBe(0);
        expect(repos.owners.get(ownerId)?.passwordHash).not.toBe('x');
        conn.close();
    });

    it('signing in ignores case; the name keeps how it was written', async () => {
        const s = await createTestServer();
        try {
            s.repos.owners.create({ username: 'owner', passwordHash: 'not-a-real-hash' });
            const password = 'correct horse battery staple';
            expect(await runAuthCommand(['reset-password', 'owner'], { ...io(password), dataDir: s.dir })).toBe(0);
            const res = await s.app.request('/api/v1/auth/login', jsonBody({ username: 'OwNeR', password }));
            expect(res.status).toBe(200);
            expect(((await res.json()) as { owner: { username: string } }).owner.username).toBe('owner');
            expect(() => s.repos.owners.create({ username: 'OWNER', passwordHash: 'h' })).toThrow(/UNIQUE/);
        } finally {
            await s.cleanup();
        }
    });
});
