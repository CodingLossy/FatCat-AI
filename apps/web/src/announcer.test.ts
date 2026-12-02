// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 统一播报区(ADR 0055 第 4 节):文字整理、截断、订阅。浏览器里的播报见 e2e/a11y-announce.e2e.ts。
import { describe, expect, it } from 'vitest';
import { announce, announceText, onAnnounce } from './announcer.js';

describe('announceText', () => {
    it('压缩空白,空内容不播报', () => {
        expect(announceText('  第一行\n\n第二行\t结束 ')).toBe('第一行 第二行 结束');
        expect(announceText(' \n ')).toBeNull();
    });

    it('太长的截断并加省略号', () => {
        expect(announceText('a'.repeat(20), 8)).toBe(`${'a'.repeat(8)}…`);
        expect(announceText('abc', 8)).toBe('abc');
    });
});

describe('announce', () => {
    it('发给所有订阅者;取消订阅后不再收到', () => {
        const heard: string[] = [];
        const off = onAnnounce((text) => heard.push(text));
        announce('需要审批:发送邮件');
        announce('   ');
        off();
        announce('已保存');
        expect(heard).toEqual(['需要审批:发送邮件']);
    });
});
