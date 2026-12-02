// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import type { Migration } from '../migrate.js';

/**
 * 长会话每轮组装上下文时要排除被重新生成替代的助手消息(有子消息以它为 parent_message_id),
 * 这个查询原来没有索引、每次全表扫描(ADR 0054 第 7 节 PR 6)。只加一个部分索引,不改数据。
 */
export const migration0027: Migration = {
    id: 27,
    name: 'message_parent_index',
    sql: /* sql */ `
CREATE INDEX idx_messages_parent ON messages(parent_message_id) WHERE parent_message_id IS NOT NULL;
`,
};
