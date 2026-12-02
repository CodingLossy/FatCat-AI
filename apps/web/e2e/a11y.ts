// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 可访问性自动检查(ADR 0055 第 6 节):把 axe-core 注入页面,按四个影响等级计数,攒成一份报告。
// 页面的 CSP 不允许注入脚本,所以调用方的浏览器上下文要开 bypassCSP(只在测试里;生产的 CSP 不变)。
// 结构问题已修完(第 7 节 PR 3):checkA11y 默认在 critical / serious 违规时失败,moderate / minor 只报告。
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';

export type Impact = 'critical' | 'serious' | 'moderate' | 'minor';
export const IMPACTS: readonly Impact[] = ['critical', 'serious', 'moderate', 'minor'];

/** axe 返回的一条违规里我们用到的部分。 */
export interface RawViolation {
    id: string;
    impact?: string | null;
    help: string;
    nodes: { target: unknown[] }[];
}

export interface A11yViolation {
    id: string;
    impact: Impact;
    help: string;
    /** 违规的元素个数。 */
    nodes: number;
    /** 出问题的元素(CSS 选择器),最多 5 个。 */
    targets: string[];
}

export interface A11ySummary {
    label: string;
    /** 每个等级违规的规则数。 */
    counts: Record<Impact, number>;
    violations: A11yViolation[];
}

export interface CheckOptions {
    /** 出现这些等级的违规时抛错;默认 critical 与 serious。传 [] 只报告。 */
    failOn?: readonly Impact[];
}

/** WCAG 2.2 AA 及以下的规则,加上 axe 的通用最佳实践(地标、标题层级等)。 */
export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

export const REPORT_PATH = join(dirname(fileURLToPath(import.meta.url)), '../test-results/a11y-report.json');

const asImpact = (value: string | null | undefined): Impact =>
    (IMPACTS as readonly string[]).includes(value ?? '') ? (value as Impact) : 'minor';

/** 把一页的 axe 结果整理成按等级计数的摘要;没有或不认识的 impact 算作 minor。 */
export function summarize(label: string, raw: readonly RawViolation[]): A11ySummary {
    const counts: Record<Impact, number> = { critical: 0, serious: 0, moderate: 0, minor: 0 };
    const violations = raw.map((v) => {
        const impact = asImpact(v.impact);
        counts[impact] += 1;
        return {
            id: v.id,
            impact,
            help: v.help,
            nodes: v.nodes.length,
            targets: v.nodes.slice(0, 5).map((n) => n.target.map(String).join(' ')),
        };
    });
    return { label, counts, violations };
}

/** 每页一行的 Markdown 表,顺序和输入一致。 */
export function reportTable(summaries: readonly A11ySummary[]): string {
    const lines = ['| Page | critical | serious | moderate | minor | Rules |', '| --- | --- | --- | --- | --- | --- |'];
    for (const s of summaries) {
        const rules = s.violations.map((v) => `\`${v.id}\``).join(', ') || '-';
        lines.push(`| ${s.label.replaceAll('|', '\\|')} | ${IMPACTS.map((i) => s.counts[i]).join(' | ')} | ${rules} |`);
    }
    return lines.join('\n');
}

/** checkA11y 默认让用例失败的等级(ADR 0055 第 1 节第 3 条)。 */
export const DEFAULT_FAIL_ON: readonly Impact[] = ['critical', 'serious'];

/** failOn 里的等级出现违规时抛错,错误信息里列出违规的规则 id。 */
export function assertA11y(summary: A11ySummary, failOn: readonly Impact[] = []): void {
    const failing = summary.violations.filter((v) => failOn.includes(v.impact));
    if (failing.length === 0) return;
    const list = failing.map((v) => `${v.id} (${v.impact}, ${v.nodes} nodes)`).join(', ');
    throw new Error(`accessibility violations on "${summary.label}": ${list}`);
}

const collected: A11ySummary[] = [];
let axeSource: string | undefined;

/** 检查当前页面:结果记进报告,按 failOn 决定是否失败,返回这一页的摘要。 */
export async function checkA11y(page: Page, label: string, options: CheckOptions = {}): Promise<A11ySummary> {
    axeSource ??= readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
    if (!(await page.evaluate(() => 'axe' in window))) await page.addScriptTag({ content: axeSource });
    const raw = await page.evaluate(async (tags) => {
        type Axe = { run: (ctx: Document, opts: object) => Promise<{ violations: RawViolation[] }> };
        const axe = (window as unknown as { axe: Axe }).axe;
        const out = await axe.run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] });
        return out.violations.map((v) => ({
            id: v.id,
            impact: v.impact ?? null,
            help: v.help,
            nodes: v.nodes.map((n) => ({ target: n.target.map(String) })),
        }));
    }, AXE_TAGS);
    const summary = summarize(label, raw);
    collected.push(summary);
    assertA11y(summary, options.failOn ?? DEFAULT_FAIL_ON);
    return summary;
}

/** 写出这次运行攒下的全部结果(JSON),CI 里同时往 job summary 追加表格。返回全部摘要。 */
export function writeA11yReport(path: string = REPORT_PATH): A11ySummary[] {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(collected, null, 2)}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) {
        const heading = '## Accessibility (axe-core)\n\nViolated rules per page, by impact.\n\n';
        appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${heading}${reportTable(collected)}\n\n`);
    }
    return [...collected];
}
