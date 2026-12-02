// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 组装上下文只读摘要之后的消息、在 SQL 里排除被替代的回复(ADR 0054 第 7 节 PR 6)。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRepositories, type ModelProfileRecord, openStorage, type Repositories } from '@fatcat-ai/storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUMMARY_PREFIX } from '../context.js';
import type { RunHost, RunManagerOptions, StartRunInput } from './common.js';
import { buildContext, memoryFor } from './context-builder.js';

let dir: string;
let close: () => void;
let repos: Repositories;
let ownerId: string;
let profile: ModelProfileRecord;

beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'fatcat-ctx-'));
    const { conn } = await openStorage({ dataDir: dir });
    close = () => conn.close();
    repos = createRepositories(conn);
    ownerId = repos.owners.create({ username: 'owner', passwordHash: 'x' }).id;
    profile = repos.modelProfiles.create(ownerId, {
        label: 'fake',
        kind: 'openai-compatible',
        baseURL: 'http://fake.test/v1',
        apiKeyRef: null,
        model: 'm',
        purpose: ['chat'],
    });
});

afterEach(() => {
    close();
    rmSync(dir, { recursive: true, force: true });
});

function hostWith(extra: Partial<RunManagerOptions> = {}): RunHost {
    return {
        options: { repos, ...extra } as RunManagerOptions,
        now: () => 0,
        emit: () => undefined,
        taskRuns: new Map(),
        approvals: new Map(),
    };
}

const add = (sessionId: string, role: 'user' | 'assistant', text: string, parentMessageId?: string) =>
    repos.messages.append(ownerId, sessionId, {
        role,
        parts: [{ type: 'text', text }],
        status: 'complete',
        ...(parentMessageId ? { parentMessageId } : {}),
    });

describe('buildContext', () => {
    it('摘要块 + 摘要之后的原文,不含被重新生成替代的回复;不再调用 listBefore / isSuperseded', async () => {
        const session = repos.sessions.create(ownerId);
        add(session.id, 'user', 'q1');
        add(session.id, 'assistant', 'a1');
        add(session.id, 'user', 'q2');
        add(session.id, 'assistant', 'a2');
        repos.summaries.add(session.id, { fromSeq: 1, toSeq: 4, summary: '前四条的摘要' });
        add(session.id, 'user', 'q3');
        const old = add(session.id, 'assistant', 'old a3');
        add(session.id, 'assistant', 'new a3', old.id);
        const current = add(session.id, 'user', 'q4');

        const listBefore = vi.spyOn(repos.messages, 'listBefore');
        const isSuperseded = vi.spyOn(repos.messages, 'isSuperseded');
        const out = await buildContext(
            hostWith(),
            ownerId,
            session.id,
            current.seq + 1,
            profile,
            AbortSignal.timeout(5000),
        );

        expect(out).toEqual([
            { role: 'system', content: `${SUMMARY_PREFIX}\n\n前四条的摘要` },
            { role: 'user', content: 'q3' },
            { role: 'assistant', content: 'new a3' },
            { role: 'user', content: 'q4' },
        ]);
        expect(listBefore).not.toHaveBeenCalled();
        expect(isSuperseded).not.toHaveBeenCalled();
    });
});

describe('memoryFor', () => {
    it('第一轮 firstTurn 为 true,第二轮为 false;不再调用 listBefore', async () => {
        const session = repos.sessions.create(ownerId);
        const seen: boolean[] = [];
        const host = hostWith({
            memoryContext: (input) => {
                seen.push(input.firstTurn);
                return Promise.resolve({ messages: [], ids: [] });
            },
        });
        const input: StartRunInput = { ownerId, sessionId: session.id, profile };
        const listBefore = vi.spyOn(repos.messages, 'listBefore');
        const turn = async (text: string) => {
            const user = add(session.id, 'user', text);
            const answer = add(session.id, 'assistant', `re: ${text}`);
            await memoryFor(
                host,
                input,
                { runId: 'r', userMessageId: user.id, assistantMessageId: answer.id, assistantSeq: answer.seq },
                AbortSignal.timeout(5000),
            );
        };
        await turn('first');
        await turn('second');
        expect(seen).toEqual([true, false]);
        expect(listBefore).not.toHaveBeenCalled();
    });
});

