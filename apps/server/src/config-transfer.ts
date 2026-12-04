// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 配置导入导出(ADR 0056 第 4 节)。读和写都走本账户自己能调用的公开接口(在进程内转发请求,带着调用者的会话):
// 角色限制、密钥引用的换算、校验和保存后的通知都和用户在界面上一项一项操作完全一样,不另写一套规则。
// 导入先预览;应用时按顺序调用接口,任何一项失败就把这次已经新增的删掉、已经覆盖的改回去,然后报错。
import {
    AgentInput,
    CONFIG_FORMAT,
    CONFIG_VERSION,
    type ConfigExport,
    ConfigFile,
    type ConfigImportChoice,
    type ConfigImportItem,
    configItemKey,
    McpServerInput,
    ModelProfileInput,
    SettingsPatch,
    TaskCreate,
} from '@fatcat-ai/shared';
import type { Repositories } from '@fatcat-ai/storage';
import { isActiveAdmin } from './auth/middleware.js';
import { ApiError } from './errors.js';
import { memberSecretPrefix, scopeSecretRef } from './member-secrets.js';

/** 以调用者的身份调用一个 /api/v1 接口。 */
export type Dispatch = (method: string, path: string, body?: unknown) => Promise<Response>;

export interface ConfigTransferDeps {
    repos: Pick<Repositories, 'owners' | 'channels'>;
    ownerId: string;
    dispatch: Dispatch;
    appVersion: string;
    now: Date;
    /** 疑似密钥时返回种类,否则 null(ADR 0007 的检测器)。 */
    detectCredential: (value: unknown) => string | null;
}

type Json = Record<string, unknown>;

const pick = (value: Json, keys: readonly string[]): Json =>
    Object.fromEntries(keys.filter((k) => value[k] !== undefined).map((k) => [k, value[k]]));
/** 同 pick,另外去掉 null(接口里这些字段是「可省略」,不接受 null)。 */
const pickSet = (value: Json, keys: readonly string[]): Json =>
    Object.fromEntries(Object.entries(pick(value, keys)).filter(([, v]) => v !== null));

const PROFILE_KEYS = ['label', 'kind', 'baseURL', 'apiKeyRef', 'model', 'purpose', 'contextWindow', 'params', 'vision'];
const AGENT_KEYS = [
    'name',
    'systemPrompt',
    'toolSet',
    'memoryScope',
    'maxDepth',
    'maxSteps',
    'budgetTokens',
    'budgetSeconds',
    'skills',
];
const MCP_KEYS = ['name', 'command', 'args', 'cwd', 'envPassthrough', 'toolRisks'];
const TASK_KEYS = ['name', 'trigger', 'action', 'outputs', 'policy'];
/** 导出的设置:每个账户自己的偏好。网络、插件市场、浏览器、system.open、编码项目不导出。 */
const SETTINGS_KEYS = ['locale', 'theme', 'timeZone', 'memory', 'knowledgeBase', 'skills'];
const VOICE_KEYS = ['autoSend', 'autoSpeak', 'inputMode', 'continuous', 'silenceEndSeconds'];

async function readJson(res: Response): Promise<Json> {
    return (await res.json().catch(() => ({}))) as Json;
}

async function getList(dispatch: Dispatch, path: string): Promise<Json[]> {
    const res = await dispatch('GET', path);
    // 这个账户用不了的(例如旧服务器没有这个接口)按空处理
    if (!res.ok) return [];
    return ((await readJson(res)).items as Json[] | undefined) ?? [];
}

/** 问题响应里给人看的一句话。 */
async function problemText(res: Response): Promise<string> {
    const body = await readJson(res);
    const issues = (body.issues as { path?: unknown[]; message?: string }[] | undefined) ?? [];
    const first = issues[0];
    const detail = typeof body.detail === 'string' ? body.detail : `HTTP ${res.status}`;
    return first?.message ? `${detail} (${(first.path ?? []).join('.')}: ${first.message})` : detail;
}

