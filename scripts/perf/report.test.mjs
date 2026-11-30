// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 运行:node --test scripts/perf/report.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare, percentile, summarize } from './report.mjs';

test('percentile uses the nearest rank and handles small and empty inputs', () => {
    const values = [5, 1, 4, 2, 3, 6, 7, 8, 9, 10];
    assert.equal(percentile(values, 50), 5);
    assert.equal(percentile(values, 95), 10);
    assert.equal(percentile(values, 0), 1);
    assert.equal(percentile([42], 95), 42);
    assert.equal(percentile([], 50), null);
});

test('summarize gives p50, p95, max and count', () => {
    assert.deepEqual(summarize([10, 20, 30]), { p50: 20, p95: 30, max: 30, count: 3 });
    assert.deepEqual(summarize([]), { p50: 0, p95: 0, max: 0, count: 0 });
});

test('compare adds recorded values and notes only big regressions', () => {
    const baseline = {
        results: { t: { metrics: { ms: { value: 100 }, rate: { value: 1000 }, none: { value: null } } } },
    };
    const metrics = {
        ms: { value: 160, unit: 'ms' },
        rate: { value: 600, unit: 'files/s', higherIsBetter: true },
        none: { value: 5, unit: 'ms' },
        fresh: { value: 1, unit: 'ms' },
    };
    const out = compare('t', metrics, baseline);
    assert.equal(out.metrics.ms.reference, 100);
    assert.equal(out.metrics.fresh.reference, undefined);
    assert.equal(out.metrics.none.reference, undefined);
    assert.deepEqual(out.notices, ['t.ms: 160 ms (recorded 100 ms)', 't.rate: 600 files/s (recorded 1000 files/s)']);
    assert.deepEqual(compare('t', { ms: { value: 140, unit: 'ms' } }, baseline).notices, []);
    assert.deepEqual(compare('other', metrics, baseline).notices, []);
});
