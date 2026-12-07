// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '../../..');
const COLOR_LITERAL = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/;

/** 去掉 CSS 注释,避免文档里的示例色值被当成硬编码。 */
const stripComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

describe('design tokens', () => {
    it('tokens.css 之外的样式表不写颜色字面量(强调色规则:只用语义 token)', () => {
        const dir = join(repo, 'apps/web/src');
        const offenders: string[] = [];
        for (const name of readdirSync(dir).filter((f) => f.endsWith('.css'))) {
            stripComments(readFileSync(join(dir, name), 'utf8'))
                .split('\n')
                .forEach((line, i) => {
                    if (COLOR_LITERAL.test(line)) offenders.push(`${name}:${i + 1}: ${line.trim()}`);
                });
        }
        expect(offenders).toEqual([]);
    });

    it('科技是默认主题(:root),并包含标深 / 标浅与完整主题引擎 token', () => {
        const css = stripComments(readFileSync(join(here, 'tokens.css'), 'utf8'));
        expect(css).toMatch(/--bg:\s*var\(--fc-black\)/);
        expect(css).toContain(":root[data-theme='dark']");
        expect(css).toContain(":root[data-theme='light']");
        for (const name of [
            '--sidebar',
            '--surface',
            '--surface-2',
            '--surface-hover',
            '--fg-2',
            '--topbar-bg',
            '--code-bg',
            '--radius-control',
            '--border-width',
            '--shadow-panel',
            '--font-numeric',
            '--texture',
            '--glow-color',
            '--switch-radius',
            '--slider-thumb-radius',
            '--segment-radius',
            '--select-radius',
            '--hero-star-b',
        ]) {
            expect(css).toContain(`${name}:`);
        }
    });

    it('工作台设计原型的字号 / 尺寸 token 与强调色状态 token 存在,且字号下限为 13px', () => {
        const css = stripComments(readFileSync(join(here, 'tokens.css'), 'utf8'));
        expect(css).toMatch(/--text-label:\s*13px/);
        expect(css).toMatch(/--text-small:\s*var\(--text-label\)/);
        expect(css).toMatch(/--text-read:\s*15px/);
        for (const name of [
            '--line-read',
            '--row-h',
            '--hit',
            '--top-h',
            '--accent-hover',
            '--accent-active',
            '--warn-bg',
        ]) {
            expect(css).toContain(`${name}:`);
        }
    });

    it('表面色阶不使用原稿笔误 #121512,且旧变量 --panel 映射到 --surface', () => {
        const css = stripComments(readFileSync(join(here, 'tokens.css'), 'utf8'));
        expect(css).not.toMatch(/#121512/);
        expect(css).toMatch(/--panel:\s*var\(--surface\)/);
    });

    it('键盘焦点外圈(--focus-outline = 强调色)在每套主题的背景与各层表面上都 ≥ 3:1(ADR 0055 第 3 节)', () => {
        const css = stripComments(readFileSync(join(here, 'tokens.css'), 'utf8'));
        const block = (selector: string) => {
            const start = css.indexOf(selector);
            return css.slice(start, css.indexOf('\n}', start));
        };
        const root = block(':root {');
        const palette = Object.fromEntries(
            [...root.matchAll(/(--fc-[\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1], m[2]]),
        );
        const KEYS = ['--accent', '--bg', '--sidebar', '--surface', '--surface-2', '--surface-hover'];
        const read = (text: string) => {
            const out: Record<string, string> = {};
            for (const [, key, value] of text.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
                if (!KEYS.includes(key!)) continue;
                const ref = /^var\((--fc-[\w-]+)\)$/.exec(value!.trim());
                out[key!] = ref ? palette[ref[1]!]! : value!.trim();
            }
            return out;
        };
        const luminance = (hex: string) => {
            const [r, g, b] = [1, 3, 5].map((i) => {
                const c = parseInt(hex.slice(i, i + 2), 16) / 255;
                return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        const ratio = (a: string, b: string) => {
            const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
            return (hi! + 0.05) / (lo! + 0.05);
        };
        expect(root).toContain('--focus-outline: var(--accent)');
        const base = read(root);
        const lowest: Record<string, number> = {};
        for (const theme of ['tech', 'dark', 'light', 'nature', 'cat']) {
            const colors = { ...base, ...(theme === 'tech' ? {} : read(block(`:root[data-theme='${theme}']`))) };
            const accent = colors['--accent']!;
            expect(accent, theme).toMatch(/^#[0-9a-fA-F]{6}$/);
            lowest[theme] = Math.min(...KEYS.slice(1).map((key) => ratio(accent, colors[key]!)));
        }
        for (const [theme, value] of Object.entries(lowest)) expect(value, theme).toBeGreaterThanOrEqual(3);
    });
});
