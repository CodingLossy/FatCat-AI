// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import { parseColor } from './state-tint.js';

// 本地高清艺术底图缓存与边缘融合绘制(零外连,加载前或测试环境下静默返回 null,调用方安全回退)。

const CACHE = new Map<string, HTMLImageElement | null>();

export function loadBackdrop(url: string): HTMLImageElement | null {
    if (typeof Image === 'undefined') return null;
    if (CACHE.has(url)) {
        const img = CACHE.get(url) ?? null;
        return img && img.complete && img.naturalWidth > 0 ? img : null;
    }
    const img = new Image();
    img.decoding = 'async';
    CACHE.set(url, img);
    img.onerror = () => CACHE.set(url, null);
    img.src = url;
    return null;
}

export interface BackdropOptions {
    /** 轻微呼吸缩放(例如 1.00–1.03)。 */
    scale?: number;
    /** 整体不透明度(知识模式下可略压暗以突出前景节点)。 */
    alpha?: number;
    /** 边缘融进的背景色(来自 CSS --bg)。 */
    bgColor: string;
    /** 垂直焦点偏移(0.5 居中,>0.5 偏下)。 */
    focusY?: number;
}

/**
 * 以 cover 方式铺满画布并在四周叠加柔和径向融合遮罩,使底图自然融进工作台底色。
 */
export function drawBackdrop(
    ctx: CanvasRenderingContext2D,
    img: HTMLImageElement,
    w: number,
    h: number,
    opts: BackdropOptions,
): void {
    const scale = opts.scale ?? 1;
    const alpha = opts.alpha ?? 1;
    const focusY = opts.focusY ?? 0.5;
    const iw = img.naturalWidth;
    const ih = img.naturalHeight;
    if (!iw || !ih) return;

    const cover = Math.max(w / iw, h / ih) * scale;
    const dw = iw * cover;
    const dh = ih * cover;
    const dx = (w - dw) * 0.5;
    const dy = (h - dh) * focusY;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, dx, dy, dw, dh);
    ctx.restore();

    // 用底色自身 0 透明度过渡,避免浅色主题下 transparent(rgba(0,0,0,0)) 产生灰暗过渡带
    const parsed = parseColor(opts.bgColor);
    const zeroBg = parsed ? `rgba(${parsed[0]},${parsed[1]},${parsed[2]},0)` : 'rgba(0,0,0,0)';

    // 柔和四周融合遮罩,消除矩形边界感
    const cx = w * 0.5;
    const cy = h * 0.5;
    const r0 = Math.min(w, h) * 0.36;
    const r1 = Math.max(w, h) * 0.68;
    const vignette = ctx.createRadialGradient(cx, cy, r0, cx, cy, r1);
    vignette.addColorStop(0, zeroBg);
    vignette.addColorStop(0.7, zeroBg);
    vignette.addColorStop(1, opts.bgColor);
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, w, h);

    // 底部轻淡渐变,保证字幕或输入框区域干净
    const bottomFade = ctx.createLinearGradient(0, h * 0.8, 0, h);
    bottomFade.addColorStop(0, zeroBg);
    bottomFade.addColorStop(1, opts.bgColor);
    ctx.fillStyle = bottomFade;
    ctx.fillRect(0, h * 0.8, w, h * 0.2);
}

/** 绘制精致八芒衍射星芒(JWST 风格)。 */
export function drawStarSpike(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    radius: number,
    color: string,
    alpha: number,
): void {
    ctx.save();
    ctx.translate(x, y);
    ctx.globalAlpha = alpha;

    // 柔光核
    const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, radius * 0.55);
    glow.addColorStop(0, color);
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.55, 0, Math.PI * 2);
    ctx.fill();

    // 主四芒 + 斜四芒
    ctx.strokeStyle = color;
    for (let i = 0; i < 4; i++) {
        const angle = (i * Math.PI) / 4;
        const len = i % 2 === 0 ? radius : radius * 0.55;
        ctx.lineWidth = i % 2 === 0 ? 1.4 : 0.9;
        ctx.beginPath();
        ctx.moveTo(-Math.cos(angle) * len, -Math.sin(angle) * len);
        ctx.lineTo(Math.cos(angle) * len, Math.sin(angle) * len);
        ctx.stroke();
    }
    ctx.restore();
}
