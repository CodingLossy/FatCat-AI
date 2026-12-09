// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 操作系统层的网络隔离必须独立于预加载生效:去掉预加载后,插件仍然连不上本机端口。
// 当前平台不支持(Windows、禁止非特权 user namespace 的 Linux)时跳过。
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { StdioMcpClient } from '../mcp/client.js';
import { detectNetIsolation, maskScript, NO_NET_ISOLATION, type NetIsolation } from './isolation.js';
import { pluginEnv, pluginNodeArgs } from './launch.js';

const fixture = fileURLToPath(new URL('./fixtures/probe-plugin.js', import.meta.url));
const isolation = await detectNetIsolation();
/** 只有网络命名空间、没有挂载命名空间的旧做法(禁止挂载时的回退),用来固定它的已知例外。 */
const netOnly = isolation.kind === 'unshare-mount' ? await detectNetIsolation({ noMount: true }) : isolation;

async function unixSocketAttack(wrapper: NetIsolation): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), 'fatcat-sock-'));
    const path = join(dir, 's.sock');
    const unix = createServer((socket) => socket.end('UNIX-SECRET'));
    await new Promise<void>((resolve) => unix.listen(path, resolve));
    try {
        return await attackWithoutPreload(wrapper, path);
    } finally {
        unix.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
}

async function attackWithoutPreload(wrapper: NetIsolation, port: string): Promise<string> {
    const root = mkdtempSync(join(tmpdir(), 'fatcat-iso-'));
    const codeDir = join(root, 'code');
    const dataDir = join(root, 'data');
    mkdirSync(codeDir, { recursive: true });
    mkdirSync(join(dataDir, 'home'), { recursive: true });
    mkdirSync(join(dataDir, 'tmp'), { recursive: true });
    cpSync(fixture, join(codeDir, 'probe-plugin.js'));
    const launch = wrapper.wrap(
        process.execPath,
        pluginNodeArgs({ codeDir, dataDir, main: 'probe-plugin.js', preload: null }),
        [codeDir, dataDir],
    );
    const client = new StdioMcpClient(
        {
            command: launch.command,
            args: launch.args,
            cwd: dataDir,
            envPassthrough: [],
            rawEnv: pluginEnv({ pluginId: 'probe', dataDir, secrets: {}, source: { PATH: process.env.PATH ?? '' } }),
        },
        { timeoutMs: 15_000 },
    );
    try {
        await client.connect();
        const reply = await client.callTool('probe', { attack: 'stdin-socket', arg: port });
        return String(reply.content?.[0]?.text ?? '');
    } finally {
        await client.shutdown(1000, 500);
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
}

describe.skipIf(isolation.kind === 'none')(`OS network isolation (${isolation.kind})`, () => {
    let server: ReturnType<typeof createServer>;
    let port = '';
    beforeAll(async () => {
        server = createServer((socket) => socket.end('SERVER-SECRET'));
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        port = String((server.address() as { port: number }).port);
    });
    afterAll(() => server.close());

    it('control: without the preload and without the OS layer, the stdin socket reaches the local server', async () => {
        expect(await attackWithoutPreload(NO_NET_ISOLATION, port)).toContain('SERVER-SECRET');
    }, 30_000);

    it('with only the OS layer (no preload), the same attack cannot connect', async () => {
        const result = await attackWithoutPreload(isolation, port);
        expect(result).toMatch(/^blocked/);
        expect(result).not.toContain('SERVER-SECRET');
    }, 30_000);

    // 只有网络命名空间时的已知例外:路径形式的 Unix socket 走文件系统,只靠预加载拦截。
    it.skipIf(netOnly.kind !== 'unshare')(
        'known gap of the network-only fallback: a Unix socket file outside the plugin dirs is still reachable',
        async () => {
            expect(await unixSocketAttack(netOnly)).toContain('UNIX-SECRET');
        },
        30_000,
    );

    // 挂载命名空间把 /tmp 等目录遮住之后,同一个攻击连不上(插件自己的代码和数据目录仍在 /tmp 下也能运行)。
    it.skipIf(isolation.kind !== 'unshare-mount')(
        'with the mount namespace, the same Unix socket under /tmp cannot be reached even without the preload',
        async () => {
            const result = await unixSocketAttack(isolation);
            expect(result).toMatch(/^blocked/);
            expect(result).not.toContain('UNIX-SECRET');
        },
        30_000,
    );
});

describe.skipIf(process.platform === 'win32')('maskScript', () => {
    it('masks real directories, rebinds kept directories inside them, and skips dirs that are kept themselves', () => {
        const script = maskScript('/usr/bin/mount', ['/tmp/a/code', '/tmp/a', "/tmp/it's"], ['/tmp', '/no-such-dir']);
        const lines = script.split('\n');
        expect(lines[0]).toBe('set -e');
        expect(lines).toContain("exec 3<'/tmp'");
        expect(lines).toContain("'/usr/bin/mount' -t tmpfs -o mode=1777,size=16m,nosuid,nodev fatcat-empty '/tmp'");
        // /tmp/a/code 在 /tmp/a 里面,只绑定 /tmp/a
        expect(lines).toContain("'/usr/bin/mount' -c --bind '/proc/self/fd/3/a' '/tmp/a'");
        expect(script).not.toContain('/tmp/a/code');
        // 单引号被转义
        expect(lines).toContain("mkdir -p '/tmp/it'\\''s'");
        expect(script).not.toContain('/no-such-dir');
        expect(lines.slice(-2)).toEqual(['cd "$w"', 'exec "$@"']);
        // 要保留的就是被遮的目录本身:不遮
        expect(maskScript('/usr/bin/mount', ['/tmp'], ['/tmp'])).not.toContain('tmpfs');
    });
});

describe('detectNetIsolation platform handling', () => {
    it('reports no isolation on platforms without a mechanism', async () => {
        expect(await detectNetIsolation({ platform: 'win32' })).toBe(NO_NET_ISOLATION);
        expect(await detectNetIsolation({ platform: 'freebsd' })).toBe(NO_NET_ISOLATION);
    });

    it('reports no isolation when the probe cannot run', async () => {
        const missing = join(tmpdir(), 'fatcat-no-such-node');
        for (const platform of ['linux', 'darwin'] as const) {
            expect((await detectNetIsolation({ platform, nodePath: missing })).kind).toBe('none');
        }
    });
});
