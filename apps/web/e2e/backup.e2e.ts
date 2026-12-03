// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 设置 → 系统 → 备份(ADR 0056 第 2、5 节):管理员立即备份,列表里出现;改每日自动备份的时间和份数;无障碍检查。
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { checkA11y } from './a11y.js';
import { type E2eServer, signUp, startE2eServer, stopE2eServer } from './server.js';

const SHOTS = process.env.FATCAT_SHOTS_DIR;
// axe 要注入脚本,页面的 CSP 不允许(只在测试里绕过)
test.use({ bypassCSP: true });
let s: E2eServer | undefined;

test.beforeAll(async () => {
    s = await startE2eServer();
});
test.afterAll(async () => {
    await stopE2eServer(s);
});

test('备份:立即备份、改每日设置', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 900 });
    await signUp(page, s!);
    await page.getByRole('link', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: /系统/ }).click();
    await page.getByRole('button', { name: '备份', exact: true }).click();

    await expect(page.getByTestId('backup-dir')).toHaveText(join(s!.dir, 'data', 'backups', 'full'));
    await expect(page.getByText('还没有完整备份。')).toBeVisible();
    await page.getByRole('button', { name: '立即备份' }).click();
    await expect(page.getByRole('status').filter({ hasText: '已创建备份' })).toBeVisible();
    await expect(page.getByTestId('backup-list').locator('li')).toHaveCount(1);
    await expect(page.getByTestId('backup-list')).toContainText('手动');
    await expect(page.getByTestId('backup-last')).toContainText('手动备份成功');

    await page.locator('select[name="backupHour"]').selectOption('5');
    await page.locator('input[name="backupKeep"]').fill('10');
    await page.getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '已保存' })).toBeVisible();
    const status = await (await page.request.get(`${s!.base}/api/v1/admin/backups`)).json();
    expect(status.settings).toEqual({ enabled: true, hour: 5, keep: 10 });

    await checkA11y(page, 'settings: backup');
    if (SHOTS) {
        await page.setViewportSize({ width: 1100, height: 1600 });
        const first = page.getByRole('region', { name: '完整备份' });
        await first.scrollIntoViewIfNeeded();
        const a = (await first.boundingBox())!;
        const b = (await page.getByRole('region', { name: '每日自动备份' }).boundingBox())!;
        await page.screenshot({
            path: join(SHOTS, 'settings-backup.png'),
            clip: { x: a.x - 8, y: a.y - 8, width: a.width + 16, height: b.y + b.height - a.y + 16 },
        });
    }
});
