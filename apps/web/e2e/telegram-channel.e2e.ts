// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// Telegram 渠道(ADR 0059 第 5 节):设置 → 渠道里新建 Telegram 渠道、保存 / 清除代理;保存令牌时代理指向本机一个
// 没人监听的端口,服务器连不上就什么都不存,令牌不出现在页面与接口响应里。不连真实的 Telegram。
// 截图用 FATCAT_SHOTS_DIR / FATCAT_SHOTS_THEME。
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Locator, type Page, test } from '@playwright/test';

const here = fileURLToPath(new URL('.', import.meta.url));
const SERVER_ENTRY = join(here, '../../server/dist/index.js');
const WEB_DIST = join(here, '../dist');
const PASSWORD = 'correct horse battery staple';
const SHOTS = process.env.FATCAT_SHOTS_DIR;
const THEME = process.env.FATCAT_SHOTS_THEME;

let dir = '';
let server: ChildProcess | undefined;
let base = '';

async function freePort(): Promise<number> {
    const s = createServer();
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
    const { port } = s.address() as AddressInfo;
    await new Promise<void>((r) => s.close(() => r()));
    return port;
}

test.beforeAll(async () => {
    expect(existsSync(SERVER_ENTRY), 'build apps/server first').toBe(true);
    expect(existsSync(join(WEB_DIST, 'index.html')), 'build apps/web first').toBe(true);
    dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'fatcat-telegram-e2e-')));
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    server = spawn(process.execPath, [SERVER_ENTRY], {
        env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            FATCAT_AI_PORT: String(port),
            FATCAT_AI_HOST: '127.0.0.1',
            FATCAT_AI_DATA_DIR: join(dir, 'data'),
            FATCAT_AI_WEB_DIR: WEB_DIST,
            FATCAT_AI_LOG_LEVEL: 'error',
        },
        stdio: ['ignore', 'ignore', 'inherit'],
    });
    for (let i = 0; i < 100; i++) {
        const ok = await fetch(`${base}/healthz`).then(
            (r) => r.ok,
            () => false,
        );
        if (ok) return;
        await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('server did not become healthy');
});

test.afterAll(async () => {
    if (server && server.exitCode === null) {
        const exited = new Promise((r) => server!.once('exit', r));
        server.kill();
        await exited;
    }
    if (dir) rmSync(dir, { recursive: true, force: true });
});

async function api(
    page: Page,
    method: string,
    path: string,
    body?: unknown,
): Promise<{ status: number; json: unknown }> {
    return page.evaluate(
        async ({ method, path, body }) => {
            const csrf = /(?:^|; )aip_csrf=([^;]*)/.exec(document.cookie)?.[1] ?? '';
            const res = await fetch(path, {
                method,
                headers: { 'content-type': 'application/json', 'X-CSRF-Token': decodeURIComponent(csrf) },
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            return { status: res.status, json: res.status === 204 ? null : await res.json() };
        },
        { method, path, body },
    );
}

/** 页面在主区域里滚动,截图前先把要看的部分滚进视口。 */
async function shot(page: Page, name: string, target?: Locator) {
    if (!SHOTS) return;
    if (target) {
        await target.evaluate((el) => {
            el.scrollIntoView({ block: 'start' });
            // 顶部有浮动的标题栏:再往回滚一点,别把标题压住
            let box = el.parentElement;
            while (box && box.scrollHeight <= box.clientHeight) box = box.parentElement;
            box?.scrollBy(0, -96);
        });
    }
    await page.screenshot({ path: join(SHOTS, `${THEME ?? 'tech'}-${name}.png`) });
}

async function openChannels(page: Page) {
    await page.goto(`${base}/settings`);
    await page.getByRole('tab', { name: /工作台/ }).click();
    const item = page.getByRole('button', { name: '渠道', exact: true });
    if (await item.isVisible()) await item.click();
}

test('Telegram 渠道:新建、代理保存与清除、令牌连不上时不保存、手机布局', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(base);
    await page.getByLabel('用户名').fill('owner');
    await page.getByLabel('密码', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: '创建并登录' }).click();
    await expect(page.getByRole('link', { name: '新对话' })).toBeVisible();
    if (THEME) {
        expect((await api(page, 'PUT', '/api/v1/settings', { theme: THEME })).status).toBe(200);
        await page.reload();
    }

    await openChannels(page);
    const section = page.locator('section').filter({ has: page.getByRole('heading', { name: '渠道', exact: true }) });
    await section.getByLabel('类型').selectOption('telegram');
    await section.getByLabel('名称', { exact: true }).fill('家里的 Telegram');
    await section.getByRole('button', { name: '添加', exact: true }).click();
    const card = section.locator('[data-channel]').filter({ hasText: '家里的 Telegram' });
    await expect(card.locator('[data-telegram-bot]')).toHaveText('还没有填写机器人令牌');

    // 代理:先存一个本机没人监听的端口
    const deadPort = await freePort();
    await card.getByRole('button', { name: 'Telegram 机器人' }).click();
    await card.getByLabel('HTTP 代理(可选)').fill(`http://127.0.0.1:${deadPort}/`);
    await card.getByRole('button', { name: '保存代理' }).click();
    await expect(card.locator('[data-telegram-bot]')).toContainText(`代理 http://127.0.0.1:${deadPort}`);

    // 令牌:经代理连不上 Telegram → 不保存,提示连不上
    const token = `123456789:${'E'.repeat(35)}`;
    await card.getByLabel('机器人令牌').fill(token);
    await shot(page, 'telegram-settings-form', card);
    await card.getByRole('button', { name: '校验并保存' }).click();
    await expect(section.locator('.error').first()).toContainText('连不上 Telegram');
    await expect(card.locator('[data-telegram-bot]')).toContainText('还没有填写机器人令牌');
    const list = await api(page, 'GET', '/api/v1/channels');
    expect(JSON.stringify(list.json)).not.toContain(token);
    expect(JSON.stringify(list.json)).toContain('"botUsername":null');
    await shot(page, 'telegram-unreachable', card);

    // 清除代理
    await card.getByRole('button', { name: '清除代理' }).click();
    await expect(card.locator('[data-telegram-bot]')).toHaveText('还没有填写机器人令牌');

    // 手机:重新打开页面,再展开表单
    await page.setViewportSize({ width: 390, height: 844 });
    await openChannels(page);
    await card.getByRole('button', { name: 'Telegram 机器人' }).click();
    await expect(card.getByLabel('机器人令牌')).toBeVisible();
    await expect(card.getByLabel('机器人令牌')).toHaveValue('');
    const box = await card.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    await shot(page, 'telegram-settings-mobile', card);
});
