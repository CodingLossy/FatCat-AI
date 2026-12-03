// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 离线命令 backup create / list / verify(ADR 0056 第 2、3 节):退出码和输出里没有密钥。
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate, migrations, openDatabase } from '@fatcat-ai/storage';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runBackupCommand } from './backup-cli.js';

let dir: string;
let out: string[];
let err: string[];
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fatcat-backup-cli-'));
    out = [];
    err = [];
});
afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
});

const run = (...argv: string[]) =>
    runBackupCommand(argv, {
        dataDir: dir,
        env: {},
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        now: () => new Date('2026-12-03T03:00:00Z'),
    });

describe('backup 命令', () => {
    it('没有库时 create 失败;list 为空', async () => {
        expect(await run('create')).toBe(1);
        expect(await run('list')).toBe(0);
        expect(out).toEqual([`No full backups in ${join(dir, 'backups', 'full')}.`]);
    });

    it('create → list → verify;输出里没有密钥内容', async () => {
        const conn = openDatabase(join(dir, 'db.sqlite'));
        await migrate(conn.sqlite, migrations);
        conn.close();
        writeFileSync(join(dir, 'secrets.yaml'), 'OPENAI_API_KEY: sk-secret-value');
        expect(await run('create')).toBe(0);
        const path = join(dir, 'backups', 'full', 'full-20261203T030000Z-manual');
        expect(out[0]).toBe(`Backup: ${path}`);
        expect(out.join('\n')).toContain('plaintext keys');
        expect(out.join('\n')).not.toContain('sk-secret-value');
        out = [];
        expect(await run('list')).toBe(0);
        expect(out[0]).toMatch(
            /^full-20261203T030000Z-manual {2}manual {2}[\d.]+ MiB {2}schema \d+ {2}secrets plaintext$/,
        );
        expect(await run('verify', path)).toBe(0);
        writeFileSync(join(path, 'secrets.yaml'), 'changed');
        expect(await run('verify', path)).toBe(1);
        expect(err[0]).toMatch(/^secrets.yaml: size \d+, expected \d+$/);
    });

    it('不认识的命令和多余参数退出码 2', async () => {
        expect(await run('frobnicate')).toBe(2);
        expect(err[0]).toContain('unknown command "frobnicate"');
        expect(await run('list', 'x')).toBe(2);
    });
});
