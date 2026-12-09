// SPDX-License-Identifier: Apache-2.0
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// Web Push(ADR 0045 第 5 节,自 1.1 起提供)。通知只含通用文字和本站的深链,不含对话、邮件或任务内容。
import { z } from 'zod';
import { Id, IsoDateTime } from './common.js';

/** 推送开关;默认关闭。关闭时服务器不向任何推送服务发请求。 */
export const PushSettings = z.object({ enabled: z.boolean() });
export type PushSettings = z.infer<typeof PushSettings>;

const Base64Url = z.string().regex(/^[A-Za-z0-9_-]+$/, 'base64url');

/** GET /push/config:开关状态与 VAPID 公钥(开关关闭时为 null,打开后首次读取时由服务器在本机生成)。 */
export const PushConfig = z.object({
    enabled: z.boolean(),
    publicKey: Base64Url.max(100).nullable(),
});
export type PushConfig = z.infer<typeof PushConfig>;

/** POST /push/subscriptions:浏览器 PushSubscription.toJSON() 的子集。endpoint 只接受已知的浏览器推送服务。 */
export const CreatePushSubscription = z.object({
    endpoint: z.url({ protocol: /^https$/ }).max(1000),
    keys: z.object({ p256dh: Base64Url.min(80).max(100), auth: Base64Url.min(16).max(30) }),
    /** 显示名(例如「我的手机」),按不可信文本显示。 */
    label: z.string().trim().min(1).max(60).optional(),
});
export type CreatePushSubscription = z.infer<typeof CreatePushSubscription>;

/** 订阅列表项:只给推送服务的 origin,不回显 endpoint 全文与钥匙。 */
export const PushSubscription = z.object({
    id: Id,
    label: z.string().max(60),
    origin: z.string().max(300),
    /** 用设备令牌订阅时为该设备;设备被吊销后订阅随之失效。 */
    deviceId: Id.nullable(),
    createdAt: IsoDateTime,
    lastSuccessAt: IsoDateTime.nullable(),
});
export type PushSubscription = z.infer<typeof PushSubscription>;

/** POST /push/test 的结果:发出几条、失败几条、因推送服务答复失效而删除几条。 */
export const PushTestResult = z.object({
    sent: z.number().int().min(0),
    failed: z.number().int().min(0),
    removed: z.number().int().min(0),
});
export type PushTestResult = z.infer<typeof PushTestResult>;

/** 通知负载(service worker 解密后读到的 JSON)。kind 决定显示的通用文字,url 只能是本站路径。 */
export const PushPayload = z.object({
    kind: z.enum(['approval', 'task', 'test']),
    title: z.string().max(60),
    body: z.string().max(120),
    url: z
        .string()
        .regex(/^\/[^/\\]/)
        .max(200),
});
export type PushPayload = z.infer<typeof PushPayload>;
