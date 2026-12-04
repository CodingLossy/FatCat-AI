// SPDX-License-Identifier: Apache-2.0
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 定时任务的公开契约(ADR 0033)。本文件只新增 schema;触发器与动作的取值只增不改,
// 客户端必须把未知的 kind 当作「不认识的任务」显示,不能报错(ADR 0004)。
import { z } from 'zod';
import { Id, IsoDateTime } from './common.js';
import { PreauthConstraint } from './tools.js';
import { pageOf } from './pagination.js';

/** 触发器:cron、一次性,以及事件(新邮件、文件变化、Webhook)。事件触发器没有「下一次时刻」。 */
export const TaskTrigger = z.discriminatedUnion('kind', [
    z.object({
        kind: z.literal('cron'),
        /** 5 段 cron 表达式,按用户时区解释(ADR 0023);最小间隔 1 分钟。 */
        expression: z.string().trim().min(1).max(100),
    }),
    z.object({ kind: z.literal('once'), at: IsoDateTime }),
    /** 邮件同步到新邮件时触发;只按账户匹配,不看邮件内容(ADR 0035)。不给 accountId 表示任意账户。 */
    z.object({ kind: z.literal('mail_received'), accountId: Id.optional() }),
    /** 已授权目录(fs_roots)内有文件变化时触发,5 秒去抖(ADR 0035)。 */
    z.object({ kind: z.literal('file_changed'), rootId: Id }),
    /** 外部系统调用 POST /hooks/{任务 id}(任务专属令牌)时触发(ADR 0035)。 */
    z.object({ kind: z.literal('webhook') }),
]);
export type TaskTrigger = z.infer<typeof TaskTrigger>;

/**
 * 动作:`system` 内置任务;`agent_prompt` 把一段提示词交给 Agent,在独立的任务会话里无人值守地运行(ADR 0034)。
 * `tool_chain` 尚未提供。
 */
export const TaskAction = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('system'), key: z.string().min(1).max(64) }),
    z.object({ kind: z.literal('agent_prompt'), prompt: z.string().trim().min(1).max(2000) }),
]);
export type TaskAction = z.infer<typeof TaskAction>;

const Clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM');

/** 静默时段(用户时区,可跨午夜):期间到点的运行按 behavior 处理。 */
export const TaskQuietHours = z.object({
    start: Clock,
    end: Clock,
    behavior: z.enum(['defer', 'skip']).default('defer'),
});
export type TaskQuietHours = z.infer<typeof TaskQuietHours>;

/** 任务级预授权白名单的一项:只能是 read / write 级别的工具,可带 ADR 0010 的约束。默认整个白名单为空。 */
export const TaskAllowedTool = z.object({
    tool: z.string().min(1).max(100),
    constraint: PreauthConstraint.optional(),
});
export type TaskAllowedTool = z.infer<typeof TaskAllowedTool>;

/**
 * 任务工具集的一项(ADR 0039 第 4 节):完整工具名(`kb.search`),或以 `.` 结尾的前缀(`web.` 匹配所有 `web.*`)。
 * 工具集只缩小模型能用的工具,不放大授权。
 */
export function toolInSet(name: string, toolSet: readonly string[]): boolean {
    return toolSet.some((entry) => (entry.endsWith('.') ? name.startsWith(entry) : name === entry));
}

/**
 * 输出去向。`conversation`:结果留在任务会话里(默认);`channel`:经 `channel.push` 推到主人自己绑定的渠道,
 * 每次都需要审批,不可预授权(ADR 0034 第 3 节)。
 */
export const TaskOutput = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('conversation') }),
    z.object({ kind: z.literal('channel'), channelId: Id }),
]);
export type TaskOutput = z.infer<typeof TaskOutput>;

export const TaskPolicy = z.object({
    /** 可重试失败的最大尝试次数(含第一次)。 */
    maxAttempts: z.number().int().min(1).max(5),
    /** 错过(服务器关闭期间)的触发:skip 只记一行,catchUp 启动后补跑一次。 */
    misfire: z.enum(['skip', 'catchUp']),
    quietHours: TaskQuietHours.nullable(),
    maxRuntimeMinutes: z.number().int().min(1).max(120),
    /** 无人值守时直接执行的工具;默认空。不能含 external / dangerous 工具。 */
    allowedTools: z.array(TaskAllowedTool).max(20).optional(),
    /**
     * 任务可用的工具:工具名或以 `.` 结尾的前缀。缺省 = 不限制(现状);给出时运行只把集合内的工具交给模型,
     * 集合外的硬调用按未知工具处理。只缩小范围,审批与预授权规则不变。
     */
    toolSet: z.array(z.string().trim().min(1).max(100)).min(1).max(30).optional(),
    /** 任务由哪个插件的模板建出(ADR 0040 第 6.1 节):卸载该插件时据此停用任务。 */
    fromPlugin: z
        .string()
        .regex(/^[a-z][a-z0-9-]{1,31}$/)
        .optional(),
});
export type TaskPolicy = z.infer<typeof TaskPolicy>;

