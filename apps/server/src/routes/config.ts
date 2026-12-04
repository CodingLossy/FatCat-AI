// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 配置导入导出接口(ADR 0056 第 4 节):导出当前账户的配置(不含密钥值),导入先预览再应用。
// 读写都以调用者的身份转发给各自的公开接口,所以成员能做的、不能做的和在界面上逐项操作完全一样。
import { createRoute, z } from '@hono/zod-openapi';
import {
    ConfigExport,
    type ConfigImportChoice,
    ConfigImportRequest,
    ConfigImportResult,
    MAX_CONFIG_BYTES,
} from '@fatcat-ai/shared';
import type { Repositories } from '@fatcat-ai/storage';
import type { Context } from 'hono';
import { requireOwner } from '../auth/middleware.js';
import { applyImport, type Dispatch, exportConfig, previewImport } from '../config-transfer.js';
import type { AppEnv } from '../env.js';
import { ApiError } from '../errors.js';
import { authErrors, json, problem, router } from './common.js';

const exportRoute = createRoute({
    method: 'get',
    path: '/config/export',
    tags: ['config'],
    summary:
        "Export this account's configuration (settings, model profiles, agents, MCP servers, tasks, plugin list); never contains key values",
    responses: {
        200: json(ConfigExport, 'The config file and the fields removed because they look like keys'),
        ...authErrors,
    },
});

const importRoute = createRoute({
    method: 'post',
    path: '/config/import',
    tags: ['config'],
    summary:
        'Import a config file. With dryRun=true only returns the preview; otherwise applies it, and undoes everything if one item fails',
    request: {
        query: z.object({ dryRun: z.enum(['true', 'false']).optional() }),
        body: { content: { 'application/json': { schema: ConfigImportRequest } }, required: true },
    },
    responses: {
        200: json(ConfigImportResult, 'Preview, or what was imported'),
        400: problem('Not a FatCat-AI config file'),
        409: problem('An item failed; nothing was imported'),
        413: problem('The config file is larger than 1 MiB'),
        ...authErrors,
    },
});

export interface ConfigRouteDeps {
    repos: Repositories;
    /** 应用自己的 fetch(在 createApp 里建好之后才有)。 */
    fetch: () => (request: Request, env: unknown) => Promise<Response>;
    appVersion: string;
    now: () => Date;
    detectCredential: (value: unknown) => string | null;
}

/** 转发时带上调用者的身份:Cookie、CSRF、令牌和测试用的来源地址。 */
const FORWARDED = ['cookie', 'x-csrf-token', 'authorization', 'x-test-ip', 'user-agent', 'origin', 'host'];

export function configRoutes(deps: ConfigRouteDeps) {
    const dispatcher =
        (c: Context<AppEnv>): Dispatch =>
        (method, path, body) => {
            const headers = new Headers();
            for (const name of FORWARDED) {
                const value = c.req.header(name);
                if (value !== undefined) headers.set(name, value);
            }
            if (body !== undefined) headers.set('content-type', 'application/json');
            const url = new URL(`/api/v1${path}`, c.req.url);
            return deps.fetch()(
                new Request(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
                c.env,
            );
        };
    const transferDeps = (c: Context<AppEnv>) => ({
        repos: deps.repos,
        ownerId: requireOwner(c),
        dispatch: dispatcher(c),
        appVersion: deps.appVersion,
        now: deps.now(),
        detectCredential: deps.detectCredential,
    });

    return router()
        .openapi(exportRoute, async (c) => {
            const result = await exportConfig(transferDeps(c));
            c.get('logger').info(
                {
                    profiles: result.config.modelProfiles.length,
                    agents: result.config.agents.length,
                    mcp: result.config.mcpServers.length,
                    tasks: result.config.tasks.length,
                    removed: result.removed.length,
                },
                'config exported',
            );
            c.header('Cache-Control', 'no-store');
            return c.json(result, 200);
        })
        .openapi(importRoute, async (c) => {
            const { config, choices } = c.req.valid('json');
            if (JSON.stringify(config ?? null).length > MAX_CONFIG_BYTES) {
                throw new ApiError(
                    413,
                    'payload_too_large',
                    'Payload Too Large',
                    'Config files must be at most 1 MiB.',
                );
            }
            const dryRun = c.req.valid('query').dryRun === 'true';
            const given = (choices ?? {}) as Record<string, ConfigImportChoice>;
            if (dryRun) {
                return c.json(
                    { dryRun: true, items: await previewImport(transferDeps(c), config, given), applied: 0 },
                    200,
                );
            }
            const { items, applied } = await applyImport(transferDeps(c), config, given);
            // 只记项数,不记内容
            c.get('logger').info({ items: items.length, applied }, 'config imported');
            return c.json({ dryRun: false, items, applied }, 200);
        });
}
