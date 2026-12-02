// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// README 截图(docs/images/readme-*.png):只在设置了 FATCAT_SHOTS_DIR 时运行,平时跳过。
// 亮色主题、1280×800;账户是测试用的 owner,模型是本地假端点,画面里没有真实账号。
// 生成:pnpm build 后 FATCAT_SHOTS_DIR=<目录> pnpm --filter @fatcat-ai/web exec playwright test readme-shots
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import {
    APPROVAL_PROMPT,
    callApi,
    type E2eServer,
    signUp,
    startE2eServer,
    stopE2eServer,
    useFakeModel,
} from './server.js';

const SHOTS = process.env.FATCAT_SHOTS_DIR;

let s: E2eServer | undefined;

test.skip(!SHOTS, 'only runs when FATCAT_SHOTS_DIR is set');

test.beforeAll(async () => {
    s = await startE2eServer();
});

test.afterAll(async () => {
    await stopE2eServer(s);
});

async function shot(page: Page, name: string) {
    // 等动画和字体稳定下来
    await page.waitForTimeout(800);
    await page.screenshot({ path: join(SHOTS!, `${name}.png`) });
}

test('README 截图:空闲主屏与工作状态', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signUp(page, s!);
    await useFakeModel(page, s!);
    expect(await callApi(page, 'PUT', '/api/v1/settings', { theme: 'light' })).toBe(200);
    // 假端点的配置档在画面上显示为「示例模型」
    const models = await page.evaluate(async () => (await (await fetch('/api/v1/models')).json()) as unknown);
    const list = (Array.isArray(models) ? models : (models as { items: unknown[] }).items) as { id: string }[];
    expect(await callApi(page, 'PATCH', `/api/v1/models/${list[0]!.id}`, { label: '示例模型' })).toBe(200);

    await page.goto(s!.base);
    const composer = page.getByRole('textbox', { name: /输入消息/ });
    await expect(composer).toBeVisible();
    await expect(page.locator('.wb-float')).toHaveCount(0);
    await shot(page, 'readme-main');

    await composer.fill(`打开 FatCat-AI 项目,${APPROVAL_PROMPT}`);
    await composer.press('Enter');
    await expect(page.getByRole('button', { name: '批准' })).toBeVisible({ timeout: 20_000 });
    await page.getByRole('button', { name: '批准' }).click();
    await expect(page.locator('.message.assistant[data-status="complete"]').last()).toContainText('测试跑完了', {
        timeout: 20_000,
    });
    await expect(page.getByTestId('code-run')).toHaveAttribute('data-state', 'done');
    await shot(page, 'readme-workbench');
});
