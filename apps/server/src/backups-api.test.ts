// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 完整备份的管理接口(ADR 0056 第 2、5 节):管理员能看、能立即备份、能改每日设置;回应里没有本机路径以外的东西、
// 没有主密钥。成员一律 403 由 admin-scope.test.ts 逐条扫。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BackupStatus, FullBackup } from '@fatcat-ai/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestServer, jsonBody, sessionFrom, TEST_PASSWORD, type TestServer } from './test-helpers.js';

let s: TestServer;
let admin: { cookie: string; csrf: string };

beforeEach(async () => {
    s = await createTestServer();
    admin = sessionFrom(
        await s.app.request('/api/v1/auth/setup', jsonBody({ username: 'owner', password: TEST_PASSWORD })),
    );
});
afterEach(async () => {
    await s.cleanup();
});

const as = (method: string, path: string, body?: unknown) =>
    s.app.request(path, {
        method,
        headers: { cookie: admin.cookie, 'X-CSRF-Token': admin.csrf, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

describe('/api/v1/admin/backups', () => {
    it('立即备份后出现在列表里,最近一次结果是成功', async () => {
        const empty = BackupStatus.parse(await (await as('GET', '/api/v1/admin/backups')).json());
        expect(empty).toMatchObject({
            directory: join(s.dir, 'backups', 'full'),
            settings: { enabled: true, hour: 3, keep: 7 },
            last: null,
            backups: [],
        });
        const res = await as('POST', '/api/v1/admin/backups');
        expect(res.status).toBe(201);
        const created = FullBackup.parse(await res.json());
        expect(created).toMatchObject({ kind: 'manual', appVersion: 'test' });
        expect(Object.keys(created)).not.toContain('path');
        expect(existsSync(join(s.dir, 'backups', 'full', created.name, 'manifest.json'))).toBe(true);
        expect(existsSync(join(s.dir, 'backups', 'full', created.name, 'master.key'))).toBe(false);
        const status = BackupStatus.parse(await (await as('GET', '/api/v1/admin/backups')).json());
        expect(status.backups.map((b) => b.name)).toEqual([created.name]);
        expect(status.last).toMatchObject({ kind: 'manual', ok: true, name: created.name });
    });

    it('改每日设置写进 backup.json;超出范围的值 400', async () => {
        const res = await as('PATCH', '/api/v1/admin/backups/settings', { hour: 5, keep: 10 });
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ enabled: true, hour: 5, keep: 10 });
        expect(JSON.parse(readFileSync(join(s.dir, 'backup.json'), 'utf8'))).toEqual({
            enabled: true,
            hour: 5,
            keep: 10,
        });
        expect((await as('PATCH', '/api/v1/admin/backups/settings', { hour: 24 })).status).toBe(400);
        expect((await as('PATCH', '/api/v1/admin/backups/settings', { keep: 0 })).status).toBe(400);
        expect((await as('PATCH', '/api/v1/admin/backups/settings', {})).status).toBe(400);
    });
});
