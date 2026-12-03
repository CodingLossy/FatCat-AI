// SPDX-License-Identifier: Apache-2.0
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 完整备份(ADR 0056 第 2 节,自 M13 起提供):管理员看备份列表、立即备份、改每日自动备份。
// 只有管理员的浏览器会话能用;恢复只能在服务器本机离线进行,没有接口。
import { z } from 'zod';
import { IsoDateTime } from './common.js';

export const BackupKind = z.enum(['daily', 'manual', 'pre-upgrade']);
export type BackupKind = z.infer<typeof BackupKind>;

export const FullBackup = z.object({
    /** 备份目录名,例如 full-20261203T030000Z-daily。 */
    name: z.string(),
    kind: BackupKind,
    createdAt: IsoDateTime,
    sizeBytes: z.number().int().min(0),
    /** 最后一个已执行的迁移号。 */
    schema: z.number().int().min(0),
    appVersion: z.string(),
    /** 密钥文件在备份里是否加密;plaintext 时备份里有明文密钥。 */
    secrets: z.enum(['encrypted', 'plaintext', 'none']),
});
export type FullBackup = z.infer<typeof FullBackup>;

/** 每日自动备份:默认开、03:00(服务器时区)、保留 7 份。 */
export const AutoBackupSettings = z.object({
    enabled: z.boolean(),
    hour: z.number().int().min(0).max(23),
    keep: z.number().int().min(1).max(30),
});
export type AutoBackupSettings = z.infer<typeof AutoBackupSettings>;

export const UpdateAutoBackupRequest = AutoBackupSettings.partial().refine((v) => Object.keys(v).length > 0, {
    message: 'At least one field is required',
});
export type UpdateAutoBackupRequest = z.infer<typeof UpdateAutoBackupRequest>;

export const BackupRun = z.object({
    kind: BackupKind,
    at: IsoDateTime,
    ok: z.boolean(),
    name: z.string().optional(),
    error: z.string().optional(),
});
export type BackupRun = z.infer<typeof BackupRun>;

export const BackupStatus = z.object({
    /** 备份目录在服务器上的路径(FATCAT_AI_BACKUP_DIR 或 <数据目录>/backups/full)。 */
    directory: z.string(),
    settings: AutoBackupSettings,
    /** 服务器这次启动以来最近一次备份的结果;还没有时为 null。 */
    last: BackupRun.nullable(),
    /** 新的在前。 */
    backups: z.array(FullBackup),
});
export type BackupStatus = z.infer<typeof BackupStatus>;
