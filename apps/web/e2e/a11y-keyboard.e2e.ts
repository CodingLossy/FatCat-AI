// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 只用键盘走完主要流程(ADR 0055 第 6 节):登录 → 新对话 → 发消息 → 用快捷键跳到审批并批准 →
// 切到设置的另一个标签 → 打开命令面板、Tab 留在面板里、Esc 关闭后焦点回到原处。每一步断言焦点在哪里。
// 只有准备假模型(配置档、编码项目)走公开 API,不算界面流程。
import { expect, type Page, test } from '@playwright/test';
import { APPROVAL_PROMPT, type E2eServer, PASSWORD, startE2eServer, stopE2eServer, useFakeModel } from './server.js';

let s: E2eServer | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
    s = await startE2eServer();
});

test.afterAll(async () => {
    await stopE2eServer(s);
});

/** 按 Tab 直到 match 的元素获得焦点(最多 max 次);返回按了几次。 */
async function tabTo(page: Page, match: ReturnType<Page['locator']>, max = 40): Promise<number> {
    for (let i = 1; i <= max; i++) {
        await page.keyboard.press('Tab');
        if (await match.evaluate((el) => el === document.activeElement).catch(() => false)) return i;
    }
    throw new Error(`Tab did not reach the element within ${max} presses`);
}

test('只用键盘:登录、发消息、批准审批、切设置标签、命令面板', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 820 });

    // 登录(首次启动:创建主人账户):Tab 到用户名
    await page.goto(s!.base);
    await expect(page.getByRole('heading', { name: '创建主人账户' })).toBeVisible();
    await tabTo(page, page.getByLabel('用户名'));
    await page.keyboard.type('owner');
    await tabTo(page, page.getByLabel('密码', { exact: true }));
    await page.keyboard.type(PASSWORD);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('link', { name: '新对话' })).toBeVisible();
    await useFakeModel(page, s!);

    // 新对话:Tab 走到输入框,发一条消息
    const composer = page.getByRole('textbox', { name: /输入消息/ });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await tabTo(page, composer);
    await page.keyboard.type('你好');
    await page.keyboard.press('Enter');
    await expect(page.locator('.message.assistant[data-status="complete"]')).toHaveCount(1);
    await expect(composer).toBeFocused();

    // 需要审批:新卡片不抢焦点;Alt+Shift+A 跳到「批准」,回车批准
    await page.keyboard.type(`打开项目,${APPROVAL_PROMPT}`);
    await page.keyboard.press('Enter');
    const approve = page.getByRole('button', { name: '批准' });
    await expect(approve).toBeVisible({ timeout: 20_000 });
    await expect(composer).toBeFocused();
    await page.keyboard.press('Alt+Shift+A');
    await expect(approve).toBeFocused();
    // 统一的焦点外圈:实线,不是浏览器默认的 auto,也没被别的规则清掉
    await expect(approve).toHaveCSS('outline-style', 'solid');
    await expect(approve).toHaveCSS('outline-width', '2px');
    await page.keyboard.press('Enter');
    await expect(page.locator('.message.assistant').last()).toContainText('测试跑完了', { timeout: 20_000 });

    // 命令面板去设置:Ctrl+K,输入,回车
    await page.keyboard.press('Control+k');
    const search = page.getByRole('combobox', { name: /搜索文件/ });
    await expect(search).toBeFocused();
    await page.keyboard.type('设置');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/settings$/);

    // 设置:Tab 到当前标签,方向键切到下一个
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const selected = page.getByRole('tab', { selected: true });
    await tabTo(page, selected);
    const before = (await selected.textContent())?.trim();
    await page.keyboard.press('ArrowDown');
    const next = page.getByRole('tab', { selected: true });
    await expect(next).toBeFocused();
    expect((await next.textContent())?.trim()).not.toBe(before);

    // 命令面板是模态的:Tab 留在面板里;Esc 关闭,焦点回到打开前的标签
    await page.keyboard.press('Control+k');
    await expect(search).toBeFocused();
    await expect(page.getByRole('dialog', { name: /搜索文件/ })).toHaveAttribute('aria-modal', 'true');
    await page.keyboard.press('Tab');
    await expect(search).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(search).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(search).toHaveCount(0);
    await expect(next).toBeFocused();
});

test('模型菜单:方向键移动,Esc 关闭后焦点回到按钮', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.goto(s!.base);
    // 第一个用例已经建好账户:这里登录
    await page.getByLabel('用户名').fill('owner');
    await page.getByLabel('密码', { exact: true }).fill(PASSWORD);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('link', { name: '新对话' })).toBeVisible();

    const pill = page.locator('.wb-pill');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await tabTo(page, pill);
    await page.keyboard.press('Enter');
    const menu = page.getByRole('listbox', { name: '模型' });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('option').first()).toBeFocused();
    await page.keyboard.press('End');
    await expect(menu.getByRole('option').last()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(pill).toBeFocused();
});

test('主题菜单:Esc 关闭后焦点回到按钮', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.goto(s!.base);
    await page.getByLabel('用户名').fill('owner');
    await page.getByLabel('密码', { exact: true }).fill(PASSWORD);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('link', { name: '新对话' })).toBeVisible();

    const button = page.getByTestId('topbar-theme-btn');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await tabTo(page, button);
    await page.keyboard.press('Enter');
    const menu = page.getByRole('listbox', { name: '主题' });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('option').first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('option').nth(1)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(button).toBeFocused();
    await expect(button).toHaveAttribute('aria-expanded', 'false');
});
