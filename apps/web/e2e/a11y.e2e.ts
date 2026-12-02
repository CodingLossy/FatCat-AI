// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 可访问性自动检查(ADR 0055 第 6 节、第 7 节 PR 2):用 axe 走一遍 ADR 第 0 节的每一页(亮色桌面),
// 首页和设置页的暗色与 390×844 窄屏,再加上有内容的状态:3 轮对话的会话、待处理的审批卡、
// 打开的命令面板、设置页的每个标签。critical / serious 违规让用例失败,moderate / minor 只报告;
// 报告(失败时也写)在 test-results/a11y-report.json。
import { expect, type Page, test } from '@playwright/test';
import { type A11ySummary, checkA11y, IMPACTS, reportTable, writeA11yReport } from './a11y.js';
import { DEFAULT_THEME, THEME_IDS } from '@fatcat-ai/ui/theme-ids';
import {
    APPROVAL_PROMPT,
    callApi,
    type E2eServer,
    signUp,
    startE2eServer,
    stopE2eServer,
    useFakeModel,
} from './server.js';

/** ADR 0055 第 0 节摸底的页面。 */
const PAGES = [
    '/',
    '/settings',
    '/memory',
    '/items',
    '/knowledge',
    '/mail',
    '/tasks',
    '/plugins',
    '/agents',
    '/audit',
    '/session-map',
];

let s: E2eServer | undefined;

test.beforeAll(async () => {
    s = await startE2eServer();
});

test.afterAll(async () => {
    const all: A11ySummary[] = writeA11yReport();
    console.log(`a11y: ${all.length} pages checked\n${reportTable(all)}`);
    for (const impact of IMPACTS) {
        const ids = new Set(all.flatMap((p) => p.violations.filter((v) => v.impact === impact).map((v) => v.id)));
        console.log(`${impact}: ${[...ids].join(', ') || 'none'}`);
    }
    await stopE2eServer(s);
});

// 注入 axe 需要绕过页面的 CSP(script-src 'self');只在这个文件里开。
test.use({ bypassCSP: true });

/** 打开一页,等请求停下来后检查。 */
async function visit(page: Page, path: string, label: string) {
    await page.goto(s!.base + path);
    await expect(page.locator('#root')).not.toBeEmpty();
    await page.waitForLoadState('networkidle');
    // 每页恰好一个 main 和一个一级标题(ADR 0055 第 2 节)
    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    await checkA11y(page, label);
}

test('每一页与有内容的状态都没有 critical / serious 违规', async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1280, height: 820 });

    await page.goto(s!.base);
    await expect(page.getByRole('heading', { name: '创建主人账户' })).toBeVisible();
    await checkA11y(page, 'sign-up');
    await signUp(page, s!);
    await useFakeModel(page, s!);

    // 跳到主要内容:第一个 Tab 落在跳转链接上,回车后焦点在 main
    // (首页会自动聚焦输入框,所以先让焦点回到文档开头)
    await page.goto(s!.base);
    await expect(page.getByRole('textbox', { name: /输入消息/ })).toBeVisible();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: '跳到主要内容' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main')).toBeFocused();

    // 每一页,亮色桌面
    for (const path of PAGES) await visit(page, path, `light ${path}`);

    // 首页和设置:暗色、窄屏
    await page.emulateMedia({ colorScheme: 'dark' });
    for (const path of ['/', '/settings']) await visit(page, path, `dark ${path}`);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ['/', '/settings']) await visit(page, path, `narrow ${path}`);
    await page.setViewportSize({ width: 1280, height: 820 });

    // 五套主题各查一遍首页和设置(对比度复查,ADR 0055 第 5 节;#175 起主题存在设置里)
    for (const theme of THEME_IDS) {
        expect(await callApi(page, 'PUT', '/api/v1/settings', { theme })).toBe(200);
        for (const path of ['/', '/settings']) {
            await page.goto(s!.base + path);
            await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
            await visit(page, path, `theme ${theme} ${path}`);
        }
    }
    expect(await callApi(page, 'PUT', '/api/v1/settings', { theme: DEFAULT_THEME })).toBe(200);

    // 设置页的每个标签
    await page.goto(`${s!.base}/settings`);
    const tabs = page.getByRole('tab');
    await expect(tabs.first()).toBeVisible();
    const tabCount = await tabs.count();
    expect(tabCount).toBeGreaterThan(1);
    for (let i = 0; i < tabCount; i++) {
        const tab = tabs.nth(i);
        const name = (await tab.textContent())?.trim() || String(i + 1);
        await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await page.waitForLoadState('networkidle');
        await checkA11y(page, `settings tab: ${name}`);
    }

    // 3 轮对话的会话
    await page.goto(s!.base);
    const composer = page.getByRole('textbox', { name: /输入消息/ });
    for (let turn = 1; turn <= 3; turn++) {
        await composer.fill(`第 ${turn} 个问题`);
        await composer.press('Enter');
        await expect(page.locator('.message.assistant[data-status="complete"]')).toHaveCount(turn);
    }
    await expect(page.locator('.message.assistant').last()).toContainText('第 3 轮');
    await checkA11y(page, 'session with 3 turns');

    // 待处理的审批卡
    await page.getByRole('link', { name: '新对话' }).click();
    await composer.fill(`打开项目,${APPROVAL_PROMPT}`);
    await composer.press('Enter');
    const deny = page.getByRole('button', { name: '拒绝' });
    await expect(deny).toBeVisible({ timeout: 20_000 });
    await checkA11y(page, 'pending approval');
    await deny.click();
    await expect(deny).toHaveCount(0);

    // 打开的命令面板
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('combobox', { name: /搜索文件/ })).toBeFocused();
    await checkA11y(page, 'command palette open');
    await page.keyboard.press('Escape');
});
