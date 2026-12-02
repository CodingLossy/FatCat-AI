// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 屏幕阅读器与视觉(ADR 0055 第 4、5 节):统一播报区只在回复写完后读一次、需要审批时读一次;
// 消息列表是 role="log";登录失败时焦点到出错的字段并连上错误说明;减少动态效果时动画停下;
// 320 px 宽(相当于 1280 px 宽屏放大到 400%)时不出现横向滚动。
import { expect, type Page, test } from '@playwright/test';
import {
    APPROVAL_PROMPT,
    type E2eServer,
    PASSWORD,
    signUp,
    startE2eServer,
    stopE2eServer,
    useFakeModel,
} from './server.js';

let s: E2eServer | undefined;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
    s = await startE2eServer();
});

test.afterAll(async () => {
    await stopE2eServer(s);
});

/** 在页面加载前装一个观察器,把播报区每次写入的非空文字记下来。 */
async function recordAnnouncements(page: Page) {
    await page.addInitScript(() => {
        const heard: string[] = [];
        (window as unknown as { __heard: string[] }).__heard = heard;
        new MutationObserver(() => {
            const text = document.querySelector('[data-testid="announcer"]')?.textContent ?? '';
            if (text && heard[heard.length - 1] !== text) heard.push(text);
        }).observe(document, { subtree: true, childList: true, characterData: true });
    });
}

const heard = (page: Page) => page.evaluate(() => (window as unknown as { __heard: string[] }).__heard);

test('播报区:回复写完读一次,需要审批读一次;消息列表是 log', async ({ page }) => {
    test.setTimeout(90_000);
    await recordAnnouncements(page);
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.goto(s!.base);
    await signUp(page, s!);
    await useFakeModel(page, s!);
    await page.goto(s!.base);

    // 页面上只有一个 aria-live 区域,就是播报区
    const announcer = page.getByTestId('announcer');
    await expect(announcer).toHaveAttribute('aria-live', 'polite');
    await expect(page.locator('[aria-live]')).toHaveCount(1);

    const composer = page.getByRole('textbox', { name: /输入消息/ });
    await composer.fill('你好');
    await composer.press('Enter');
    await expect(page.locator('.message.assistant[data-status="complete"]')).toHaveCount(1);
    await expect(announcer).toHaveText('这是第 1 轮的回复。');
    // 流式输出期间没有播报半句话:整段只读了这一次
    expect(await heard(page)).toEqual(['这是第 1 轮的回复。']);
    await expect(page.getByRole('log', { name: '对话消息' })).toBeVisible();

    await composer.fill(`打开项目,${APPROVAL_PROMPT}`);
    await composer.press('Enter');
    await expect(page.getByRole('button', { name: '批准' })).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => heard(page)).toContainEqual(expect.stringMatching(/^需要审批:/));
    await page.getByRole('button', { name: '批准' }).click();
    await expect(announcer).toHaveText('测试跑完了。', { timeout: 20_000 });
    const all = await heard(page);
    expect(all.filter((x) => x.startsWith('需要审批:'))).toHaveLength(1);
});

test('登录失败:焦点到密码框,错误说明用 aria-describedby 连上', async ({ page }) => {
    await page.goto(s!.base);
    await page.getByLabel('用户名').fill('owner');
    const password = page.getByLabel('密码', { exact: true });
    await password.fill(`${PASSWORD}-wrong`);
    await page.getByLabel('用户名').focus();
    await page.keyboard.press('Enter');
    await expect(password).toBeFocused();
    await expect(password).toHaveAttribute('aria-invalid', 'true');
    const id = await password.getAttribute('aria-describedby');
    expect(id).toBeTruthy();
    await expect(page.locator(`[id="${id}"]`)).toHaveClass(/error/);
    await expect(page.locator(`[id="${id}"]`)).not.toBeEmpty();
});

test('减少动态效果:动画和过渡几乎立即结束', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(s!.base);
    await page.getByLabel('用户名').fill('owner');
    await page.getByLabel('密码', { exact: true }).fill(PASSWORD);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('link', { name: '新对话' })).toBeVisible();
    const longest = await page.evaluate(() => {
        let max = 0;
        for (const el of document.querySelectorAll('*')) {
            const style = getComputedStyle(el);
            for (const value of [style.animationDuration, style.transitionDuration]) {
                for (const part of value.split(',')) max = Math.max(max, parseFloat(part) || 0);
            }
        }
        return max;
    });
    // 0.01ms 在计算样式里是 1e-5s
    expect(longest).toBeLessThan(0.001);
});

for (const width of [320, 640]) {
    test(`${width} px 宽时没有横向滚动`, async ({ page }) => {
        await page.setViewportSize({ width, height: 720 });
        await page.goto(s!.base);
        await page.getByLabel('用户名').fill('owner');
        await page.getByLabel('密码', { exact: true }).fill(PASSWORD);
        await page.keyboard.press('Enter');
        await expect(page.locator('#main')).toBeVisible();
        for (const path of ['/', '/settings', '/memory', '/items', '/mail', '/tasks', '/audit']) {
            await page.goto(s!.base + path);
            await page.waitForLoadState('networkidle');
            const overflow = await page.evaluate(
                () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
            );
            expect(overflow, `${path} at ${width}px`).toBeLessThanOrEqual(0);
        }
    });
}
