// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// e2e 公用的启动代码(抽自 code-panel.e2e.ts,只给新的 e2e 用):构建后的 server、一个假模型和登录。
// 假模型平时直接回一句话;用户消息里有 APPROVAL_PROMPT 时先开启 code 组、再调用 code.run,
// 后者每次都要审批,于是界面上出现一张待处理的审批卡。
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page } from '@playwright/test';

const here = fileURLToPath(new URL('.', import.meta.url));
const SERVER_ENTRY = join(here, '../../server/dist/index.js');
const WEB_DIST = join(here, '../dist');
export const PASSWORD = 'correct horse battery staple';
/** 明显是假的密钥,只用来让配置档可用;假端点不校验它。 */
const FAKE_KEY = 'sk-test-THIS-IS-NOT-A-REAL-KEY-0123456789';
const PROJECT = 'FatCat-AI';
/** 用户消息里有这句话时,假模型去调用需要审批的 code.run。 */
export const APPROVAL_PROMPT = '跑一下测试';

export interface E2eServer {
    /** server 的地址,例如 http://127.0.0.1:1234。 */
    base: string;
    /** 假模型的 OpenAI 兼容地址(带 /v1)。 */
    mockBase: string;
    dir: string;
    /** 编码项目的上级目录(授权文件夹)和项目本身(一个两次提交的 git 仓库)。 */
    root: string;
    repo: string;
    server: ChildProcess;
    mock: Server;
}

const sse = (...events: unknown[]) => `${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')}data: [DONE]\n\n`;
const text = (content: string) =>
    sse(
        { choices: [{ index: 0, delta: { content } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { total_tokens: 5 } },
    );
const toolCall = (id: string, name: string, args: unknown) =>
    sse(
        {
            choices: [
                {
                    index: 0,
                    delta: {
                        tool_calls: [
                            { index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } },
                        ],
                    },
                },
            ],
        },
        { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    );

/** 触发审批的那一轮:开启 code 组 → code.run → 总结。 */
const APPROVAL_STEPS: [string, unknown][] = [
    ['tools.enable', { group: 'code' }],
    ['code.run', { project: PROJECT, command: 'test' }],
];

type Message = { role: string; content?: unknown };

function reply(messages: Message[]): string {
    let lastUser = -1;
    messages.forEach((m, i) => (m.role === 'user' ? (lastUser = i) : undefined));
    const question = typeof messages[lastUser]?.content === 'string' ? (messages[lastUser]!.content as string) : '';
    const turn = messages.filter((m) => m.role === 'user').length;
    if (question.includes(APPROVAL_PROMPT)) {
        const done = messages.slice(lastUser + 1).filter((m) => m.role === 'tool').length;
        const step = APPROVAL_STEPS[done];
        if (step) return toolCall(`call-${turn}-${done + 1}`, step[0], step[1]);
        return text('测试跑完了。');
    }
    return text(`这是第 ${turn} 轮的回复。`);
}

function startMock(): Promise<Server> {
    const s = createServer((req, res) => {
        let body = '';
        req.on('data', (chunk: Buffer) => (body += chunk.toString()));
        req.on('end', () => {
            const parsed = JSON.parse(body || '{}') as { messages?: Message[] };
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            res.end(reply(parsed.messages ?? []));
        });
    });
    return new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve(s)));
}

async function freePort(): Promise<number> {
    const s = createServer();
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
    const { port } = s.address() as AddressInfo;
    await new Promise<void>((r) => s.close(() => r()));
    return port;
}

function git(cwd: string, ...args: string[]) {
    execFileSync('git', ['-c', 'user.name=Shy', '-c', 'user.email=shy@example.com', ...args], { cwd });
}