/** 成员保存的 file: 引用带着自己的前缀;导出时去掉,导入时由接口按导入的账户重新换算。 */
function visibleRef(ownerId: string, ref: unknown): unknown {
    if (typeof ref !== 'string' || !ref.startsWith('file:')) return ref;
    const prefix = memberSecretPrefix(ownerId);
    const name = ref.slice('file:'.length);
    return name.startsWith(prefix) ? `file:${name.slice(prefix.length)}` : ref;
}

/** 一次性触发器的时间已经过了。 */
function onceInPast(trigger: unknown, now: Date): boolean {
    const t = (trigger ?? {}) as Json;
    return t.kind === 'once' && typeof t.at === 'string' && Date.parse(t.at) <= now.getTime();
}

// ───────────────────────────── 导出 ─────────────────────────────

export async function exportConfig(deps: ConfigTransferDeps): Promise<ConfigExport> {
    const { dispatch, ownerId } = deps;
    const removed: string[] = [];
    /** 去掉看起来像密钥的字段,记下来告诉用户。 */
    const scrub = (section: string, name: string, item: Json): Json => {
        if (!deps.detectCredential(item)) return item;
        const out: Json = {};
        for (const [key, value] of Object.entries(item)) {
            if (deps.detectCredential(value)) removed.push(`${section}.${name}.${key}`);
            else out[key] = value;
        }
        return out;
    };

    const profiles = await getList(dispatch, '/models');
    const labelOf = (id: unknown) => (id ? ((profiles.find((p) => p.id === id)?.label as string) ?? null) : null);

    const settingsRes = await dispatch('GET', '/settings');
    const settings = settingsRes.ok ? await readJson(settingsRes) : {};
    const voice = (settings.voice ?? {}) as Json;
    const exportedSettings = scrub('settings', 'settings', {
        ...pick(settings, SETTINGS_KEYS),
        voice: {
            ...pick(voice, VOICE_KEYS),
            defaultSttProfile: labelOf(voice.defaultSttProfileId),
            defaultTtsProfile: labelOf(voice.defaultTtsProfileId),
        },
        defaultChatProfile: labelOf(settings.defaultChatProfileId),
        defaultCheapProfile: labelOf(settings.defaultCheapProfileId),
    });

    const modelProfiles = profiles
        // 管理员共享来的不属于自己,不导出
        .filter((p) => p.readOnly !== true)
        .map((p) =>
            scrub('modelProfiles', String(p.label), {
                ...pick(p, PROFILE_KEYS),
                apiKeyRef: visibleRef(ownerId, p.apiKeyRef) ?? null,
            }),
        );
    const agents = (await getList(dispatch, '/agents'))
        .filter((a) => a.builtin !== true)
        .map((a) =>
            scrub('agents', String(a.name), { ...pick(a, AGENT_KEYS), modelProfile: labelOf(a.modelProfileId) }),
        );
    const mcpServers = (await getList(dispatch, '/mcp/servers')).map((m) =>
        scrub('mcpServers', String(m.name), pickSet(m, MCP_KEYS)),
    );
    const tasks = (await getList(dispatch, '/tasks'))
        // 已经完成的、以及时间已过的一次性任务不再有用,换机器后也建不出来
        .filter((t) => t.kind === 'user' && t.status !== 'completed' && !onceInPast(t.trigger, deps.now))
        .map((t) => scrub('tasks', String(t.name), pick(t, TASK_KEYS)));
    const plugins = (await getList(dispatch, '/plugins')).map((p) => ({ id: p.id, version: p.version }));
    const fsRoots = (await getList(dispatch, '/fs/roots')).map((r) => ({ path: r.path, label: r.label }));
    const codeProjects = (((settings.code as Json | undefined)?.projects as Json[] | undefined) ?? []).map((p) =>
        scrub('machine', String(p.name ?? p.path), pick(p, ['name', 'path', 'commands'])),
    );

    const config: ConfigFile = {
        format: CONFIG_FORMAT,
        version: CONFIG_VERSION,
        exportedAt: deps.now.toISOString(),
        appVersion: deps.appVersion,
        settings: exportedSettings,
        modelProfiles,
        agents,
        mcpServers,
        tasks,
        plugins,
        machine: { fsRoots, codeProjects },
    };
    return { config, removed };
}

