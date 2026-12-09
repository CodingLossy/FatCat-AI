// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)
// 发布脚本共用的纯函数:安装包体积检查、SHA256SUMS 生成、Node 下载地址。

import { createHash } from 'node:crypto';

export const MAX_INSTALLER_BYTES = 80 * 1024 * 1024;
/** AppImage 自带 WebKitGTK 等共享库(deb / rpm 依赖系统库),所以单独放宽,见 ADR 0044 第 7 节。其他格式仍是 80 MB。
 *  实测 126.9 MB(appimagetool 默认 zstd 压缩);上限 = 实测值 + 约 10% 余量。 */
export const MAX_APPIMAGE_BYTES = 140 * 1024 * 1024;

export function limitFor(name, limit = MAX_INSTALLER_BYTES) {
    return name.toLowerCase().endsWith('.appimage') && limit === MAX_INSTALLER_BYTES ? MAX_APPIMAGE_BYTES : limit;
}
/**
 * 解析 PowerShell `... | ConvertTo-Json -Compress` 的输出:空输出(没有匹配的对象)返回 [],单个对象包成数组。
 * 退出码不参与判断:`Get-Process -Id <pid> -ErrorAction SilentlyContinue` 在进程不存在时也可能返回非零,
 * 但那只是「没查到」,不是脚本出错。
 */
export function parsePsJson(stdout) {
    const out = (stdout ?? '').trim();
    if (!out) return [];
    const value = JSON.parse(out);
    return Array.isArray(value) ? value : [value];
}

/** 按 PID 查进程的结果:查不到 = 已退出;查到了返回进程名和 PID,供失败信息使用。 */
export function processState(stdout) {
    const found = parsePsJson(stdout)[0];
    if (!found) return { alive: false };
    return { alive: true, pid: found.Id, name: found.ProcessName };
}

export const INSTALLER_EXTENSIONS = ['.msi', '.exe', '.dmg', '.deb', '.rpm', '.appimage'];

export function isInstaller(name) {
    const lower = name.toLowerCase();
    return INSTALLER_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** files: [{ name, size }]。返回超过上限的文件;没有任何安装包也算错误(构建产物路径变了会静默通过)。 */
export function checkInstallerSizes(files, limit = MAX_INSTALLER_BYTES) {
    const installers = files.filter((f) => isInstaller(f.name));
    const errors = [];
    if (installers.length === 0) errors.push('no installer found');
    for (const f of installers) {
        const max = limitFor(f.name, limit);
        if (f.size > max) errors.push(`${f.name}: ${(f.size / 1048576).toFixed(1)} MB exceeds ${max / 1048576} MB`);
    }
    return { installers, errors };
}

/** entries: [{ name, bytes }] → "<sha256>  <name>\n" 逐行(与 sha256sum / shasum -a 256 的输出格式一致),按名字排序。 */
export function sha256Sums(entries) {
    return (
        [...entries]
            .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
            .map((e) => `${createHash('sha256').update(e.bytes).digest('hex')}  ${e.name}`)
            .join('\n') + '\n'
    );
}

/** 官方 Node 发行包:返回下载文件名与其中 node 可执行文件的相对路径。 */
export function nodeDistribution(version, platform, arch) {
    // 版本号只允许 x.y.z,下载地址的主机固定为 nodejs.org,配置文件里的内容不能改变请求的目标。
    if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version)) throw new Error(`invalid Node version: ${version}`);
    if (!/^(darwin|linux|win32)$/.test(platform) || !/^(x64|arm64)$/.test(arch))
        throw new Error('unsupported platform');
    const target = `${platform}-${arch}`;
    const slug = platform === 'win32' ? `win-${arch}` : target;
    const ext = platform === 'win32' ? 'zip' : platform === 'linux' ? 'tar.xz' : 'tar.gz';
    const dir = `node-v${version}-${slug}`;
    return {
        target,
        file: `${dir}.${ext}`,
        url: `https://nodejs.org/dist/v${version}/${dir}.${ext}`,
        inner: platform === 'win32' ? `${dir}/node.exe` : `${dir}/bin/node`,
        exe: platform === 'win32' ? 'node.exe' : 'node',
    };
}

const SEMVER = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/**
 * 发布版本一致性(ADR 0046 第 10 节):`apps/desktop/package.json` 是唯一来源,`tauri.conf.json` 的 version 指向它,
 * Cargo.toml 必须与之相同;推送 `desktop-vX.Y.Z` 标签时,标签版本必须等于它,否则安装包会显示错误的版本。
 * 返回错误列表,空表示通过。`tag` 为空时(手动触发)只检查两处文件是否一致。
 */
export function checkDesktopVersion({ packageVersion, cargoVersion, tag = '' }) {
    const errors = [];
    if (!SEMVER.test(packageVersion ?? ''))
        errors.push(`apps/desktop/package.json version is not X.Y.Z: ${packageVersion}`);
    if (cargoVersion !== packageVersion) {
        errors.push(`src-tauri/Cargo.toml version ${cargoVersion} differs from package.json ${packageVersion}`);
    }
    if (tag) {
        const m = /^desktop-v(\d{1,4}\.\d{1,4}\.\d{1,4})$/.exec(tag);
        if (!m) errors.push(`tag ${tag} is not desktop-vX.Y.Z`);
        else if (m[1] !== packageVersion)
            errors.push(`tag ${tag} does not match package.json version ${packageVersion}`);
    }
    return errors;
}

/**
 * 自动更新用的安装包(ADR 0044「补充:自动更新」):文件名 → updater 的平台键。
 * Windows 用 NSIS 安装器,Linux 用 AppImage,macOS 用发布流程打的 `.app.tar.gz`(名字里带架构)。
 * 其他格式(msi、dmg、deb、rpm)不参与自动更新,返回 null。
 */
export function updaterPlatform(name) {
    const n = name.toLowerCase();
    if (n.endsWith('-setup.exe')) return n.includes('arm64') ? 'windows-aarch64' : 'windows-x86_64';
    if (n.endsWith('.appimage')) return n.includes('aarch64') || n.includes('arm64') ? 'linux-aarch64' : 'linux-x86_64';
    if (n.endsWith('.app.tar.gz')) {
        if (n.includes('aarch64') || n.includes('arm64')) return 'darwin-aarch64';
        if (n.includes('x86_64') || n.includes('x64')) return 'darwin-x86_64';
    }
    return null;
}

/**
 * 生成 GitHub Releases 上的 latest.json。entries:[{ file, signature }],signature 是 `tauri signer sign`
 * 写出的 .sig 文件内容。同一平台出现两次、签名为空、没有任何平台都算错误(宁可不发,也不发错的)。
 */
export function latestJson({ version, notes = '', pubDate, repository, tag, entries }) {
    if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)) throw new Error(`bad version: ${version}`);
    const platforms = {};
    for (const { file, signature } of entries) {
        const platform = updaterPlatform(file);
        if (!platform) continue;
        if (platforms[platform]) throw new Error(`two updater files for ${platform}`);
        if (!signature || !signature.trim()) throw new Error(`missing signature for ${file}`);
        platforms[platform] = {
            signature: signature.trim(),
            url: `https://github.com/${repository}/releases/download/${tag}/${encodeURIComponent(file)}`,
        };
    }
    if (Object.keys(platforms).length === 0) throw new Error('no updater files found');
    return { version, notes, pub_date: pubDate, platforms };
}
