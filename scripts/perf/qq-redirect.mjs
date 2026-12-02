// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 只给性能基线用的预加载脚本(node --import,ADR 0054 第 2.4 节):把发往 QQ 开放平台的 HTTP 请求改到本地假平台,
// 把网关 wss://perf-gateway.qq.com/... 改成本地的 ws://。服务器代码(包括网关只接受 wss://*.qq.com 的检查)不改。
// FATCAT_AI_PERF_QQ_URL 没设置时什么也不做。
const target = process.env.FATCAT_AI_PERF_QQ_URL;
if (target) {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (input, init) => {
        const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
        if (url.hostname === 'api.bot.qq.com') return realFetch(new URL(url.pathname + url.search, target), init);
        return realFetch(input, init);
    };
    const RealWebSocket = globalThis.WebSocket;
    const local = target.replace(/^http/, 'ws');
    globalThis.WebSocket = class extends RealWebSocket {
        constructor(url, protocols) {
            const u = new URL(String(url));
            super(u.hostname === 'perf-gateway.qq.com' ? new URL(u.pathname + u.search, local) : url, protocols);
        }
    };
}
