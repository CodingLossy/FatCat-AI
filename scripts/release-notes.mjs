// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)
// 输出 GitHub Release 的说明文字:CHANGELOG.md 中该版本的段落(超长时裁剪,见 fitReleaseNotes)+ 镜像地址。
// 用法:node scripts/release-notes.mjs <X.Y.Z> > notes.md
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { changelogSection, fitReleaseNotes } from './release-lib.mjs';

const version = process.argv[2]?.replace(/^v/, '');
if (!version) {
    console.error('usage: node scripts/release-notes.mjs <X.Y.Z>');
    process.exit(2);
}
const changelog = readFileSync(fileURLToPath(new URL('../CHANGELOG.md', import.meta.url)), 'utf8');
// 第一个正式版的段落包含全部历史,超过 GitHub Release 正文 125000 字符的上限:只放得下的小节,其余指向 CHANGELOG
const section = fitReleaseNotes(changelogSection(changelog, version), {
    fullChangelogUrl: `https://github.com/CodingLossy/FatCat-AI/blob/v${version}/CHANGELOG.md`,
});
// 管道提前关闭(如 `| head`)时安静退出
process.stdout.on('error', (err) => {
    if (err.code === 'EPIPE') process.exit(0);
    throw err;
});
process.stdout.write(
    `${section}\n\n---\n\nDocker image: \`ghcr.io/codinglossy/fatcat-ai:${version}\`\n\n` +
        'Desktop installers are attached when the Desktop release workflow finishes.\n',
);
