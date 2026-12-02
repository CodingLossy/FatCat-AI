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
