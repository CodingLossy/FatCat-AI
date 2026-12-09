// SPDX-License-Identifier: Apache-2.0
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 客户端执行的工具调用(ADR 0046 第 3.6 节、第 14 节、第 20 节):核心没有渲染引擎,也不为「用默认程序打开」启动进程,
// 截图和 system.open 这类动作由已连接的桌面客户端完成。
// 核心通过 WebSocket 的 client-call 帧把请求推给声明了对应能力的连接,桌面客户端把结果 POST 回
// /api/v1/tool-calls/{callId}/result。只增不改;旧客户端不声明能力,不会收到这些帧。
import { z } from 'zod';
import { IsoDateTime } from './common.js';

/** 客户端可以声明的能力。 */
export const ClientCapabilities = z.object({
    /** 内置浏览器面板可用(桌面壳里)。 */
    browser: z.boolean(),
    /** 能用系统默认程序打开文件或网址(桌面壳里,system.open)。自 M12 起提供;旧客户端不发,按 false 处理。 */
    open: z.boolean().optional(),
    /** 能读取面板页面的快照并点击 / 填写 / 提交(ADR 0046 第 22 节)。旧客户端不发,按 false 处理。 */
    actions: z.boolean().optional(),
});
export type ClientCapabilities = z.infer<typeof ClientCapabilities>;

/** 一次客户端执行的调用的标识:服务器生成的不可猜测的随机串,和模型的工具调用 id 无关。 */
export const ClientCallId = z.string().regex(/^cc_[A-Za-z0-9_-]{16,64}$/);

/** system.open 的目标:网址(https / http / mailto)或已批准目录里的文件。核心已校验并经用户批准,壳还会再检查一次。 */
export const OpenTarget = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('url'), url: z.string().max(2048) }),
    z.object({ kind: z.literal('file'), path: z.string().max(4096) }),
]);
export type OpenTarget = z.infer<typeof OpenTarget>;

/** 快照里的元素引用:`e1`…`e800`。 */
export const BrowserElementRef = z.string().regex(/^e[1-9][0-9]{0,3}$/);
/** 快照 id:壳对网址与元素列表算出的指纹,只用来发现页面变了。 */
export const BrowserSnapshotId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const BROWSER_SNAPSHOT_MAX_ELEMENTS = 800;
export const BROWSER_SNAPSHOT_MAX_TEXT = 24_000;
export const BROWSER_FILL_MAX_CHARS = 2_000;

/** 快照里的一个可交互元素(ADR 0046 第 22 节)。全部来自页面,按不可信文本处理;不含任何字段的值。 */
export const BrowserElement = z.object({
    ref: BrowserElementRef,
    role: z.enum(['link', 'button', 'textbox', 'checkbox', 'radio', 'combobox', 'other']),
    name: z.string().max(200),
    /** input 的 type(小写);不是 input 时省略。 */
    inputType: z.string().max(30).optional(),
    autocomplete: z.string().max(60).optional(),
    /** 链接的目标(只到路径,最多 300 字符)。 */
    href: z.string().max(300).optional(),
    /** 壳判断为敏感字段(密码、卡号、验证码等);核心还会按自己的规则再判断一次。 */
    sensitive: z.boolean(),
    offscreen: z.boolean(),
    /** 点击它会提交表单。 */
    submits: z.boolean(),
    /** 所在表单:目标地址(只到路径)与字段名(最多 50 个)。 */
    form: z
        .object({
            action: z.string().max(300),
            method: z.string().max(10),
            fields: z.array(z.string().max(100)).max(50),
        })
        .optional(),
});
export type BrowserElement = z.infer<typeof BrowserElement>;

export const BrowserSnapshot = z.object({
    snapshotId: BrowserSnapshotId,
    url: z.string().max(2048),
    title: z.string().max(300),
    elements: z.array(BrowserElement).max(BROWSER_SNAPSHOT_MAX_ELEMENTS),
    /** 可见文字(不含隐藏元素)。 */
    text: z.string().max(BROWSER_SNAPSHOT_MAX_TEXT),
    truncated: z.boolean(),
});
export type BrowserSnapshot = z.infer<typeof BrowserSnapshot>;

