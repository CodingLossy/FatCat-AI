// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 配置导入导出(ADR 0056 第 4 节):导出不含 id 和密钥值;导入到另一台机器先预览再应用,MCP 和任务导入后停用;
// 同名默认跳过、可以覆盖;成员导入只有管理员能加的项标「需要管理员」;中途失败时撤销全部改动。
import { ConfigExport, type ConfigFile, ConfigImportResult } from '@fatcat-ai/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { applyImport } from './config-transfer.js';
import { createTestServer, jsonBody, sessionFrom, TEST_PASSWORD, type TestServer } from './test-helpers.js';

type Session = { cookie: string; csrf: string };
const servers: TestServer[] = [];
afterEach(async () => {
    for (const s of servers.splice(0)) await s.cleanup();
});

async function setUp(): Promise<{ s: TestServer; admin: Session }> {
    const s = await createTestServer();
    servers.push(s);
    const admin = sessionFrom(
        await s.app.request('/api/v1/auth/setup', jsonBody({ username: 'owner', password: TEST_PASSWORD })),
    );
    return { s, admin };
}

const call = (s: TestServer, who: Session, method: string, path: string, body?: unknown) =>
    s.app.request(`/api/v1${path}`, {
        method,
        headers: { cookie: who.cookie, 'X-CSRF-Token': who.csrf, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
const ok = async (res: Response) => {
    expect(res.status, await res.clone().text()).toBeLessThan(300);
    return res.status === 204 ? {} : ((await res.json()) as Record<string, unknown>);
};
const items = async (s: TestServer, who: Session, path: string) =>
    ((await ok(await call(s, who, 'GET', path))).items as Record<string, unknown>[]) ?? [];

/** 在 s 上建一套配置:配置档、用它的代理、MCP、任务、主题和默认配置档。 */
async function seed(s: TestServer, admin: Session) {
    const profile = await ok(
        await call(s, admin, 'POST', '/models', {
            label: 'DeepSeek',
            kind: 'openai-compatible',
            baseURL: 'https://api.deepseek.com/v1',
            apiKeyRef: 'env:DEEPSEEK_API_KEY',
            model: 'deepseek-chat',
            purpose: ['chat'],
        }),
    );
    await ok(
        await call(s, admin, 'POST', '/agents', {
            name: 'Writer',
            systemPrompt: 'Write clearly.',
            modelProfileId: profile.id,
            toolSet: ['memory.search'],
        }),
    );
    await ok(await call(s, admin, 'POST', '/mcp/servers', { name: 'files', command: 'node', args: ['server.js'] }));
    await ok(
        await call(s, admin, 'POST', '/tasks', {
            name: 'Morning summary',
            trigger: { kind: 'cron', expression: '0 8 * * *' },
            action: { kind: 'agent_prompt', prompt: 'Summarise my day.' },
        }),
    );
    await ok(await call(s, admin, 'PUT', '/settings', { theme: 'cat', defaultChatProfileId: profile.id }));
}

const exportFrom = async (s: TestServer, who: Session) =>
    ConfigExport.parse(await ok(await call(s, who, 'GET', '/config/export')));
const importInto = async (s: TestServer, who: Session, config: unknown, dryRun: boolean, choices?: object) => {
    const res = await call(s, who, 'POST', `/config/import${dryRun ? '?dryRun=true' : ''}`, {
        config,
        ...(choices ? { choices } : {}),
    });
    return {
        res,
        body: res.ok ? ConfigImportResult.parse(await res.json()) : ((await res.json()) as { detail: string }),
    };
};
const statusOf = (result: ConfigImportResult) =>
    Object.fromEntries(result.items.map((i) => [`${i.section}:${i.name}`, `${i.status}/${i.action}`]));

describe('配置导出', () => {
    it('名字互相引用,没有 id;共享来的和预置的不导出', async () => {
        const { s, admin } = await setUp();
        await seed(s, admin);
        const { config, removed } = await exportFrom(s, admin);
        expect(removed).toEqual([]);
        expect(JSON.stringify(config)).not.toMatch(/"(id|modelProfileId|defaultChatProfileId)"/);
        expect(config.modelProfiles).toEqual([
            expect.objectContaining({ label: 'DeepSeek', apiKeyRef: 'env:DEEPSEEK_API_KEY' }),
        ]);
        expect(config.agents).toEqual([expect.objectContaining({ name: 'Writer', modelProfile: 'DeepSeek' })]);
        expect(config.mcpServers).toEqual([expect.objectContaining({ name: 'files', command: 'node' })]);
        expect(config.tasks).toEqual([expect.objectContaining({ name: 'Morning summary' })]);
        expect(config.settings).toMatchObject({ theme: 'cat', defaultChatProfile: 'DeepSeek' });
    });

    it('像密钥的字段去掉并列出来', async () => {
        const { s, admin } = await setUp();
        await ok(
            await call(s, admin, 'POST', '/mcp/servers', {
                name: 'gh',
                command: 'node',
                args: ['--token', 'ghp_abcdefghijklmnopqrstuvwxyz0123456789'],
            }),
        );
        const { config, removed } = await exportFrom(s, admin);
        expect(removed).toEqual(['mcpServers.gh.args']);
        expect(JSON.stringify(config)).not.toContain('ghp_');
    });
});

describe('配置导入', () => {
    it('导入到另一台机器:先预览,再应用;MCP 和任务停用,代理指向新的配置档', async () => {
        const a = await setUp();
        await seed(a.s, a.admin);
        const { config } = await exportFrom(a.s, a.admin);
        const b = await setUp();

        const preview = await importInto(b.s, b.admin, config, true);
        expect(preview.res.status).toBe(200);
        expect(statusOf(preview.body as ConfigImportResult)).toMatchObject({
            'modelProfiles:DeepSeek': 'new/import',
            'agents:Writer': 'new/import',
            'mcpServers:files': 'new/import',
            'tasks:Morning summary': 'new/import',
            // 账户总有自己的设置:默认跳过,要选覆盖
            'settings:settings': 'exists/skip',
        });
        expect(await items(b.s, b.admin, '/agents')).not.toContainEqual(expect.objectContaining({ name: 'Writer' }));

        const applied = await importInto(b.s, b.admin, config, false, { 'settings:settings': 'overwrite' });
        expect(applied.res.status).toBe(200);
        expect((applied.body as ConfigImportResult).applied).toBe(5);
        const profile = (await items(b.s, b.admin, '/models')).find((p) => p.label === 'DeepSeek')!;
        expect((await items(b.s, b.admin, '/agents')).find((x) => x.name === 'Writer')).toMatchObject({
            modelProfileId: profile.id,
        });
        expect((await items(b.s, b.admin, '/mcp/servers')).find((m) => m.name === 'files')).toMatchObject({
            enabled: false,
        });
        expect((await items(b.s, b.admin, '/tasks')).find((t) => t.name === 'Morning summary')).toMatchObject({
            enabled: false,
        });
        expect(await ok(await call(b.s, b.admin, 'GET', '/settings'))).toMatchObject({
            theme: 'cat',
            defaultChatProfileId: profile.id,
        });
    });

    it('同名默认跳过;选覆盖时改成文件里的;MCP 不能覆盖', async () => {
        const { s, admin } = await setUp();
        await seed(s, admin);
        const { config } = await exportFrom(s, admin);
        const changed = structuredClone(config) as ConfigFile & { agents: { systemPrompt: string }[] };
        changed.agents[0]!.systemPrompt = 'Write tersely.';

        const preview = (await importInto(s, admin, changed, true)).body as ConfigImportResult;
        expect(statusOf(preview)).toMatchObject({ 'agents:Writer': 'exists/skip', 'mcpServers:files': 'exists/skip' });
        expect(preview.items.find((i) => i.name === 'files')?.canOverwrite).toBe(false);

        const applied = await importInto(s, admin, changed, false, {
            'agents:Writer': 'overwrite',
            'mcpServers:files': 'overwrite',
            'modelProfiles:DeepSeek': 'skip',
            'tasks:Morning summary': 'skip',
            'settings:settings': 'skip',
        });
        expect((applied.body as ConfigImportResult).applied).toBe(1);
        const agents = (await items(s, admin, '/agents')).filter((x) => x.name === 'Writer');
        expect(agents).toHaveLength(1);
        expect(agents[0]).toMatchObject({ systemPrompt: 'Write tersely.' });
        expect((await items(s, admin, '/mcp/servers')).filter((m) => m.name === 'files')).toHaveLength(1);
    });

    it('成员:MCP 和 env: 引用标「需要管理员」不导入;file: 引用换成自己的键', async () => {
        const { s, admin } = await setUp();
        await seed(s, admin);
        const { config } = await exportFrom(s, admin);
        config.modelProfiles.push({
            label: 'Mine',
            kind: 'anthropic',
            apiKeyRef: 'file:ANTHROPIC_API_KEY',
            model: 'claude',
            purpose: ['chat'],
        });
        const invite = (await ok(await call(s, admin, 'POST', '/admin/users/invites'))) as { code: string };
        const member = sessionFrom(
            await s.app.request(
                '/api/v1/auth/invite/accept',
                jsonBody({ code: invite.code, username: 'kid', password: TEST_PASSWORD }),
            ),
        );
        const preview = (await importInto(s, member, config, true)).body as ConfigImportResult;
        expect(statusOf(preview)).toMatchObject({
            'modelProfiles:DeepSeek': 'admin_required/skip',
            'mcpServers:files': 'admin_required/skip',
            'modelProfiles:Mine': 'new/import',
            // 它的配置档不会导入,所以代理也不行
            'agents:Writer': 'invalid/skip',
        });
        // 成员强行选导入也没用
        const applied = await importInto(s, member, config, false, {
            'mcpServers:files': 'import',
            'modelProfiles:DeepSeek': 'import',
        });
        expect(applied.res.status).toBe(200);
        const memberId = s.repos.accounts.findByUsername('kid')!.id;
        expect((await items(s, member, '/models')).find((p) => p.label === 'Mine')).toMatchObject({
            apiKeyRef: `file:U${memberId}_ANTHROPIC_API_KEY`,
        });
        expect((await items(s, member, '/models')).filter((p) => p.label === 'DeepSeek' && !p.readOnly)).toEqual([]);
        expect((await items(s, admin, '/mcp/servers')).filter((m) => m.name === 'files')).toHaveLength(1);
        // 成员的配置导出时去掉自己的前缀;只有自己的东西,没有管理员的配置档、代理和 MCP
        const exported = await exportFrom(s, member);
        expect(exported.config.modelProfiles.map((p) => (p as { label: string }).label)).toEqual(['Mine']);
        expect(exported.config.agents).toEqual([]);
        expect(exported.config.mcpServers).toEqual([]);
        // 任务是成员刚才自己导入的那份
        expect(exported.config.tasks.map((t) => (t as { name: string }).name)).toEqual(['Morning summary']);
        expect(
            s.repos.tasks
                .list(memberId)
                .filter((t) => t.kind === 'user')
                .map((t) => t.name),
        ).toEqual(['Morning summary']);
        expect(exported.config.modelProfiles.find((p) => (p as { label: string }).label === 'Mine')).toMatchObject({
            apiKeyRef: 'file:ANTHROPIC_API_KEY',
        });
    });

    it('有一项在应用时失败:撤销这次的全部改动', async () => {
        const a = await setUp();
        await seed(a.s, a.admin);
        const { config } = await exportFrom(a.s, a.admin);
        const b = await setUp();
        const themeBefore = (await ok(await call(b.s, b.admin, 'GET', '/settings'))).theme;
        // 预览全部通过,应用到任务时服务器出错(例如磁盘满)
        const deps = {
            repos: b.s.repos,
            ownerId: b.s.repos.accounts.findByUsername('owner')!.id,
            dispatch: async (method: string, path: string, body?: unknown) =>
                method === 'POST' && path === '/tasks'
                    ? new Response(JSON.stringify({ detail: 'Disk full.' }), { status: 500 })
                    : call(b.s, b.admin, method, path, body),
            appVersion: 'test',
            now: new Date(),
            detectCredential: () => null,
        };
        const error = await applyImport(deps, config, { 'settings:settings': 'overwrite' }).catch((e: unknown) => e);
        expect(error).toMatchObject({ status: 409 });
        expect(String((error as Error).message)).toMatch(/tasks "Morning summary".*Nothing was imported\./);
        expect(await items(b.s, b.admin, '/models')).toEqual([]);
        expect((await items(b.s, b.admin, '/agents')).filter((x) => !x.builtin)).toEqual([]);
        expect(await items(b.s, b.admin, '/mcp/servers')).toEqual([]);
        expect(await items(b.s, b.admin, '/tasks')).not.toContainEqual(
            expect.objectContaining({ name: 'Morning summary' }),
        );
        expect((await ok(await call(b.s, b.admin, 'GET', '/settings'))).theme).toBe(themeBefore);
    });

    it('任务:预览为 new 的都能应用;时间已过的标手动,不存在的渠道输出去掉,其他接口规则标无效', async () => {
        const a = await setUp();
        await seed(a.s, a.admin);
        const ownerA = a.s.repos.accounts.findByUsername('owner')!.id;
        // 已经完成的一次性提醒不导出
        const done = await ok(
            await call(a.s, a.admin, 'POST', '/tasks', {
                name: 'Done reminder',
                trigger: { kind: 'once', at: new Date(Date.now() + 3_600_000).toISOString() },
                action: { kind: 'agent_prompt', prompt: 'Remind me.' },
            }),
        );
        a.s.repos.tasks.update(ownerA, String(done.id), { status: 'completed', enabled: false });
        // 时间已过、还没跑的一次性任务(例如服务器关着时错过了)也不导出
        const expired = await ok(
            await call(a.s, a.admin, 'POST', '/tasks', {
                name: 'Expired reminder',
                trigger: { kind: 'once', at: new Date(Date.now() + 3_600_000).toISOString() },
                action: { kind: 'agent_prompt', prompt: 'Remind me.' },
            }),
        );
        a.s.repos.tasks.update(ownerA, String(expired.id), {
            trigger: { kind: 'once', at: '2020-01-01T08:00:00.000Z' },
        });
        const { config } = await exportFrom(a.s, a.admin);
        expect(config.tasks.map((t) => (t as { name: string }).name)).toEqual(['Morning summary']);

        const prompt = { kind: 'agent_prompt', prompt: 'x' };
        config.tasks.push(
            { name: 'Past', trigger: { kind: 'once', at: '2020-01-01T08:00:00.000Z' }, action: prompt },
            {
                name: 'To channel',
                trigger: { kind: 'cron', expression: '0 9 * * *' },
                action: prompt,
                outputs: [{ kind: 'channel', channelId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' }],
            },
            {
                name: 'Unknown tool',
                trigger: { kind: 'cron', expression: '0 9 * * *' },
                action: prompt,
                policy: { maxAttempts: 1, misfire: 'skip', quietHours: null, maxRuntimeMinutes: 5, toolSet: ['nope.'] },
            },
            { name: 'Bad cron', trigger: { kind: 'cron', expression: 'not a cron' }, action: prompt },
        );
        const b = await setUp();
        const preview = (await importInto(b.s, b.admin, config, true)).body as ConfigImportResult;
        expect(statusOf(preview)).toMatchObject({
            'tasks:Morning summary': 'new/import',
            'tasks:Past': 'manual/skip',
            'tasks:To channel': 'new/import',
            'tasks:Unknown tool': 'invalid/skip',
            'tasks:Bad cron': 'invalid/skip',
        });
        expect(preview.items.find((i) => i.name === 'To channel')?.reason).toMatch(/channels/);
        // 什么都不选,直接应用:预览里要导入的每一项都成功
        const applied = await importInto(b.s, b.admin, config, false);
        expect(applied.res.status, JSON.stringify(applied.body)).toBe(200);
        expect((applied.body as ConfigImportResult).applied).toBe(
            preview.items.filter((i) => i.action !== 'skip').length,
        );
        const tasks = await items(b.s, b.admin, '/tasks');
        expect(tasks.find((t) => t.name === 'To channel')).toMatchObject({
            enabled: false,
            outputs: [{ kind: 'conversation' }],
        });
        expect(tasks.map((t) => t.name)).not.toContain('Past');
    });

    it('POST /tasks:dryRun 只校验不创建;enabled: false 直接建成停用', async () => {
        const { s, admin } = await setUp();
        const body = {
            name: 'Check',
            trigger: { kind: 'cron', expression: '0 9 * * *' },
            action: { kind: 'agent_prompt', prompt: 'x' },
        };
        expect((await call(s, admin, 'POST', '/tasks?dryRun=true', body)).status).toBe(204);
        expect((await items(s, admin, '/tasks')).map((t) => t.name)).not.toContain('Check');
        const past = { ...body, trigger: { kind: 'once', at: '2020-01-01T08:00:00.000Z' } };
        expect((await call(s, admin, 'POST', '/tasks?dryRun=true', past)).status).toBe(400);
        const created = await ok(await call(s, admin, 'POST', '/tasks', { ...body, enabled: false }));
        expect(created).toMatchObject({ enabled: false, nextRunAt: null });
    });

    it('不是配置文件时 400;超过 1 MiB 时 413;插件和机器相关的项只列出来', async () => {
        const { s, admin } = await setUp();
        expect((await importInto(s, admin, { format: 'other' }, true)).res.status).toBe(400);
        const big = {
            format: 'fatcat-ai-config',
            version: 1,
            exportedAt: new Date().toISOString(),
            appVersion: 'x',
            tasks: ['x'.repeat(1024 * 1024)],
        };
        expect((await importInto(s, admin, big, true)).res.status).toBe(413);
        const preview = (
            await importInto(
                s,
                admin,
                {
                    format: 'fatcat-ai-config',
                    version: 1,
                    exportedAt: new Date().toISOString(),
                    appVersion: 'x',
                    plugins: [{ id: 'weather', version: '1.0.0' }],
                    machine: { fsRoots: [{ path: '/home/me/notes' }] },
                    somethingNew: true,
                },
                true,
            )
        ).body as ConfigImportResult;
        expect(statusOf(preview)).toEqual({
            'plugins:weather': 'manual/skip',
            'machine:/home/me/notes': 'manual/skip',
        });
    });
});