export const TaskRunStatus = z.enum(['queued', 'running', 'succeeded', 'failed', 'blocked', 'skipped', 'cancelled']);
export type TaskRunStatus = z.infer<typeof TaskRunStatus>;

export const TaskRunTrigger = z.enum(['schedule', 'catch_up', 'manual', 'event', 'retry']);
export type TaskRunTrigger = z.infer<typeof TaskRunTrigger>;

/** 错误码只有枚举,不含任何正文、模型输出或堆栈(ADR 0033 第 5 节)。 */
export const TaskErrorCode = z.enum([
    'timeout',
    'model_error',
    /** 模型没有给出可展示的回答(空回答,或只有工具调用)。 */
    'empty_answer',
    /** 模型把工具调用写成了无法解析的正文标记。 */
    'tool_call_malformed',
    'approval_rejected',
    'approval_expired',
    'output_failed',
    'config_error',
    'throttled',
    'cancelled',
    'postponed',
    'missed',
    'quiet_hours',
    'overlap',
    'queue_full',
    'over_budget',
    'internal',
]);
export type TaskErrorCode = z.infer<typeof TaskErrorCode>;

export const TaskRun = z.object({
    id: Id,
    taskId: Id,
    trigger: TaskRunTrigger,
    /** 原定的触发时刻;手动运行时为创建时刻。 */
    scheduledFor: IsoDateTime,
    status: TaskRunStatus,
    attempt: z.number().int().min(1),
    errorCode: TaskErrorCode.nullable(),
    /** 任务会话(agent_prompt 的运行在这里);没有时为 null。 */
    sessionId: Id.nullable(),
    startedAt: IsoDateTime.nullable(),
    finishedAt: IsoDateTime.nullable(),
    createdAt: IsoDateTime,
    /**
     * 运行正停在工具审批上时给出待批数量与最早的过期时刻(无人批准就会过期并按拒绝处理);
     * 没有待批审批时为 null。旧服务器不返回。
     */
    waitingApproval: z
        .object({ count: z.number().int().min(1), expiresAt: IsoDateTime })
        .nullable()
        .optional(),
});
export type TaskRun = z.infer<typeof TaskRun>;

export const Task = z.object({
    id: Id,
    name: z.string().min(1).max(80),
    kind: z.enum(['user', 'system']),
    status: z.enum(['draft', 'active', 'completed']),
    enabled: z.boolean(),
    trigger: TaskTrigger,
    action: TaskAction,
    outputs: z.array(TaskOutput),
    policy: TaskPolicy,
    /** 任务本身有问题的提示码:root_revoked = 文件变化触发器引用的授权目录已被撤销;root_missing = 授权还在但磁盘上的目录不存在(目录回来后会自动恢复监听)。没有问题时为 null。 */
    warning: z.enum(['root_revoked', 'root_missing']).nullable().optional(),
    /** 任务被系统停用的原因码(目前只有 plugin_removed:它引用的插件被卸载了);用户重新启用后为 null。旧服务器没有这个字段。 */
    disabledReason: z.enum(['plugin_removed']).nullable().optional(),
    /** 任务按哪个时区解释 cron 与「下一次」(IANA 名,例如 Asia/Shanghai);旧服务器可能没有。 */
    timeZone: z.string().optional(),
    /** 下一次排定的运行时刻;停用、已完成或没有下一次时为 null。 */
    nextRunAt: IsoDateTime.nullable(),
    lastRun: TaskRun.nullable(),
    createdAt: IsoDateTime,
    updatedAt: IsoDateTime,
});
export type Task = z.infer<typeof Task>;

/** `POST /tasks`:新建用户任务。policy 可省略(用默认值:最多 3 次尝试、cron 跳过错过、一次性补跑、最长 10 分钟)。 */
export const TaskCreate = z
    .object({
        name: z.string().trim().min(1).max(80),
        trigger: TaskTrigger,
        action: z.object({ kind: z.literal('agent_prompt'), prompt: z.string().trim().min(1).max(2000) }),
        outputs: z
            .array(TaskOutput)
            .max(3)
            .default([{ kind: 'conversation' }]),
        policy: TaskPolicy.optional(),
        /** false 时建成停用状态,不会排进调度(配置导入用,ADR 0056 第 4 节);省略为启用。 */
        enabled: z.boolean().optional(),
    })
    .strict();
