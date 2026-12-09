// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

const STEPS: readonly [Intl.RelativeTimeFormatUnit, number][] = [
    ['second', 60],
    ['minute', 60],
    ['hour', 24],
    ['day', 30],
];

/**
 * 「3 分钟前」「昨天」这样的相对时间;30 天以前的写日期。完整时间放在 <time> 的 title 里。
 * now 可传入,方便测试。
 */
export function relativeTime(iso: string, locale: string, now: number = Date.now()): string {
    const then = new Date(iso).getTime();
    if (Number.isNaN(then)) return '';
    let value = (then - now) / 1000;
    const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
    for (const [unit, size] of STEPS) {
        if (Math.abs(value) < size) return format.format(Math.round(value), unit);
        value /= size;
    }
    return new Date(then).toLocaleDateString(locale);
}
