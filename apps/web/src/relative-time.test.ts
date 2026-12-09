// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import { describe, expect, it } from 'vitest';
import { relativeTime } from './relative-time.js';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

describe('relativeTime', () => {
    it('按分钟、小时、天递进', () => {
        expect(relativeTime(ago(5 * 60), 'en', NOW)).toBe('5 minutes ago');
        expect(relativeTime(ago(2 * 3600), 'en', NOW)).toBe('2 hours ago');
        expect(relativeTime(ago(26 * 3600), 'en', NOW)).toBe('yesterday');
        expect(relativeTime(ago(2 * 3600), 'zh-CN', NOW)).toBe('2小时前');
    });

    it('30 天以前写日期,坏时间返回空串', () => {
        expect(relativeTime(ago(40 * 86400), 'en', NOW)).toBe(
            new Date(NOW - 40 * 86400 * 1000).toLocaleDateString('en'),
        );
        expect(relativeTime('not a date', 'en', NOW)).toBe('');
    });
});
