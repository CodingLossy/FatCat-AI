// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

/**
 * 聆听态(listening / heard)的平静节奏:慢呼吸 + 强阻尼的麦克风电平。
 * 人声起伏时画面要像缓慢起伏的水面,不能跟着每个音节抖。
 */

/** 聆听态的呼吸周期(秒),落在 3.2–4.2s 的平静呼吸区间。 */
export const CALM_BREATH_SEC = 3.6;
/** 呼吸时透明度最多偏离 ±0.12。 */
export const CALM_ALPHA_SWING = 0.12;
/** 呼吸加电平之后的缩放上限:1.00–1.025。 */
export const CALM_SCALE_MAX = 1.025;

/** 电平上升 / 回落的平滑系数(按 60fps 一帧计),以及底噪死区。 */
export const LEVEL_RISE = 0.12;
export const LEVEL_FALL = 0.05;
export const LEVEL_FLOOR = 0.06;

const FRAME_MS = 1000 / 60;

/** 是否按平静节奏画:聆听和「检测到人声」。 */
export function isCalm(state: string): boolean {
    return state === 'listening' || state === 'heard';
}

/**
 * 低通平滑一帧的电平:死区以下当 0,死区以上重新映射到 0–1;上升慢、回落更慢。
 * dtMs 是这一帧与上一帧的间隔,系数按 60fps 换算,帧率变化时手感不变。
 */
export function calmLevel(prev: number, raw: number | null, dtMs: number = FRAME_MS): number {
    const v = Math.min(1, Math.max(0, raw ?? 0));
    const target = v <= LEVEL_FLOOR ? 0 : (v - LEVEL_FLOOR) / (1 - LEVEL_FLOOR);
    const base = target > prev ? LEVEL_RISE : LEVEL_FALL;
    const frames = Math.min(6, Math.max(0, dtMs) / FRAME_MS);
    const k = 1 - (1 - base) ** frames;
    return prev + (target - prev) * k;
}

/** 呼吸相位,-1 到 1 的正弦,周期 CALM_BREATH_SEC。 */
export function breath(tSec: number, offset = 0): number {
    return Math.sin(((tSec + offset) / CALM_BREATH_SEC) * Math.PI * 2);
}

/** 聆听态的缩放:基础呼吸加一点电平,始终落在 1.00–CALM_SCALE_MAX。 */
export function calmScale(tSec: number, level: number): number {
    const room = CALM_SCALE_MAX - 1;
    const lv = Math.min(1, Math.max(0, level));
    // 呼吸占 0–0.4 份,电平占剩下 0–0.6 份
    return 1 + room * (0.2 * (1 + breath(tSec)) + 0.6 * lv);
}

/** 聆听态的透明度:以 base 为中心,随呼吸最多偏 ±CALM_ALPHA_SWING。 */
export function calmAlpha(base: number, tSec: number, offset = 0): number {
    return Math.min(1, Math.max(0, base + CALM_ALPHA_SWING * breath(tSec, offset)));
}

/** 慢节拍的扩散环进度(0–1),一个呼吸周期走完一圈。 */
export function calmWave(tSec: number, offset = 0): number {
    const x = (tSec / CALM_BREATH_SEC + offset) % 1;
    return x < 0 ? x + 1 : x;
}
