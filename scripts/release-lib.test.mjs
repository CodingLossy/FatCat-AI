// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)
// 运行:node --test scripts/release-lib.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { changelogSection, checkWorkspaceVersions } from './release-lib.mjs';

const packages = (version = '1.0.0') => [
    { path: 'apps/server', version },
    { path: 'apps/web', version },
    { path: 'packages/shared', version },
];

test('checkWorkspaceVersions: all 1.0.0 passes', () => {
    assert.deepEqual(checkWorkspaceVersions({ root: '1.0.0', packages: packages() }), []);
});

test('checkWorkspaceVersions: a package left at 0.0.0 is reported by path', () => {
    const errors = checkWorkspaceVersions({
        root: '1.0.0',
        packages: [...packages(), { path: 'packages/plugin-sdk', version: '0.0.0' }],
    });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /packages\/plugin-sdk/);
});

test('checkWorkspaceVersions: root must be X.Y.Z', () => {
    for (const root of ['1.0', '1.0.0-rc.1', 'v1.0.0', undefined]) {
        const errors = checkWorkspaceVersions({ root, packages: [] });
        assert.equal(errors.length, 1, String(root));
        assert.match(errors[0], /root package\.json version/);
    }
});

test('checkWorkspaceVersions: tag must be v<root>', () => {
    assert.deepEqual(checkWorkspaceVersions({ root: '1.0.0', packages: packages(), tag: 'v1.0.0' }), []);
    for (const tag of ['v1.0.1', '1.0.0', 'desktop-v1.0.0']) {
        const errors = checkWorkspaceVersions({ root: '1.0.0', packages: packages(), tag });
        assert.equal(errors.length, 1, tag);
        assert.match(errors[0], /expected v1\.0\.0/);
    }
});

test('checkWorkspaceVersions: examples/ is not checked', () => {
    const errors = checkWorkspaceVersions({
        root: '1.0.0',
        packages: [...packages(), { path: 'examples/plugins/hello', version: '0.1.0' }],
    });
    assert.deepEqual(errors, []);
});

const SAMPLE = `# Changelog

Intro.

## [Unreleased]

## [1.0.0] - 2026-12-04

### Highlights

- Item one ([#1](https://example.invalid/1)).

### Fixed

- Item two.

## 中文摘要(1.0.0)

- 中文。
`;

test('changelogSection: returns the body up to the next ## heading', () => {
    const body = changelogSection(SAMPLE, '1.0.0');
    assert.ok(body.startsWith('### Highlights'));
    assert.ok(body.endsWith('- Item two.'));
    assert.doesNotMatch(body, /中文/);
});

test('changelogSection: missing version throws', () => {
    assert.throws(() => changelogSection(SAMPLE, '9.9.9'), /no "## \[9\.9\.9\]"/);
});

test('changelogSection: empty section throws', () => {
    assert.throws(() => changelogSection('## [1.0.0] - 2026-12-04\n\n\n## [0.9.0]\n\n- x\n', '1.0.0'), /empty/);
});

test('changelogSection: the empty [Unreleased] section is never the result', () => {
    assert.throws(() => changelogSection(SAMPLE, 'Unreleased'), /empty/);
    assert.doesNotMatch(changelogSection(SAMPLE, '1.0.0'), /Unreleased/);
    // 版本号里的点不是正则通配符
    assert.throws(() => changelogSection(SAMPLE, '1x0x0'), /no "## \[1x0x0\]"/);
});

test('changelogSection: the real CHANGELOG.md has a 1.0.0 section that mentions #183', () => {
    const text = readFileSync(fileURLToPath(new URL('../CHANGELOG.md', import.meta.url)), 'utf8');
    const body = changelogSection(text, '1.0.0');
    assert.match(body, /#183/);
});