// ───────────────────────────── 导入 ─────────────────────────────

interface PlanItem extends ConfigImportItem {
    /** 要发给接口的内容(引用在应用时再换成 id)。 */
    body?: Json;
    /** 同名已存在时它的 id。 */
    existingId?: string;
    /** 代理引用的模型配置档 label。 */
    modelProfile?: string | null;
}

const firstIssue = (error: { issues: { path: PropertyKey[]; message: string }[] }) => {
    const issue = error.issues[0];
    return issue ? `${issue.path.map(String).join('.') || 'value'}: ${issue.message}` : 'invalid';
};

/** 读配置文件、逐项判断状态,得到预览(不改任何东西)。 */
async function plan(deps: ConfigTransferDeps, raw: unknown, choices: Record<string, ConfigImportChoice>) {
    const parsed = ConfigFile.safeParse(raw);
    if (!parsed.success) {
        throw new ApiError(
            400,
            'validation_failed',
            'Bad Request',
            `This is not a FatCat-AI config file: ${firstIssue(parsed.error)}`,
        );
    }
    const file = parsed.data;
    const { dispatch, ownerId } = deps;
    const admin = isActiveAdmin(deps.repos, ownerId);
    const profiles = await getList(dispatch, '/models');
    const ownProfiles = profiles.filter((p) => p.readOnly !== true);
    const agents = (await getList(dispatch, '/agents')).filter((a) => a.builtin !== true);
    const mcp = await getList(dispatch, '/mcp/servers');
    const tasks = (await getList(dispatch, '/tasks')).filter((t) => t.kind === 'user');
    const installed = await getList(dispatch, '/plugins');

    const items: PlanItem[] = [];
    const seen = new Set<string>();
    const add = (item: Omit<PlanItem, 'action'>) => {
        const key = configItemKey(item);
        let status = item.status;
        let reason = item.reason;
        if (seen.has(key)) {
            status = 'invalid';
            reason = 'Another item in the file has the same name.';
        }
        seen.add(key);
        const usable = status === 'new' || status === 'exists';
        const defaultAction: ConfigImportChoice = status === 'new' ? 'import' : 'skip';
        const chosen = choices[key] ?? defaultAction;
        // 只在允许的时候采用选择:新增的可以导入或跳过,已存在的可以跳过或(能覆盖时)覆盖
        const action: ConfigImportChoice = !usable
            ? 'skip'
            : status === 'new'
              ? chosen === 'skip'
                  ? 'skip'
                  : 'import'
              : chosen === 'overwrite' && item.canOverwrite
                ? 'overwrite'
                : 'skip';
        items.push({ ...item, status, ...(reason ? { reason } : {}), action });
    };
    const nameOf = (value: unknown, key: string) => {
        const v = (value as Json | null)?.[key];
        return typeof v === 'string' && v.trim() !== '' ? v : '(unnamed)';
    };

    // 模型配置档
    for (const value of file.modelProfiles) {
        const name = nameOf(value, 'label');
        const body = pick((value ?? {}) as Json, PROFILE_KEYS);
        const check = ModelProfileInput.safeParse(body);
        const existing = ownProfiles.find((p) => p.label === name);
        const base = {
            section: 'modelProfiles' as const,
            name,
            canOverwrite: true,
            body,
            ...(existing ? { existingId: String(existing.id) } : {}),
        };
        if (!check.success) {
            add({ ...base, status: 'invalid', reason: firstIssue(check.error) });
            continue;
        }
        if (check.data.purpose.includes('embed') && !admin) {
            add({ ...base, status: 'admin_required', reason: 'Only an admin can add embedding profiles.' });
            continue;
        }
        try {
            scopeSecretRef(deps.repos, ownerId, check.data.apiKeyRef, 'apiKeyRef');
        } catch (error) {
            const e = error as ApiError;
            add({
                ...base,
                status: e.code === 'admin_required' ? 'admin_required' : 'invalid',
                reason: e.detail ?? e.message,
            });
            continue;
        }
        add({ ...base, status: existing ? 'exists' : 'new' });
    }
    const willHaveProfile = (label: string) =>
        profiles.some((p) => p.label === label) ||
        items.some((i) => i.section === 'modelProfiles' && i.name === label && i.action !== 'skip');

    // 代理
    for (const value of file.agents) {
        const name = nameOf(value, 'name');
        const v = (value ?? {}) as Json;
        const body = pick(v, AGENT_KEYS);
        const modelProfile = typeof v.modelProfile === 'string' ? v.modelProfile : null;
        const check = AgentInput.safeParse(body);
        const existing = agents.find((a) => a.name === name);
        const base = {
            section: 'agents' as const,
            name,
            canOverwrite: true,
            body,
            modelProfile,
            ...(existing ? { existingId: String(existing.id) } : {}),
        };
        if (!check.success) add({ ...base, status: 'invalid', reason: firstIssue(check.error) });
        else if (modelProfile && !willHaveProfile(modelProfile)) {
            add({
                ...base,
                status: 'invalid',
                reason: `Model profile "${modelProfile}" does not exist here and is not being imported.`,
            });
        } else add({ ...base, status: existing ? 'exists' : 'new' });
    }

    // MCP 服务器:只有管理员能加;导入后停用;没有覆盖
    for (const value of file.mcpServers) {
        const name = nameOf(value, 'name');
        const body = { ...pickSet((value ?? {}) as Json, MCP_KEYS), enabled: false };
        const check = McpServerInput.safeParse(body);
        const exists = mcp.some((m) => m.name === name);
        const base = { section: 'mcpServers' as const, name, canOverwrite: false, body };
        if (!check.success) add({ ...base, status: 'invalid', reason: firstIssue(check.error) });
        else if (!admin) add({ ...base, status: 'admin_required', reason: 'Only an admin can add MCP servers.' });
        else add({ ...base, status: exists ? 'exists' : 'new' });
    }

    // 任务:导入后停用。除了格式,再让 POST /tasks 按 dryRun 做一遍同样的检查(时间、工具集等),
    // 这样预览里是 new / exists 的项应用时不会再被拒绝。
    for (const value of file.tasks) {
        const name = nameOf(value, 'name');
        const body = pick((value ?? {}) as Json, TASK_KEYS);
        const check = TaskCreate.safeParse(body);
        let dropped = 0;
        if (check.success) {
            // 指向这里不存在的渠道的输出去掉(渠道 id 换机器后不同);一个不剩时留在任务会话里
            const outputs = check.data.outputs.filter((o) => {
                const keep = o.kind !== 'channel' || deps.repos.channels.get(ownerId, o.channelId) !== null;
                if (!keep) dropped++;
                return keep;
            });
            body.outputs = outputs.length > 0 ? outputs : [{ kind: 'conversation' }];
        }
        const existing = tasks.find((t) => t.name === name);
        const base = {
            section: 'tasks' as const,
            name,
            canOverwrite: true,
            body,
            ...(existing ? { existingId: String(existing.id) } : {}),
        };
        if (!check.success) add({ ...base, status: 'invalid', reason: firstIssue(check.error) });
        else if (
            check.data.trigger.kind === 'file_changed' ||
            (check.data.trigger.kind === 'mail_received' && check.data.trigger.accountId)
        ) {
            // 指向那台机器上的授权文件夹或邮箱账户,这里的 id 不同
            add({
                ...base,
                status: 'manual',
                reason: 'Its trigger refers to a folder or mail account on the other machine; create it again here.',
            });
        } else {
            const res = await dispatch('POST', '/tasks?dryRun=true', { ...body, enabled: false });
            if (!res.ok) {
                const problem = await readJson(res.clone());
                if (problem.reason === 'task_time_past') {
                    add({ ...base, status: 'manual', reason: 'Its one-time run is already in the past.' });
                } else add({ ...base, status: 'invalid', reason: await problemText(res) });
            } else {
                add({
                    ...base,
                    status: existing ? 'exists' : 'new',
                    ...(dropped > 0 ? { reason: 'Outputs to channels that do not exist here are left out.' } : {}),
                });
            }
        }
    }

    // 插件和机器相关的项:只列出来,自己处理
    for (const value of file.plugins) {
        const id = nameOf(value, 'id');
        const version = nameOf(value, 'version');
        const has = installed.find((p) => p.id === id);
        add({
            section: 'plugins',
            name: id,
            status: 'manual',
            canOverwrite: false,
            reason: has
                ? `Already installed (${String(has.version)}).`
                : `Install version ${version} from the plugin market; it asks you to approve its permissions.`,
        });
    }
    for (const value of [...(file.machine?.fsRoots ?? []), ...(file.machine?.codeProjects ?? [])]) {
        add({
            section: 'machine',
            name: nameOf(value, 'path'),
            status: 'manual',
            canOverwrite: false,
            reason: 'This depends on the other machine; add it by hand here if you need it.',
        });
    }

    // 设置最后:默认模型配置档要等配置档导入以后才有 id
    if (file.settings) {
        const s = file.settings as Json;
        const voice = (s.voice ?? {}) as Json;
        const patch = { ...pick(s, SETTINGS_KEYS), voice: pick(voice, VOICE_KEYS) };
        const check = SettingsPatch.safeParse(patch);
        const refs = {
            defaultChatProfile: s.defaultChatProfile,
            defaultCheapProfile: s.defaultCheapProfile,
            defaultSttProfile: voice.defaultSttProfile,
            defaultTtsProfile: voice.defaultTtsProfile,
        };
        // 账户总有自己的设置:和同名项一样默认跳过,要选覆盖才会替换
        add({
            section: 'settings',
            name: 'settings',
            canOverwrite: true,
            body: { patch, refs },
            ...(check.success
                ? {
                      status: 'exists' as const,
                      reason: "Overwriting replaces this account's language, theme, memory and other settings.",
                  }
                : { status: 'invalid' as const, reason: firstIssue(check.error) }),
        });
    }
    return items;
}

