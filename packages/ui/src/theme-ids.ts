// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 主题标识与设置值解析(纯数据,不含 canvas);界面静态引用它,主视觉的代码按需加载。

export const THEME_IDS = ['dark', 'light', 'tech', 'nature', 'cat'] as const;
export type ThemeId = (typeof THEME_IDS)[number];
export const DEFAULT_THEME: ThemeId = 'tech';

/** 已就绪的主题:标深与标浅优先提供高可读工作台基准,科技 / 自然 / 猫咪在此基础上叠加主题质感。 */
export const THEMES: readonly { readonly id: ThemeId; readonly ready: boolean }[] = [
    { id: 'dark', ready: true },
    { id: 'light', ready: true },
    { id: 'tech', ready: true },
    { id: 'nature', ready: true },
    { id: 'cat', ready: true },
];

/**
 * 把存下来的设置值变成要用的主题:未列出的旧值(system / obsidian / nebula 等)与未知值一律回落到默认主题。
 * 只读,不改写已存的设置。
 */
export function resolveTheme(value: unknown): ThemeId {
    const found = THEMES.find((t) => t.id === value);
    return found?.ready ? found.id : DEFAULT_THEME;
}
