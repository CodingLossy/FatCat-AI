// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 配置导入导出(ADR 0056 第 4 节):`config export > config.json`;`config import <文件>` 先只显示预览,
// 加 --yes 才应用。同名默认跳过,`--overwrite <节:名字>` 逐项覆盖。
import { readFileSync } from 'node:fs';
import type { ConfigImportChoice, ConfigImportItem } from '@fatcat-ai/shared';
import { connect, parse, table } from '../common.js';
import { type Ctx, status, UsageError } from '../io.js';

const USAGE = [
    'Usage: fatcat-ai config export > config.json',
    '       fatcat-ai config import <file> [--yes] [--overwrite <section:name>]... [--json]',
    '  import shows a preview only; add --yes to apply it.',
].join('\n');

const row = (i: ConfigImportItem) => [i.section, i.name, i.status, i.action, i.reason ?? ''];

export async function configCommand(ctx: Ctx, args: string[]): Promise<number> {
    const [sub, ...rest] = args;
    const { values, positionals } = parse(rest, {
        json: { type: 'boolean' },
        yes: { type: 'boolean', short: 'y' },
        overwrite: { type: 'string', multiple: true },
    });
    if (sub === 'export' && positionals.length === 0) {
        const { client } = connect(ctx, values.server);
        const { config, removed } = await client.config.export();
        ctx.stdout.write(`${JSON.stringify(config, null, 2)}\n`);
        for (const field of removed) status(ctx, `Removed ${field}: it looks like a key`);
        status(ctx, 'The file has no key values, but it may contain addresses and prompts; do not share it publicly.');
        return 0;
    }
    if (sub === 'import' && positionals.length === 1) {
        let config: unknown;
        try {
            config = JSON.parse(readFileSync(positionals[0]!, 'utf8'));
        } catch (error) {
            throw new UsageError(`Cannot read ${positionals[0]}: ${(error as Error).message}`);
        }
        const choices: Record<string, ConfigImportChoice> = {};
        for (const key of values.overwrite ?? []) choices[key] = 'overwrite';
        const { client } = connect(ctx, values.server);
        const result = await client.config.import({ config, choices }, { dryRun: !values.yes });
        if (values.json) ctx.stdout.write(`${JSON.stringify(result)}\n`);
        else table(ctx, [['SECTION', 'NAME', 'STATUS', 'ACTION', 'NOTE'], ...result.items.map(row)]);
        if (result.dryRun) status(ctx, 'Preview only; nothing changed. Run again with --yes to import.');
        else status(ctx, `Imported ${result.applied} item(s). Imported MCP servers and tasks are turned off.`);
        return 0;
    }
    throw new UsageError(USAGE);
}
