// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import { homedir } from 'node:os';
import { join } from 'node:path';
import { OFFICIAL_SOURCE_URL } from '@fatcat-ai/shared';
import { DATA_DIR_NAME } from './data-dir.js';

export type CookieSecure = 'auto' | 'always' | 'never';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** 运行时配置,全部来自环境变量;默认只监听本机(见计划第 7 节)。 */
export interface ServerConfig {
    host: string;
    port: number;
    /** 当前部署的完整源码地址(AGPL §13);默认为官方仓库,修改版部署者应改为自己的源码地址。 */
    sourceUrl: string;
    /** 若设置,则由核心服务托管 Web UI 构建产物。 */
    webDir: string | null;
    /** 数据目录:db.sqlite、backups/、secrets.yaml 等(计划第 4 节)。 */
    dataDir: string;
    /** 会话 Cookie 的 Secure 属性:auto 表示仅在 HTTPS 请求上设置。 */
    cookieSecure: CookieSecure;
    /** 首次初始化用的一次性设置码;未设置时启动时随机生成并打印到日志。 */
    setupCode: string | null;
    logLevel: LogLevel;
    /** 每个账户同时进行的对话数上限,超出的排队(ADR 0053 第 8 节);null 用默认值。 */
    maxRunsPerAccount: number | null;
    /** 整个安装同时进行的对话数上限;null 用默认值。 */
    maxRuns: number | null;
}

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8787;

/** 服务器读取的环境变量(不带 FATCAT_AI_ 前缀);改名前的 AIP_ 旧名由 applyLegacyEnv 兼容(ADR 0019)。 */
export const SERVER_ENV_NAMES = [
    'HOST',
    'PORT',
    'SETUP_CODE',
    'SOURCE_URL',
    'WEB_DIR',
    'DATA_DIR',
    'COOKIE_SECURE',
    'LOG_LEVEL',
    'SKIP_PRE_UPGRADE_BACKUP',
    'MAX_RUNS_PER_ACCOUNT',
    'MAX_RUNS',
    'BACKUP_DIR',
] as const;

function oneOf<T extends string>(name: string, value: string | undefined, allowed: readonly T[], fallback: T): T {
    if (value === undefined || value === '') return fallback;
    if (!(allowed as readonly string[]).includes(value)) {
        throw new Error(`${name} must be one of ${allowed.join(', ')}; got "${value}"`);
    }
    return value as T;
}

function positiveInt(name: string, value: string | undefined): number | null {
    if (value === undefined || value === '') return null;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 1000) throw new Error(`${name} must be a whole number from 1 to 1000`);
    return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
    const port = env.FATCAT_AI_PORT === undefined ? DEFAULT_PORT : Number(env.FATCAT_AI_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`FATCAT_AI_PORT is invalid: ${env.FATCAT_AI_PORT}`);
    }
    const setupCode = env.FATCAT_AI_SETUP_CODE || null;
    if (setupCode !== null && setupCode.length < 8) {
        throw new Error('FATCAT_AI_SETUP_CODE must be at least 8 characters');
    }
    return {
        host: env.FATCAT_AI_HOST ?? DEFAULT_HOST,
        port,
        sourceUrl: env.FATCAT_AI_SOURCE_URL || OFFICIAL_SOURCE_URL,
        webDir: env.FATCAT_AI_WEB_DIR || null,
        dataDir: env.FATCAT_AI_DATA_DIR || join(homedir(), DATA_DIR_NAME),
        cookieSecure: oneOf(
            'FATCAT_AI_COOKIE_SECURE',
            env.FATCAT_AI_COOKIE_SECURE,
            ['auto', 'always', 'never'],
            'auto',
        ),
        setupCode,
        logLevel: oneOf('FATCAT_AI_LOG_LEVEL', env.FATCAT_AI_LOG_LEVEL, ['debug', 'info', 'warn', 'error'], 'info'),
        maxRunsPerAccount: positiveInt('FATCAT_AI_MAX_RUNS_PER_ACCOUNT', env.FATCAT_AI_MAX_RUNS_PER_ACCOUNT),
        maxRuns: positiveInt('FATCAT_AI_MAX_RUNS', env.FATCAT_AI_MAX_RUNS),
    };
}
