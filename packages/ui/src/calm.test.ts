// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import { describe, expect, it } from 'vitest';
import {
    CALM_ALPHA_SWING,
    CALM_BREATH_SEC,
    CALM_SCALE_MAX,
    LEVEL_FALL,
    LEVEL_FLOOR,
    LEVEL_RISE,
    breath,
    calmAlpha,
    calmLevel,
    calmScale,
    calmWave,
    isCalm,
} from './heroes/calm.js';

describe('calm listening rhythm', () => {
    it('breathes slowly, within the 3.2–4.2s band', () => {
        expect(CALM_BREATH_SEC).toBeGreaterThanOrEqual(3.2);
        expect(CALM_BREATH_SEC).toBeLessThanOrEqual(4.2);
        expect(breath(0)).toBeCloseTo(0);
        expect(breath(CALM_BREATH_SEC / 4)).toBeCloseTo(1);
        expect(breath(CALM_BREATH_SEC)).toBeCloseTo(0);
    });

    it('keeps the scale between 1.00 and 1.025 for any breath phase and level', () => {
        for (let t = 0; t < CALM_BREATH_SEC; t += 0.1) {
            for (const lv of [0, 0.5, 1, 3]) {
                const s = calmScale(t, lv);
                expect(s).toBeGreaterThanOrEqual(1);
                expect(s).toBeLessThanOrEqual(CALM_SCALE_MAX + 1e-9);
            }
        }
    });

    it('swings opacity by at most ±0.12', () => {
        expect(CALM_ALPHA_SWING).toBeLessThanOrEqual(0.12);
        for (let t = 0; t < CALM_BREATH_SEC; t += 0.1)
            expect(Math.abs(calmAlpha(0.5, t) - 0.5)).toBeLessThanOrEqual(0.12 + 1e-9);
    });

    it('treats listening and heard as calm states only', () => {
        expect(isCalm('listening')).toBe(true);
        expect(isCalm('heard')).toBe(true);
        expect(isCalm('speaking')).toBe(false);
        expect(isCalm('thinking')).toBe(false);
    });

    it('wave progress stays in 0–1 and loops once per breath', () => {
        expect(calmWave(0)).toBe(0);
        expect(calmWave(CALM_BREATH_SEC / 2)).toBeCloseTo(0.5);
        expect(calmWave(-0.5)).toBeGreaterThanOrEqual(0);
    });
});

describe('level damping', () => {
    it('uses a 0.10–0.15 rise and a 0.04–0.06 fall coefficient', () => {
        expect(LEVEL_RISE).toBeGreaterThanOrEqual(0.1);
        expect(LEVEL_RISE).toBeLessThanOrEqual(0.15);
        expect(LEVEL_FALL).toBeGreaterThanOrEqual(0.04);
        expect(LEVEL_FALL).toBeLessThanOrEqual(0.06);
    });

    it('ignores background noise under the dead zone', () => {
        let lv = 0;
        for (let i = 0; i < 120; i++) lv = calmLevel(lv, LEVEL_FLOOR * 0.9);
        expect(lv).toBe(0);
        expect(calmLevel(0, null)).toBe(0);
    });

    it('rises slowly and falls more slowly still', () => {
        const up = calmLevel(0, 1);
        expect(up).toBeGreaterThan(0);
        expect(up).toBeLessThanOrEqual(0.15);
        const down = calmLevel(1, 0);
        expect(1 - down).toBeLessThanOrEqual(0.06);
        expect(1 - down).toBeLessThan(up);
    });

    it('smooths a jittery voice into a gentle curve', () => {
        let lv = 0;
        let maxStep = 0;
        for (let i = 0; i < 240; i++) {
            const raw = i % 2 === 0 ? 0.9 : 0.1; // worst-case flicker every frame
            const next = calmLevel(lv, raw);
            maxStep = Math.max(maxStep, Math.abs(next - lv));
            lv = next;
        }
        expect(maxStep).toBeLessThan(0.15);
    });

    it('is frame-rate independent', () => {
        let a = 0;
        for (let i = 0; i < 60; i++) a = calmLevel(a, 1, 1000 / 60);
        let b = 0;
        for (let i = 0; i < 30; i++) b = calmLevel(b, 1, 1000 / 30);
        expect(a).toBeCloseTo(b, 2);
    });
});
