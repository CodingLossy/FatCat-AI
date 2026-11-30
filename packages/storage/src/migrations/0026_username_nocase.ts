// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import type { Migration } from '../migrate.js';

/**
 * 用户名不区分大小写(ADR 0053 第 15 节,X 在 #146 的跟进):`owner` 与 `OWNER` 不能再并存。
 * 用户名只允许 ASCII 字母、数字和 `_.-`,NOCASE 正好覆盖。只加一个唯一索引,不改已有的用户名(显示时保留原来的大小写)。
 * 已有只差大小写的账户时拒绝升级并列出它们,什么都不改;用 `auth rename-user` 改名后再启动。
 */
export const migration0026: Migration = {
    id: 26,
    name: 'username_nocase',
    before(sqlite) {
        const clashes = sqlite
            .prepare<[], { names: string }>(
                `SELECT group_concat('"' || username || '"', ', ') AS names FROM
                   (SELECT username, lower(username) AS k FROM owners ORDER BY created_at, id)
                 GROUP BY k HAVING count(*) > 1`,
            )
            .all();
        if (clashes.length > 0) {
            throw new Error(
                `usernames now ignore case, and these accounts differ only in case: ${clashes.map((c) => c.names).join('; ')}. ` +
                    'Nothing was changed. Rename all but one in each group with "auth rename-user <old> <new>", then start the server again',
            );
        }
    },
    sql: /* sql */ `
CREATE UNIQUE INDEX owners_username_nocase ON owners (username COLLATE NOCASE);
`,
};
