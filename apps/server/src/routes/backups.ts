// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 完整备份的管理接口(ADR 0056 第 2、5 节):看列表、立即备份、改每日自动备份。只接受管理员的浏览器会话,
// OpenAPI 里标 `x-fatcat-admin`(admin-scope.test.ts 用成员逐条扫)。没有下载和恢复的接口:恢复只能在服务器本机离线做。
import { createRoute } from '@hono/zod-openapi';
import { AutoBackupSettings, BackupStatus, FullBackup, UpdateAutoBackupRequest } from '@fatcat-ai/shared';
import type { Repositories } from '@fatcat-ai/storage';
import type { Context } from 'hono';
import { requireAdminSession as requireAdminSessionOf } from '../auth/middleware.js';
import type { BackupService } from '../backup-service.js';
import type { AppEnv } from '../env.js';
import { ApiError } from '../errors.js';
import { BackupError } from '../full-backup.js';
import { ADMIN, adminErrors, json, problem, router } from './common.js';

const statusRoute = createRoute({
    method: 'get',
    path: '/admin/backups',
    tags: ['backups'],
    summary: 'Full backups (admin only): directory, automatic backup settings, the latest result and the list',
    ...ADMIN,
    responses: { 200: json(BackupStatus, 'Backups'), ...adminErrors },
});

const createBackupRoute = createRoute({
    method: 'post',
    path: '/admin/backups',
    tags: ['backups'],
    summary: 'Make a full backup now (admin only); the master key is never included',
    ...ADMIN,
    responses: {
        201: json(FullBackup, 'Created'),
        409: problem('A backup is already running, or there is not enough free space'),
        500: problem('The backup failed'),
        ...adminErrors,
    },
});

const settingsRoute = createRoute({
    method: 'patch',
    path: '/admin/backups/settings',
    tags: ['backups'],
    summary:
        'Change the daily automatic backup: on or off, the hour (server time zone) and how many to keep (admin only)',
    ...ADMIN,
    request: { body: { content: { 'application/json': { schema: UpdateAutoBackupRequest } }, required: true } },
    responses: { 200: json(AutoBackupSettings, 'Updated'), ...adminErrors },
});

export interface BackupRouteDeps {
    repos: Repositories;
    backups: BackupService;
}

const publicBackup = (b: FullBackup & { path?: string }): FullBackup => ({
    name: b.name,
    kind: b.kind,
    createdAt: b.createdAt,
    sizeBytes: b.sizeBytes,
    schema: b.schema,
    appVersion: b.appVersion,
    secrets: b.secrets,
});

export function backupRoutes(deps: BackupRouteDeps) {
    const { repos, backups } = deps;
    const requireAdminSession = (c: Context<AppEnv>) => requireAdminSessionOf(c, repos);

    return router()
        .openapi(statusRoute, async (c) => {
            requireAdminSession(c);
            const last = backups.lastResult();
            return c.json(
                {
                    directory: backups.backupDir,
                    settings: backups.settings(),
                    last,
                    backups: (await backups.list()).map(publicBackup),
                },
                200,
            );
        })
        .openapi(createBackupRoute, async (c) => {
            requireAdminSession(c);
            try {
                return c.json(publicBackup(await backups.run('manual')), 201);
            } catch (error) {
                if (error instanceof BackupError && error.code !== 'failed') {
                    throw new ApiError(409, 'conflict', 'Conflict', error.message);
                }
                throw new ApiError(500, 'internal', 'Internal Server Error', (error as Error).message);
            }
        })
        .openapi(settingsRoute, (c) => {
            requireAdminSession(c);
            return c.json(backups.updateSettings(c.req.valid('json')), 200);
        });
}
