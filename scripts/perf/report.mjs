// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 性能基线的报告(ADR 0054 第 3 节):百分位、统一格式的 JSON、job summary 表格、与 .github/perf-baseline.json 的记录值对照。
// 只报告,不拦截(ADR 0041):超出记录值 1.5 倍时只输出 ::notice::,退出码不受影响。
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
export const BASELINE_PATH = join(root, '.github', 'perf-baseline.json');
/** 超出记录值多少倍时提示(只提示)。 */
export const NOTICE_FACTOR = 1.5;

const round1 = (n) => Math.round(n * 10) / 10;

/** 最近秩法的百分位(p 取 0–100);空数组返回 null。 */
export function percentile(values, p) {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
    return sorted[Math.min(rank, sorted.length) - 1];
}

/** 一组耗时的 P50 / P95 / 最大值,保留一位小数。 */
export function summarize(values) {
    return {
        p50: round1(percentile(values, 50) ?? 0),
        p95: round1(percentile(values, 95) ?? 0),
        max: round1(values.length ? Math.max(...values) : 0),
        count: values.length,
    };
}

/** 读记录值;文件不存在或不是合法 JSON 时返回 {}。 */
export function readBaseline(path = BASELINE_PATH) {
    try {
        return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
    } catch {
        return {};
    }
}

/**
 * 给每个指标配上记录值,超出 NOTICE_FACTOR 倍的列成提示。只比较「越小越好」的指标(耗时、内存);
 * 吞吐这类「越大越好」的指标标 higherIsBetter,低于记录值的 1 / NOTICE_FACTOR 时提示。
 */
export function compare(name, metrics, baseline) {
    const recorded = baseline.results?.[name]?.metrics ?? {};
    const notices = [];
    const out = {};
    for (const [key, m] of Object.entries(metrics)) {
        const reference = recorded[key]?.value;
        out[key] = reference === undefined || reference === null ? { ...m } : { ...m, reference };
        if (typeof reference !== 'number' || reference <= 0) continue;
        const worse = m.higherIsBetter ? m.value < reference / NOTICE_FACTOR : m.value > reference * NOTICE_FACTOR;
        if (worse) notices.push(`${name}.${key}: ${m.value} ${m.unit} (recorded ${reference} ${m.unit})`);
    }
    return { metrics: out, notices };
}

function commit() {
    try {
        return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
    } catch {
        return process.env.GITHUB_SHA?.slice(0, 7) ?? 'unknown';
    }
}

/** 打印统一格式的 JSON,写 job summary 表格,输出提示。 */
export function writeReport(name, metrics, extraNotices = []) {
    const compared = compare(name, metrics, readBaseline());
    const notices = [...extraNotices, ...compared.notices];
    const report = {
        name,
        commit: commit(),
        node: process.version,
        runner: `${process.platform}-${process.arch}`,
        metrics: compared.metrics,
        notices,
    };
    console.log(JSON.stringify(report));
    for (const n of notices) console.log(`::notice::${n} (report only, ADR 0041 / ADR 0054)`);
    if (process.env.GITHUB_STEP_SUMMARY) {
        const rows = Object.entries(compared.metrics).map(
            ([key, m]) =>
                `| ${key} | ${m.value} ${m.unit} | ${m.reference === undefined ? '-' : `${m.reference} ${m.unit}`} |`,
        );
        appendFileSync(
            process.env.GITHUB_STEP_SUMMARY,
            `### ${name}\n\n| metric | value | recorded |\n| --- | --- | --- |\n${rows.join('\n')}\n\n${notices.length} note(s), report only\n\n`,
        );
    }
    return report;
}