export const BrowserAction = z.enum(['click', 'fill', 'submit']);
export type BrowserAction = z.infer<typeof BrowserAction>;

/** 服务器 → 桌面客户端(client-call 帧的载荷)。只发给声明了对应能力的连接。 */
export const ClientCall = z.discriminatedUnion('tool', [
    z.object({
        callId: ClientCallId,
        tool: z.literal('browser.screenshot'),
        /** 要渲染的页面;已通过核心的协议与主机检查,壳还会再检查一次。 */
        url: z.string().max(2048),
        expiresAt: IsoDateTime,
    }),
    z.object({
        callId: ClientCallId,
        tool: z.literal('system.open'),
        target: OpenTarget,
        expiresAt: IsoDateTime,
    }),
    /** 自 ADR 0046 第 22 节起:只发给声明了 actions 的连接。 */
    z.object({
        callId: ClientCallId,
        tool: z.literal('browser.snapshot'),
        url: z.string().max(2048),
        expiresAt: IsoDateTime,
    }),
    z.object({
        callId: ClientCallId,
        tool: z.literal('browser.act'),
        /** 快照时的页面地址:面板当前不是这个地址时壳不动手。 */
        url: z.string().max(2048),
        snapshotId: BrowserSnapshotId,
        ref: BrowserElementRef,
        action: BrowserAction,
        /** 只有 fill 有。 */
        value: z.string().max(BROWSER_FILL_MAX_CHARS).optional(),
        expiresAt: IsoDateTime,
    }),
]);
export type ClientCall = z.infer<typeof ClientCall>;

/** 截图解码后的字节上限(整个请求体受 2 MiB 的默认上限约束,base64 约增大三分之一)。 */
export const CLIENT_CALL_IMAGE_MAX_BYTES = 1_500_000;
/** 其他(非图像)结果的上限:64 KiB。 */
export const CLIENT_CALL_RESULT_MAX_BYTES = 64 * 1024;

export const ClientCallFailureCode = z.enum([
    'unsupported',
    'blocked',
    'timeout',
    'load_failed',
    'too_large',
    'failed',
]);
export type ClientCallFailureCode = z.infer<typeof ClientCallFailureCode>;

/**
 * 自 ADR 0046 第 22 节起,只用于 browser.act:页面在快照之后变了(stale_snapshot);壳拒绝动作(refused,
 * 例如敏感字段)。单独成一个 oneOf 分支,不改动原有失败分支的形状(OpenAPI 只做增量)。
 */
export const ClientCallActionFailureCode = z.enum(['stale_snapshot', 'refused']);
export type ClientCallActionFailureCode = z.infer<typeof ClientCallActionFailureCode>;

/** POST /tool-calls/{callId}/result 的请求体:截图、「已打开」或失败三选一(OpenAPI 里是 oneOf)。 */
export const ClientCallResult = z.xor([
    z.object({
        ok: z.literal(true),
        mimeType: z.enum(['image/png', 'image/jpeg']),
        width: z.number().int().min(1).max(16_384),
        height: z.number().int().min(1).max(16_384),
        /** base64,不含 data: 前缀。 */
        data: z
            .string()
            .min(1)
            .max(Math.ceil((CLIENT_CALL_IMAGE_MAX_BYTES * 4) / 3) + 8),
    }),
    /** system.open:壳已把目标交给系统默认程序。 */
    z.object({ ok: z.literal(true), opened: z.literal(true) }),
    /** browser.snapshot。 */
    z.object({ ok: z.literal(true), snapshot: BrowserSnapshot }),
    /** browser.act:动作已执行;url 是动作之后的页面地址。 */
    z.object({ ok: z.literal(true), acted: z.literal(true), url: z.string().max(2048) }),
    z.object({ ok: z.literal(false), code: ClientCallFailureCode, message: z.string().max(300).optional() }),
    z.object({
        ok: z.literal(false),
        code: ClientCallActionFailureCode,
        message: z.string().max(300).optional(),
    }),
]);
export type ClientCallResult = z.infer<typeof ClientCallResult>;
