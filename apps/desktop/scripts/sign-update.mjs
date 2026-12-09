// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 业主在自己电脑上给自动更新签名(ADR 0044「补充:自动更新」)。私钥只在本机,不进仓库、不进 GitHub Secrets。
//
// 用法(在仓库根目录):
//   1. 从草稿 Release 下载安装包:gh release download vX.Y.Z --dir release-vX.Y.Z
//   2. node apps/desktop/scripts/sign-update.mjs release-vX.Y.Z --key <私钥文件> [--tag vX.Y.Z]
//      对目录里的 NSIS 安装器、AppImage、.app.tar.gz 逐个运行 `tauri signer sign`(会问私钥密码),
//      写出每个文件的 .sig 和 latest.json。
//   3. gh release upload vX.Y.Z release-vX.Y.Z/*.sig release-vX.Y.Z/latest.json
//   4. 发布 Release(去掉草稿)。用户的桌面版只认最新的正式 Release 里的 latest.json。
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { latestJson, updaterPlatform } from './release-lib.mjs';

const REPOSITORY = 'CodingLossy/FatCat-AI';

function arg(name) {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
}

const dir = process.argv[2] && !process.argv[2].startsWith('--') ? resolve(process.argv[2]) : null;
const key = arg('--key');
if (!dir || !key || !existsSync(dir) || !existsSync(key)) {
    console.error(
        'usage: node apps/desktop/scripts/sign-update.mjs <release folder> --key <private key file> [--tag vX.Y.Z]',
    );
    process.exit(2);
}

const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const tag = arg('--tag') ?? `v${version}`;
const files = readdirSync(dir).filter((name) => updaterPlatform(name) !== null);
if (files.length === 0) {
    console.error(`no updater files (NSIS -setup.exe, .AppImage, .app.tar.gz) in ${dir}`);
    process.exit(1);
}

const entries = [];
for (const file of files) {
    const path = join(dir, file);
    console.log(`signing ${file}`);
    // 不传 --password:由 tauri CLI 在终端里问,密码不出现在命令行历史里
    execFileSync(
        'pnpm',
        ['--filter', '@fatcat-ai/desktop', 'exec', 'tauri', 'signer', 'sign', '-f', resolve(key), path],
        {
            stdio: 'inherit',
            shell: process.platform === 'win32',
        },
    );
    entries.push({ file, signature: readFileSync(`${path}.sig`, 'utf8') });
}

const json = latestJson({
    version: tag.replace(/^v/, ''),
    pubDate: new Date().toISOString(),
    repository: REPOSITORY,
    tag,
    entries,
});
writeFileSync(join(dir, 'latest.json'), `${JSON.stringify(json, null, 2)}\n`);
console.log(`wrote ${join(dir, 'latest.json')} for ${Object.keys(json.platforms).join(', ')}`);
console.log(`next: gh release upload ${tag} ${dir}/*.sig ${dir}/latest.json --repo ${REPOSITORY}`);