export type TaskCreate = z.infer<typeof TaskCreate>;

/** `PATCH /tasks/{id}`:至少给一个字段。系统任务只能改 enabled、trigger(cron)与 policy。 */
export const TaskPatch = z
    .object({
        name: z.string().trim().min(1).max(80).optional(),
        enabled: z.boolean().optional(),
        trigger: TaskTrigger.optional(),
        policy: TaskPolicy.optional(),
        outputs: z.array(TaskOutput).max(3).optional(),
        action: z.object({ kind: z.literal('agent_prompt'), prompt: z.string().trim().min(1).max(2000) }).optional(),
    })
    .strict()
    .refine((v) => Object.keys(v).length > 0, { message: 'at least one field is required' });
export type TaskPatch = z.infer<typeof TaskPatch>;

export const TaskPage = pageOf(Task);
export const TaskRunPage = pageOf(TaskRun);

/** `GET /tasks/schedule-preview?expression=…`:未来几次触发时刻(用户时区的 cron 展开)。 */
export const TaskSchedulePreview = z.object({
    timeZone: z.string(),
    times: z.array(IsoDateTime),
});
/** `POST /tasks/{id}/webhook-token`:令牌明文只出现在这个响应里,服务器只存哈希。 */
export const TaskWebhookToken = z.object({ token: z.string(), url: z.string() });
export type TaskWebhookToken = z.infer<typeof TaskWebhookToken>;

export type TaskSchedulePreview = z.infer<typeof TaskSchedulePreview>;

/** `POST /tasks/propose`:一句话描述;解析结果只会成为草稿,不会生效(ADR 0036)。 */
/** `POST /tasks/from-plugin-template`:从已启用插件的任务模板建一份草稿(仍要在确认卡上确认,ADR 0040 第 3.3 节)。 */
export const TaskFromPluginTemplate = z
    .object({
        pluginId: z.string().regex(/^[a-z][a-z0-9-]{1,31}$/),
        index: z.number().int().min(0).max(9),
    })
    .strict();
export type TaskFromPluginTemplate = z.infer<typeof TaskFromPluginTemplate>;

/**
 * `POST /tasks/from-skill-template`:从已启用 Skill(内置或插件)的任务模板建一份草稿(ADR 0048 第 1、5 节)。
 * 模板的 `toolSet` 写进草稿的 `policy.toolSet`;草稿同样要在确认卡上确认。`skillId` 是全局 id。
 */
export const TaskFromSkillTemplate = z
    .object({
        skillId: z.string().regex(/^(?:plugin\.[a-z][a-z0-9-]{1,31}\.)?[a-z][a-z0-9-]{1,31}$/),
        index: z.number().int().min(0).max(9),
    })
    .strict();
export type TaskFromSkillTemplate = z.infer<typeof TaskFromSkillTemplate>;

export const TaskPropose = z.object({ text: z.string().trim().min(1).max(500) }).strict();
export type TaskPropose = z.infer<typeof TaskPropose>;

/**
 * 确认卡片上的提示码,客户端据此显示本地化文字:`push_channel`(`channel` 是渠道名)、`no_channel`、
 * `mail_count_only`(新邮件触发只带新邮件数量,不带发件人、主题或正文)。
 */
export const TaskDraftNote = z.object({
    code: z.enum(['push_channel', 'no_channel', 'mail_count_only']),
    channel: z.string().optional(),
});
export type TaskDraftNote = z.infer<typeof TaskDraftNote>;

/** 草稿与提示:`warnings` 是英文说明(兼容旧客户端);`notes` 是同样内容的提示码;`timeZone` 是 cron 与时刻所用的时区。 */
export const TaskDraftResult = z.object({
    task: Task,
    warnings: z.array(z.string()),
    notes: z.array(TaskDraftNote).optional(),
    timeZone: z.string().optional(),
});
export type TaskDraftResult = z.infer<typeof TaskDraftResult>;

/** `POST /tasks/{id}/confirm`:`version` 是确认卡片上展示的草稿的 `updatedAt`,不一致则 409。 */
export const TaskConfirm = z.object({ version: IsoDateTime }).strict();
export type TaskConfirm = z.infer<typeof TaskConfirm>;
