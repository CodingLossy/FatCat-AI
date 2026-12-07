// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Redactor } from './redact.js';
import { SecretStore, SecretsWriteError, writeSecretsKey } from './secrets.js';

// 回归测试:备份曾用 copyFile,会把源文件的权限(例如 644)复制到备份上。
// 修复后备份以 600 新建,内容逐字节等于修改前的文件。
// 以下只改测试文件,不改业务源码。
const posix = process.platform !== 'win32';

describe('secrets backup regression', () => {
    let dir: string;
    const file = () => join(dir, 'secrets.yaml');
    const backupDir = () => join(dir, 'backups');
    const backups = () => readdirSync(backupDir()).sort();
    const at = (s: number) => new Date(Date.UTC(2026, 10, 11, 8, 0, s));
    const mode = (p: string) => statSync(p).mode & 0o777;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'fatcat-secrets-regress-'));
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    // ---- 正常路径 ----
    it.skipIf(!posix)('backup of a 644 original is 600 and holds the exact original bytes', () => {
        const original = 'DEEPSEEK_API_KEY: sk-1\n# note\n';
        writeFileSync(file(), original);
        chmodSync(file(), 0o644);
        writeSecretsKey(dir, 'ILINK_TOKEN_A', 'tok', at(0));
        const backup = join(backupDir(), backups()[0]!);
        expect(mode(backup)).toBe(0o600);
        expect(readFileSync(backup, 'utf8')).toBe(original);
        expect(mode(file())).toBe(0o600);
    });

    it.skipIf(!posix)('works when the backups directory already exists with mode 755', () => {
        mkdirSync(backupDir(), { mode: 0o755 });
        writeFileSync(file(), 'A: 1\n');
        chmodSync(file(), 0o644);
        expect(writeSecretsKey(dir, 'B', '2', at(0))).toBe(true);
        expect(mode(join(backupDir(), backups()[0]!))).toBe(0o600);
    });

    it('SecretStore.write produces a readable backup and the new value resolves', () => {
        writeFileSync(file(), 'A: 1\n');
        const store = new SecretStore({ dataDir: dir, env: {}, redactor: new Redactor() });
        store.write('ILINK_TOKEN_X', 'tok-x', at(0));
        expect(backups()).toHaveLength(1);
        expect(readFileSync(join(backupDir(), backups()[0]!), 'utf8')).toBe('A: 1\n');
        expect(store.resolve('file:ILINK_TOKEN_X')).toBe('tok-x');
    });

    // ---- 边界 ----
    it('keeps exactly five backups and prunes the sixth-oldest', () => {
        writeFileSync(file(), 'A: 0\n');
        for (let i = 1; i <= 5; i++) writeSecretsKey(dir, 'A', String(i), at(i));
        expect(backups()).toHaveLength(5);
        writeSecretsKey(dir, 'A', '6', at(6));
        expect(backups()).toHaveLength(5);
        expect(backups()[0]).toBe('secrets-20261111T080002Z.yaml');
    });

    it('a second write in the same second gets a suffixed backup name', () => {
        writeFileSync(file(), 'A: 0\n');
        writeSecretsKey(dir, 'A', '1', at(0));
        writeSecretsKey(dir, 'A', '2', at(0));
        expect(backups()).toHaveLength(2);
        expect(backups().some((f) => /-2\.yaml$/.test(f))).toBe(true);
    });

    it('accepts a 64-character name and rejects 65', () => {
        const ok = 'A'.repeat(64);
        const tooLong = 'A'.repeat(65);
        expect(writeSecretsKey(dir, ok, 'v', at(0))).toBe(true);
        expect(() => writeSecretsKey(dir, tooLong, 'v', at(1))).toThrow(SecretsWriteError);
    });

    // ---- 空 / 非法输入 ----
    it('rejects an empty value without touching the file or creating a backup', () => {
        writeFileSync(file(), 'A: 1\n');
        expect(() => writeSecretsKey(dir, 'B', '', at(0))).toThrow(SecretsWriteError);
        expect(readFileSync(file(), 'utf8')).toBe('A: 1\n');
        expect(() => backups()).toThrow();
    });

    it('rejects an invalid name without a backup', () => {
        writeFileSync(file(), 'A: 1\n');
        expect(() => writeSecretsKey(dir, '1BAD', 'v', at(0))).toThrow(SecretsWriteError);
        expect(() => writeSecretsKey(dir, '', 'v', at(0))).toThrow(SecretsWriteError);
        expect(() => backups()).toThrow();
    });

    it('removing a missing key returns false and creates no backup', () => {
        writeFileSync(file(), 'A: 1\n');
        expect(writeSecretsKey(dir, 'MISSING', null, at(0))).toBe(false);
        expect(() => backups()).toThrow();
    });

    it('an unparsable file is not backed up over and not written', () => {
        const broken = 'A: 1\n  nested: 2\n';
        writeFileSync(file(), broken);
        expect(() => writeSecretsKey(dir, 'B', 'v', at(0))).toThrow(SecretsWriteError);
        expect(readFileSync(file(), 'utf8')).toBe(broken);
        expect(() => backups()).toThrow();
    });
});