describe('滚动摘要(ADR 0054 第 7 节 PR 8)', () => {
    /** 一个会话:三条各 800 字的旧摘要(合计超出 8192 × 20% 的预算),摘要之后还有一问。 */
    function seedSummaries() {
        const session = repos.sessions.create(ownerId);
        for (let i = 1; i <= 6; i++) add(session.id, i % 2 ? 'user' : 'assistant', `m${i}`);
        repos.summaries.add(session.id, { fromSeq: 1, toSeq: 2, summary: '甲'.repeat(800) });
        repos.summaries.add(session.id, { fromSeq: 3, toSeq: 4, summary: '乙'.repeat(800) });
        repos.summaries.add(session.id, { fromSeq: 5, toSeq: 6, summary: '丙'.repeat(800) });
        const current = add(session.id, 'user', 'q');
        return { session, current };
    }

    it('摘要合计超出预算时再压成一条,覆盖原来的全部范围,上下文里只有这一条', async () => {
        const { session, current } = seedSummaries();
        const inputs: string[] = [];
        const host = hostWith({
            summarize: (_owner, text) => {
                inputs.push(text);
                return Promise.resolve('合并后的摘要');
            },
        });
        const out = await buildContext(host, ownerId, session.id, current.seq + 1, profile, AbortSignal.timeout(5000));
        expect(inputs).toHaveLength(1);
        expect(inputs[0]).toMatch(/^Earlier summary 1:\n甲+\n\nEarlier summary 2:\n乙+\n\nEarlier summary 3:\n丙+$/);
        expect(repos.summaries.list(session.id)).toEqual([{ fromSeq: 1, toSeq: 6, summary: '合并后的摘要' }]);
        expect(out).toEqual([
            { role: 'system', content: `${SUMMARY_PREFIX}\n\n合并后的摘要` },
            { role: 'user', content: 'q' },
        ]);
    });

    it('压缩失败时摘要不变,上下文里只发预算内最近的几条', async () => {
        const { session, current } = seedSummaries();
        const errors: unknown[] = [];
        const host = hostWith({
            summarize: () => Promise.reject(new Error('model down')),
            onError: (error) => errors.push(error),
        });
        const out = await buildContext(host, ownerId, session.id, current.seq + 1, profile, AbortSignal.timeout(5000));
        expect(errors).toHaveLength(1);
        expect(repos.summaries.list(session.id)).toHaveLength(3);
        expect(out[0]).toEqual({
            role: 'system',
            content: `${SUMMARY_PREFIX}\n\n${'乙'.repeat(800)}\n\n${'丙'.repeat(800)}`,
        });
    });

    it('没超出预算时不调用摘要模型', async () => {
        const session = repos.sessions.create(ownerId);
        add(session.id, 'user', 'm1');
        add(session.id, 'assistant', 'm2');
        repos.summaries.add(session.id, { fromSeq: 1, toSeq: 1, summary: 'short a' });
        repos.summaries.add(session.id, { fromSeq: 2, toSeq: 2, summary: 'short b' });
        const current = add(session.id, 'user', 'q');
        let calls = 0;
        const host = hostWith({
            summarize: () => {
                calls++;
                return Promise.resolve('x');
            },
        });
        const out = await buildContext(host, ownerId, session.id, current.seq + 1, profile, AbortSignal.timeout(5000));
        expect(calls).toBe(0);
        expect(out[0]).toEqual({ role: 'system', content: `${SUMMARY_PREFIX}\n\nshort a\n\nshort b` });
    });
});
