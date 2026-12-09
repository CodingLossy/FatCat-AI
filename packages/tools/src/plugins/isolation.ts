// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 操作系统层面的网络隔离(PR 2b 的网络方案,见 ADR 0040 实现注记):Node 24 没有网络权限,预加载只是同一 realm 里的
// 纵深防御;真正的边界放在操作系统。Linux 用 `unshare -rn`(空的网络命名空间),macOS 用 `sandbox-exec`(deny network*)。
// 只在启动时探测成功才启用;Windows 没有不需要特权与原生代码的办法,返回 none。
// Linux 能再建挂载命名空间时(`unshare-mount`),还把放 Unix socket 的常见目录(/tmp、/var/tmp、/run、/dev/shm)
// 挂成空的 tmpfs,插件需要的目录(node、代码、数据、预加载)再绑定回原位置,路径形式的 Unix socket 也由操作系统挡住。
import { execFile } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';

export type NetIsolationKind = 'unshare-mount' | 'unshare' | 'sandbox-exec' | 'none';

export interface NetIsolation {
    kind: NetIsolationKind;
    /**
     * 把插件的启动命令包一层;kind 为 none 时原样返回。`keep` 是插件必须看得到的目录(代码、数据、预加载所在目录),
     * 只有 unshare-mount 用到:它们若在被遮住的目录下,会被绑定回原位置。命令本身所在的目录总是保留。
     */
    wrap(command: string, args: string[], keep?: readonly string[]): { command: string; args: string[] };
}

/** 被挂成空 tmpfs 的目录:Unix socket 文件最常见的位置(docker.sock、会话总线、ssh-agent、X11、数据库)。 */
export const MASKED_DIRS = ['/tmp', '/var/tmp', '/run', '/var/run', '/dev/shm'] as const;

/** 单引号包起来给 sh 用;路径来自服务器自己的配置,但仍按任意字符处理。 */
const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

const within = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

/**
 * 生成在新的 user + mount + net 命名空间里执行的 sh 脚本:逐个遮住 MASKED_DIRS,把落在里面的 keep 目录
 * 经 /proc/self/fd 绑定回来(先打开原目录再挂 tmpfs,mount 用 -c 不做路径规范化,否则会解析到新的空目录),
 * 最后回到原工作目录并 exec 插件命令。存在且是真实目录(不是符号链接)的才遮;keep 就是某个被遮目录本身时不遮它。
 */
export function maskScript(mount: string, keep: readonly string[], masked: readonly string[] = MASKED_DIRS): string {
    const keeps = [...new Set(keep.map((k) => resolve(k)))]
        .sort((a, b) => a.length - b.length)
        .filter((k, i, all) => !all.slice(0, i).some((parent) => within(k, parent)));
    const lines = ['set -e', 'w=$PWD'];
    for (const dir of masked) {
        let real: boolean;
        try {
            real = lstatSync(dir).isDirectory();
        } catch {
            real = false;
        }
        if (!real || keeps.some((k) => within(dir, k))) continue;
        const inside = keeps.filter((k) => within(k, dir) && k !== dir);
        if (inside.length > 0) lines.push(`exec 3<${quote(dir)}`);
        lines.push(`${quote(mount)} -t tmpfs -o mode=1777,size=16m,nosuid,nodev fatcat-empty ${quote(dir)}`);
        for (const k of inside) {
            const rel = k.slice(dir.length + 1);
            lines.push(
                `mkdir -p ${quote(k)}`,
                `${quote(mount)} -c --bind ${quote(`/proc/self/fd/3/${rel}`)} ${quote(k)}`,
            );
        }
        if (inside.length > 0) lines.push('exec 3<&-');
    }
    lines.push('cd "$w"', 'exec "$@"');
    return lines.join('\n');
}

export const SANDBOX_PROFILE = '(version 1)(allow default)(deny network*)';

const NONE: NetIsolation = { kind: 'none', wrap: (command, args) => ({ command, args }) };

function firstExisting(paths: readonly string[]): string | null {
    return paths.find((p) => existsSync(p)) ?? null;
}

function runProbe(command: string, args: string[]): Promise<boolean> {
    return new Promise((resolve) => {
        execFile(command, args, { timeout: 10_000, windowsHide: true }, (error) => resolve(error === null));
    });
}

