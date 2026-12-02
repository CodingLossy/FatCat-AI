// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 统一的状态播报区(ADR 0055 第 4 节):整个页面只有一个视觉隐藏的 aria-live="polite" 区域,
// 回复写完后读一次、运行失败读摘要、需要审批 / 已排队 / 已保存都从这里播报,避免几段同时读。
import { useEffect, useState } from 'react';

/** 一次播报最多读这么多字;更长的回复截断,完整内容在消息列表(role="log")里按需浏览。 */
export const ANNOUNCE_MAX = 1500;

type Listener = (text: string) => void;
const listeners = new Set<Listener>();

/** 把空白压成一个空格;太长的截断并加省略号;空字符串返回 null。 */
export function announceText(text: string, max = ANNOUNCE_MAX): string | null {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return null;
    return clean.length > max ? `${clean.slice(0, max).trimEnd()}…` : clean;
}

/** 在播报区读一段话(没有挂载播报区时什么也不做)。 */
export function announce(text: string): void {
    const clean = announceText(text);
    if (clean === null) return;
    for (const listener of listeners) listener(clean);
}

/** 订阅播报;返回取消订阅的函数。 */
export function onAnnounce(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** 两次播报之间先清空再写入,同一句话连续出现也会再读一次。 */
const REWRITE_MS = 50;

/** 播报区本身;App 里渲染一次。 */
export function Announcer() {
    const [text, setText] = useState('');
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const off = onAnnounce((next) => {
            clearTimeout(timer);
            setText('');
            timer = setTimeout(() => setText(next), REWRITE_MS);
        });
        return () => {
            clearTimeout(timer);
            off();
        };
    }, []);
    return (
        <div className="visually-hidden" aria-live="polite" aria-atomic="true" data-testid="announcer">
            {text}
        </div>
    );
}
