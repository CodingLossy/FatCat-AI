// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)
// 检查根、apps/*、packages/* 的 package.json 版本一致;可选检查 tag(见 release-lib.mjs 的 checkWorkspaceVersions)。
// 用法:node scripts/check-version.mjs [vX.Y.Z]
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkWorkspaceVersions } from './release-lib.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const readVersion = (dir) => JSON.parse(readFileSync(join(repo, dir, 'package.json'), 'utf8')).version;

const packages = [];
for (const group of ['apps', 'packages']) {
    for (const entry of readdirSync(join(repo, group), { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const path = `${group}/${entry.name}`;
        if (!existsSync(join(repo, path, 'package.json'))) continue;
        packages.push({ path, version: readVersion(path) });
    }
}

const root = readVersion('.');
const errors = checkWorkspaceVersions({ root, packages, tag: process.argv[2] });
if (errors.length > 0) {
    for (const e of errors) console.error(`version check: ${e}`);
    process.exit(1);
}
console.log(`workspace version ${root} is consistent`);