const publicItem = (item: PlanItem): ConfigImportItem => ({
    section: item.section,
    name: item.name,
    status: item.status,
    canOverwrite: item.canOverwrite,
    action: item.action,
    ...(item.reason ? { reason: item.reason } : {}),
});

export async function previewImport(
    deps: ConfigTransferDeps,
    raw: unknown,
    choices: Record<string, ConfigImportChoice> = {},
) {
    return (await plan(deps, raw, choices)).map(publicItem);
}

/** 应用导入;任何一项失败就撤销这次的改动并抛错。返回预览项和应用的项数。 */
export async function applyImport(
    deps: ConfigTransferDeps,
    raw: unknown,
    choices: Record<string, ConfigImportChoice> = {},
): Promise<{ items: ConfigImportItem[]; applied: number }> {
    const items = await plan(deps, raw, choices);
    const { dispatch } = deps;
    /** 撤销用:按相反顺序执行。 */
    const undo: { method: string; path: string; body?: unknown }[] = [];
    let applied = 0;

    const call = async (item: PlanItem, method: string, path: string, body?: unknown): Promise<Json> => {
        const res = await dispatch(method, path, body);
        if (!res.ok) {
            const why = await problemText(res);
            throw Object.assign(new Error(why), { item });
        }
        return res.status === 204 ? {} : readJson(res);
    };
    const profileId = async (label: unknown): Promise<string | null> => {
        if (typeof label !== 'string' || label === '') return null;
        const found = (await getList(dispatch, '/models')).find((p) => p.label === label);
        return found ? String(found.id) : null;
    };
    /** 覆盖前先记下原来的值,失败时改回去。 */
    const remember = async (item: PlanItem, path: string, keys: readonly string[], extra: Json = {}) => {
        const before = await call(item, 'GET', path);
        undo.push({ method: 'PATCH', path, body: { ...pick(before, keys), ...extra } });
    };

    try {
        for (const item of items) {
            if (item.action === 'skip' || !item.body) continue;
            if (item.section === 'modelProfiles') {
                if (item.action === 'overwrite' && item.existingId) {
                    const path = `/models/${item.existingId}`;
                    await remember(item, path, PROFILE_KEYS);
                    await call(item, 'PATCH', path, item.body);
                } else {
                    const created = await call(item, 'POST', '/models', item.body);
                    undo.push({ method: 'DELETE', path: `/models/${String(created.id)}` });
                }
            } else if (item.section === 'agents') {
                const body = { ...item.body, modelProfileId: await profileId(item.modelProfile) };
                if (item.action === 'overwrite' && item.existingId) {
                    const path = `/agents/${item.existingId}`;
                    await remember(item, path, [...AGENT_KEYS, 'modelProfileId']);
                    await call(item, 'PATCH', path, body);
                } else {
                    const created = await call(item, 'POST', '/agents', body);
                    undo.push({ method: 'DELETE', path: `/agents/${String(created.id)}` });
                }
            } else if (item.section === 'mcpServers') {
                const created = await call(item, 'POST', '/mcp/servers', item.body);
                undo.push({ method: 'DELETE', path: `/mcp/servers/${String(created.id)}` });
            } else if (item.section === 'tasks') {
                if (item.action === 'overwrite' && item.existingId) {
                    const path = `/tasks/${item.existingId}`;
                    await remember(item, path, ['name', 'trigger', 'action', 'outputs', 'policy', 'enabled']);
                    await call(item, 'PATCH', path, { ...item.body, enabled: false });
                } else {
                    // 直接建成停用状态,不会在中间被调度
                    const created = await call(item, 'POST', '/tasks', { ...item.body, enabled: false });
                    undo.push({ method: 'DELETE', path: `/tasks/${String(created.id)}` });
                }
            } else if (item.section === 'settings') {
                const { patch, refs } = item.body as { patch: Json; refs: Json };
                const before = await call(item, 'GET', '/settings');
                const voiceBefore = (before.voice ?? {}) as Json;
                undo.push({
                    method: 'PUT',
                    path: '/settings',
                    body: {
                        ...pick(before, [...SETTINGS_KEYS, 'defaultChatProfileId', 'defaultCheapProfileId']),
                        voice: pick(voiceBefore, [...VOICE_KEYS, 'defaultSttProfileId', 'defaultTtsProfileId']),
                    },
                });
                const voice = { ...(patch.voice as Json) };
                const ids: Json = {};
                // 只换能在这里找到的配置档;找不到的保持原样
                for (const [key, target] of [
                    ['defaultChatProfile', 'defaultChatProfileId'],
                    ['defaultCheapProfile', 'defaultCheapProfileId'],
                ] as const) {
                    const id = await profileId(refs[key]);
                    if (id) ids[target] = id;
                }
                for (const [key, target] of [
                    ['defaultSttProfile', 'defaultSttProfileId'],
                    ['defaultTtsProfile', 'defaultTtsProfileId'],
                ] as const) {
                    const id = await profileId(refs[key]);
                    if (id) voice[target] = id;
                }
                await call(item, 'PUT', '/settings', { ...patch, ...ids, voice });
            }
            applied++;
        }
    } catch (error) {
        const failed = (error as { item?: PlanItem }).item;
        const undoProblems: string[] = [];
        for (const step of undo.reverse()) {
            const res = await dispatch(step.method, step.path, step.body).catch(() => null);
            if (!res?.ok) undoProblems.push(`${step.method} ${step.path}`);
        }
        const where = failed ? `${failed.section} "${failed.name}"` : 'an item';
        const tail =
            undoProblems.length === 0
                ? 'Nothing was imported.'
                : `Some changes could not be undone (${undoProblems.join(', ')}); check them by hand.`;
        throw new ApiError(
            409,
            'conflict',
            'Conflict',
            `Import stopped at ${where}: ${(error as Error).message} ${tail}`,
        );
    }
    return { items: items.map(publicItem), applied };
}
