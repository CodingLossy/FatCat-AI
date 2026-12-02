// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// a11y 报告的纯函数(ADR 0055 第 6 节):计数、表格、failOn。
import { describe, expect, it } from 'vitest';
import { assertA11y, DEFAULT_FAIL_ON, type RawViolation, reportTable, summarize } from './a11y.js';

const v = (id: string, impact: string | null | undefined, nodes = 1): RawViolation => ({
    id,
    impact,
    help: `${id} help`,
    nodes: Array.from({ length: nodes }, (_, i) => ({ target: [`#n${i}`] })),
});

describe('summarize', () => {
    it('按四个等级分别计数', () => {
        const s = summarize('home', [
            v('aria-allowed-attr', 'critical', 4),
            v('aria-required-children', 'critical'),
            v('color-contrast', 'serious', 3),
            v('region', 'moderate', 7),
            v('heading-order', 'moderate'),
            v('landmark-unique', 'minor'),
        ]);
        expect(s.counts).toEqual({ critical: 2, serious: 1, moderate: 2, minor: 1 });
        expect(s.violations[0]).toMatchObject({
            id: 'aria-allowed-attr',
            nodes: 4,
            targets: ['#n0', '#n1', '#n2', '#n3'],
        });
    });

    it('没有或不认识的 impact 算作 minor', () => {
        const s = summarize('x', [v('a', null), v('b', undefined), v('c', 'catastrophic')]);
        expect(s.counts).toEqual({ critical: 0, serious: 0, moderate: 0, minor: 3 });
        expect(s.violations.map((x) => x.impact)).toEqual(['minor', 'minor', 'minor']);
    });
});

describe('reportTable', () => {
    it('每页一行,顺序和输入一致', () => {
        const table = reportTable([
            summarize('light /settings', [v('heading-order', 'moderate')]),
            summarize('sign-up', []),
            summarize('light /', [v('landmark-one-main', 'moderate'), v('region', 'moderate')]),
        ]);
        const rows = table.split('\n').slice(2);
        expect(rows).toEqual([
            '| light /settings | 0 | 0 | 1 | 0 | `heading-order` |',
            '| sign-up | 0 | 0 | 0 | 0 | - |',
            '| light / | 0 | 0 | 2 | 0 | `landmark-one-main`, `region` |',
        ]);
    });
});

describe('assertA11y', () => {
    const page = summarize('settings', [v('aria-allowed-attr', 'critical', 2), v('region', 'moderate')]);

    it('failOn 为空时不抛错', () => {
        expect(() => assertA11y(page)).not.toThrow();
        expect(() => assertA11y(page, [])).not.toThrow();
    });

    it('failOn 含 critical 且有 critical 违规时抛错,错误里带违规 id', () => {
        expect(() => assertA11y(page, ['critical'])).toThrow(/aria-allowed-attr/);
        expect(() => assertA11y(page, ['critical', 'serious'])).toThrow(
            'accessibility violations on "settings": aria-allowed-attr (critical, 2 nodes)',
        );
    });

    it('failOn 的等级没有违规时不抛错', () => {
        expect(() => assertA11y(page, ['serious'])).not.toThrow();
    });

    it('checkA11y 默认在 critical 与 serious 上失败(PR 3 起)', () => {
        expect(DEFAULT_FAIL_ON).toEqual(['critical', 'serious']);
        expect(() => assertA11y(page, DEFAULT_FAIL_ON)).toThrow(/aria-allowed-attr/);
        const moderateOnly = summarize('home', [v('region', 'moderate')]);
        expect(() => assertA11y(moderateOnly, DEFAULT_FAIL_ON)).not.toThrow();
    });
});