export async function startE2eServer(): Promise<E2eServer> {
    expect(existsSync(SERVER_ENTRY), 'build apps/server first').toBe(true);
    expect(existsSync(join(WEB_DIST, 'index.html')), 'build apps/web first').toBe(true);
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'fatcat-e2e-')));
    const root = join(dir, 'projects');
    const repo = join(root, 'app');
    mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'title.txt'), 'Old title\n');
    writeFileSync(join(repo, 'test.js'), 'console.log("12 tests passed");\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    writeFileSync(join(repo, 'title.txt'), 'New title\n');
    git(repo, 'commit', '-q', '-am', 'fix: correct the page title');

    const mock = await startMock();
    const mockBase = `http://127.0.0.1:${(mock.address() as AddressInfo).port}/v1`;
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    const server = spawn(process.execPath, [SERVER_ENTRY], {
        env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            FATCAT_AI_PORT: String(port),
            FATCAT_AI_HOST: '127.0.0.1',
            FATCAT_AI_DATA_DIR: join(dir, 'data'),
            FATCAT_AI_WEB_DIR: WEB_DIST,
            FATCAT_AI_LOG_LEVEL: 'error',
            DEEPSEEK_API_KEY: FAKE_KEY,
        },
        stdio: ['ignore', 'ignore', 'inherit'],
    });
    const started: E2eServer = { base, mockBase, dir, root, repo, server, mock };
    for (let i = 0; i < 100; i++) {
        const ok = await fetch(`${base}/healthz`).then(
            (r) => r.ok,
            () => false,
        );
        if (ok) return started;
        await new Promise((r) => setTimeout(r, 100));
    }
    await stopE2eServer(started);
    throw new Error('server did not become healthy');
}

export async function stopE2eServer(s: E2eServer | undefined): Promise<void> {
    if (!s) return;
    if (s.server.exitCode === null) {
        const exited = new Promise((r) => s.server.once('exit', r));
        s.server.kill();
        await exited;
    }
    await new Promise<void>((r) => s.mock.close(() => r()));
    rmSync(s.dir, { recursive: true, force: true });
}

/** 在页面里调用公开 API(同源 Cookie 会话 + CSRF 令牌)。 */
export async function callApi(page: Page, method: string, path: string, body: unknown): Promise<number> {
    return page.evaluate(
        async ({ method, path, body }) => {
            const csrf = /(?:^|; )aip_csrf=([^;]*)/.exec(document.cookie)?.[1] ?? '';
            const res = await fetch(path, {
                method,
                headers: { 'content-type': 'application/json', 'X-CSRF-Token': decodeURIComponent(csrf) },
                body: JSON.stringify(body),
            });
            return res.status;
        },
        { method, path, body },
    );
}

/** 首次启动的页面上创建主人账户并登录。 */
export async function signUp(page: Page, s: E2eServer): Promise<void> {
    await page.goto(s.base);
    await page.getByLabel('用户名').fill('owner');
    await page.getByLabel('密码', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: '创建并登录' }).click();
    await expect(page.getByRole('link', { name: '新对话' })).toBeVisible();
}

/** 登录后:配置指向假模型的配置档,登记编码项目(code.run 用),文字输入模式。 */
export async function useFakeModel(page: Page, s: E2eServer): Promise<void> {
    expect(
        await callApi(page, 'POST', '/api/v1/models', {
            label: 'Fake',
            kind: 'openai-compatible',
            baseURL: s.mockBase,
            apiKeyRef: 'env:DEEPSEEK_API_KEY',
            model: 'fake-model',
            purpose: ['chat'],
        }),
    ).toBe(201);
    expect(await callApi(page, 'POST', '/api/v1/fs/roots', { path: s.root })).toBe(201);
    expect(
        await callApi(page, 'PUT', '/api/v1/settings', {
            voice: { inputMode: 'text' },
            code: {
                enabled: true,
                projects: [{ name: PROJECT, path: s.repo, commands: [{ name: 'test', argv: ['node', 'test.js'] }] }],
            },
        }),
    ).toBe(200);
    await page.reload();
}
