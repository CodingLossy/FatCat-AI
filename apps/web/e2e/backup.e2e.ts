// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 设置 → 系统 → 备份(ADR 0056 第 2、5 节):管理员立即备份,列表里出现;改每日自动备份的时间和份数;无障碍检查。
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { checkA11y } from './a11y.js';
import { callApi, type E2eServer, signUp, startE2eServer, stopE2eServer } from './server.js';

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

test('备份与迁移:立即备份、改每日设置、导出配置、导入配置', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 900 });
    await signUp(page, s!);
    await page.getByRole('link', { name: '设置', exact: true }).click();
    await page.getByRole('tab', { name: /系统/ }).click();
    await page.getByRole('button', { name: '备份与迁移', exact: true }).click();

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

    // 配置导出导入(ADR 0056 第 4 节)
    await page.setViewportSize({ width: 1100, height: 1400 });
    expect(
        await callApi(page, 'POST', '/api/v1/models', {
            label: 'DeepSeek',
            kind: 'openai-compatible',
            baseURL: 'https://api.deepseek.com/v1',
            apiKeyRef: 'env:DEEPSEEK_API_KEY',
            model: 'deepseek-chat',
            purpose: ['chat'],
        }),
    ).toBe(201);
    const exportCard = page.getByRole('region', { name: '导出配置' });
    const downloading = page.waitForEvent('download');
    await exportCard.getByRole('button', { name: '导出配置' }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/^fatcat-ai-config-\d{4}-\d{2}-\d{2}\.json$/);
    const file = join(s!.dir, 'config.json');
    await download.saveAs(file);
    const config = JSON.parse(readFileSync(file, 'utf8')) as {
        format: string;
        settings: { theme: string };
        agents: object[];
    };
    expect(config.format).toBe('fatcat-ai-config');
    await expect(exportCard.getByRole('status')).toHaveText('已下载配置文件。');

    // 改一下文件里的主题,加一个新代理,再导入
    config.settings.theme = 'cat';
    config.agents.push({
        name: '写作助手',
        systemPrompt: '写得简洁。',
        modelProfile: 'DeepSeek',
        toolSet: ['memory.search'],
    });
    writeFileSync(file, JSON.stringify(config));
    const importCard = page.getByRole('region', { name: '导入配置' });
    await importCard.locator('input[name="configFile"]').setInputFiles(file);
    const preview = importCard.getByTestId('config-preview');
    // 设置默认跳过,要选覆盖才会替换
    await expect(preview.locator('[data-item="settings:settings"]')).toContainText('默认跳过');
    await importCard.getByLabel('界面语言、主题、时区、语音等偏好 怎么处理').selectOption('overwrite');
    await expect(preview.locator('[data-item="modelProfiles:DeepSeek"]')).toContainText('同名已存在');
    await expect(preview.locator('[data-item="agents:写作助手"]')).toContainText('新增');
    await checkA11y(page, 'settings: config import preview');
    if (SHOTS) await importCard.screenshot({ path: join(SHOTS, 'settings-config-import.png') });
    await importCard.getByRole('button', { name: /导入 \d+ 项/ }).click();
    await expect(importCard.getByRole('status')).toHaveText(/已导入 \d+ 项。/);
    const settings = await (await page.request.get(`${s!.base}/api/v1/settings`)).json();
    expect(settings.theme).toBe('cat');
    const agents = (await (await page.request.get(`${s!.base}/api/v1/agents`)).json()) as { items: { name: string }[] };
    expect(agents.items.map((a) => a.name)).toContain('写作助手');
});