/** macOS 的探测:父进程开一个本机端口,沙箱里的子进程去连,连不上(被拒绝)才算隔离有效;连上了说明沙箱没拦住。 */
async function sandboxDeniesConnect(command: string, args: (port: number) => string[]): Promise<boolean> {
    const server = createServer((socket) => socket.destroy());
    try {
        const port = await new Promise<number>((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, '127.0.0.1', () => {
                const address = server.address();
                if (address && typeof address === 'object') resolve(address.port);
                else reject(new Error('no port'));
            });
        });
        return await runProbe(command, args(port));
    } catch {
        return false;
    } finally {
        server.close();
    }
}

/**
 * Linux 挂载命名空间的探测:父进程在 /tmp 下开一个 Unix socket,包装后的子进程既看不到非回环网卡、又连不上这个
 * socket 才算有效(遮住与绑定都真的生效了)。/tmp 不存在或不是目录时不启用。
 */
async function unixSocketHidden(
    node: string,
    wrap: (command: string, args: string[], keep?: readonly string[]) => { command: string; args: string[] },
): Promise<boolean> {
    let dir: string;
    try {
        dir = mkdtempSync(join(existsSync('/tmp') ? '/tmp' : tmpdir(), 'fatcat-probe-'));
    } catch {
        return false;
    }
    const path = join(dir, 'p.sock');
    const server = createServer((socket) => socket.end('reached'));
    try {
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(path, resolve);
        });
        const script = [
            `const i=require('node:os').networkInterfaces();`,
            `if(Object.values(i).flat().some(a=>a&&!a.internal))process.exit(1);`,
            `const s=require('node:net').connect(${JSON.stringify(path)});`,
            `s.on('connect',()=>process.exit(1));s.on('error',()=>process.exit(0));setTimeout(()=>process.exit(2),5000)`,
        ].join('');
        const probe = wrap(node, ['-e', script]);
        return await runProbe(probe.command, probe.args);
    } catch {
        return false;
    } finally {
        server.close();
        rmSync(dir, { recursive: true, force: true });
    }
}

/**
 * 探测当前平台能否在不需要特权的情况下禁止插件进程联网(异步,不阻塞事件循环;服务启动时探测一次并缓存)。
 * Linux:真的用同样的方式起一个 node,确认里面看不到任何非回环的网络接口。
 * macOS:真的尝试连一次父进程开的本机端口,连不上才启用。
 */
export async function detectNetIsolation(
    options: { nodePath?: string; platform?: NodeJS.Platform; noMount?: boolean } = {},
): Promise<NetIsolation> {
    const node = options.nodePath ?? process.execPath;
    const platform = options.platform ?? process.platform;
    if (platform === 'linux') {
        const unshare = firstExisting(['/usr/bin/unshare', '/bin/unshare']);
        if (!unshare) return NONE;
        const mount = firstExisting(['/usr/bin/mount', '/bin/mount']);
        const sh = firstExisting(['/bin/sh', '/usr/bin/sh']);
        if (mount && sh && !options.noMount) {
            const wrapMount = (command: string, args: string[], keep: readonly string[] = []) => ({
                command: unshare,
                args: [
                    '--user',
                    '--map-root-user',
                    '--net',
                    '--mount',
                    '--',
                    sh,
                    '-c',
                    maskScript(mount, [dirname(command), ...keep]),
                    'fatcat-sandbox',
                    command,
                    ...args,
                ],
            });
            if (await unixSocketHidden(node, wrapMount)) return { kind: 'unshare-mount', wrap: wrapMount };
        }
        const wrap = (command: string, args: string[]) => ({
            command: unshare,
            args: ['--user', '--map-root-user', '--net', '--', command, ...args],
        });
        const check = `const i=require('node:os').networkInterfaces();process.exit(Object.values(i).flat().some(a=>a&&!a.internal)?1:0)`;
        const probe = wrap(node, ['-e', check]);
        return (await runProbe(probe.command, probe.args)) ? { kind: 'unshare', wrap } : NONE;
    }
    if (platform === 'darwin') {
        const sandbox = firstExisting(['/usr/bin/sandbox-exec']);
        if (!sandbox) return NONE;
        const wrap = (command: string, args: string[]) => ({
            command: sandbox,
            args: ['-p', SANDBOX_PROFILE, command, ...args],
        });
        const connect = (port: number) =>
            `const s=require('node:net').connect(${port},'127.0.0.1');s.on('connect',()=>process.exit(1));s.on('error',()=>process.exit(0));setTimeout(()=>process.exit(2),5000)`;
        const ok = await sandboxDeniesConnect(sandbox, (port) => wrap(node, ['-e', connect(port)]).args);
        return ok ? { kind: 'sandbox-exec', wrap } : NONE;
    }
    return NONE;
}

export const NO_NET_ISOLATION = NONE;
