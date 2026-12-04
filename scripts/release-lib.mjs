// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)
// 核心发版用的纯函数:工作区版本一致性检查、从 CHANGELOG.md 取出某个版本的段落。

const SEMVER = /^\d+\.\d+\.\d+$/;

/**
 * root: 根 package.json 的版本;packages: [{ path, version }](path 相对仓库根,如 `apps/server`)。
 * 规则:根版本必须是 X.Y.Z;apps/*、packages/* 下每个包等于根版本(examples/ 等其他目录不检查);
 * 传了 tag 时必须是 `v<根版本>`。返回错误数组,空数组表示通过。
 */
export function checkWorkspaceVersions({ root, packages = [], tag }) {
    const errors = [];
    if (typeof root !== 'string' || !SEMVER.test(root)) {
        errors.push(`root package.json version must be X.Y.Z, got ${JSON.stringify(root)}`);
    }
    for (const pkg of packages) {
        const path = pkg.path.replace(/\\/g, '/').replace(/^\.\//, '');
        if (!/^(apps|packages)\//.test(path)) continue;
        if (pkg.version !== root) errors.push(`${path}: version ${pkg.version} does not match root ${root}`);
    }
    if (tag !== undefined && tag !== null && tag !== '' && tag !== `v${root}`) {
        errors.push(`tag ${tag} does not match root version (expected v${root})`);
    }
    return errors;
}

function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 返回 CHANGELOG 中 `## [<version>]` 标题下、到下一个 `## ` 标题之前的正文(去掉首尾空行)。
 * 找不到该版本或正文为空时抛错。
 */
export function changelogSection(text, version) {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const heading = new RegExp(`^## \\[${escapeRegExp(version)}\\](\\s|$)`);
    const start = lines.findIndex((line) => heading.test(line));
    if (start === -1) throw new Error(`CHANGELOG has no "## [${version}]" section`);
    let end = lines.findIndex((line, i) => i > start && line.startsWith('## '));
    if (end === -1) end = lines.length;
    const body = lines.slice(start + 1, end);
    while (body.length > 0 && body[0].trim() === '') body.shift();
    while (body.length > 0 && body[body.length - 1].trim() === '') body.pop();
    if (body.length === 0) throw new Error(`CHANGELOG section "## [${version}]" is empty`);
    return body.join('\n');
}
