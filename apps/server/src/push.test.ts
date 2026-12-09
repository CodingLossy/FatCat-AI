// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// ADR 0045 第 5 节:Web Push。用假推送服务验证订阅、加密后的通用文字、深链、失效订阅清理与越权。
import { CreatedPairingCode, DeviceTokens, EgressTargetList, PushConfig, PushPayload } from '@fatcat-ai/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { decryptPayload, fakePushService, newBrowserKeys } from './push/testing.js';
import { VAPID_SECRET_KEY } from './push/push-service.js';
import { createTestServer, jsonBody, sessionFrom, TEST_PASSWORD, type TestServer } from './test-helpers.js';

let s: TestServer;
afterEach(() => s?.cleanup());

const FCM = 'https://fcm.googleapis.com/fcm/send/device-a';
const MOZ = 'https://updates.push.services.mozilla.com/wpush/v2/device-b';

async function boot(statusFor?: (url: string) => number) {
    const fake = fakePushService(statusFor);
    s = await createTestServer({}, { pushFetch: fake.fetch });
    const session = sessionFrom(
        await s.app.request('/api/v1/auth/setup', jsonBody({ username: 'owner', password: TEST_PASSWORD })),
    );
    const call = (method: string, path: string, body?: unknown, bearer?: string) =>
        s.app.request(`/api/v1${path}`, {
            method,
            headers: bearer
                ? { Authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }
                : { cookie: session.cookie, 'X-CSRF-Token': session.csrf, 'content-type': 'application/json' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
    const enable = (enabled: boolean) => call('PUT', '/settings', { push: { enabled } });
    const browser = newBrowserKeys();
    const subscribe = (endpoint: string, bearer?: string) =>
        call('POST', '/push/subscriptions', { endpoint, keys: browser.keys, label: 'phone' }, bearer);
    const ownerId = () => s.repos.owners.primaryAdmin()!;
    return { fake, call, enable, browser, subscribe, ownerId };
}

describe('Web Push', () => {
    it('is off by default: no key is generated and subscribing is refused', async () => {
        const { call, subscribe } = await boot();
        expect(PushConfig.parse(await (await call('GET', '/push/config')).json())).toEqual({
            enabled: false,
            publicKey: null,
        });
        expect(s.secrets.keyNames()).not.toContain(VAPID_SECRET_KEY);
        const res = await subscribe(FCM);
        expect(res.status).toBe(409);
        expect(((await res.json()) as { code: string }).code).toBe('push_disabled');
        expect((await call('POST', '/push/test')).status).toBe(409);
    });

    it('generates the VAPID key once, stores it in secrets.yaml and never logs it', async () => {
        const { call, enable } = await boot();
        await enable(true);
        const first = PushConfig.parse(await (await call('GET', '/push/config')).json());
        expect(first.enabled).toBe(true);
        expect(first.publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);
        expect(s.secrets.keyNames()).toContain(VAPID_SECRET_KEY);
        const second = PushConfig.parse(await (await call('GET', '/push/config')).json());
        expect(second.publicKey).toBe(first.publicKey);
        const privateKey = s.secrets.resolve(`file:${VAPID_SECRET_KEY}`)!;
        expect(s.logs.join('')).not.toContain(privateKey);
    });

    it('only accepts endpoints of known browser push services', async () => {
        const { enable, subscribe } = await boot();
        await enable(true);
        for (const bad of [
            'https://127.0.0.1/push',
            'https://example.com/fcm.googleapis.com',
            'https://fcm.googleapis.com.evil.example/x',
            'https://user:pw@fcm.googleapis.com/x',
            'https://fcm.googleapis.com:8443/x',
        ]) {
            const res = await subscribe(bad);
            expect([400]).toContain(res.status);
        }
        expect((await subscribe('http://fcm.googleapis.com/x')).status).toBe(400);
        expect((await subscribe(FCM)).status).toBe(201);
        expect((await subscribe(MOZ)).status).toBe(201);
    });

    it('sends only generic text and a same-site link, encrypted for the browser', async () => {
        const { fake, call, enable, browser, subscribe } = await boot();
        await enable(true);
        await subscribe(FCM);
        const res = await call('POST', '/push/test');
        expect(await res.json()).toEqual({ sent: 1, failed: 0, removed: 0 });
        const [req] = fake.requests;
        expect(req!.url).toBe(FCM);
        expect(req!.headers['content-encoding']).toBe('aes128gcm');
        expect(req!.headers.authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
        expect(req!.headers.ttl).toBe('3600');
        const payload = PushPayload.parse(
            JSON.parse(decryptPayload(req!.body, browser.privateKey, browser.keys.auth).toString()),
        );
        expect(payload).toEqual({ kind: 'test', title: 'FatCat-AI', body: '这是一条测试通知', url: '/settings' });
        const list = (await (await call('GET', '/push/subscriptions')).json()) as {
            items: Array<Record<string, unknown>>;
        };
        expect(list.items).toHaveLength(1);
        expect(list.items[0]).toMatchObject({ label: 'phone', origin: 'https://fcm.googleapis.com', deviceId: null });
        expect(list.items[0]!.lastSuccessAt).not.toBeNull();
        // 列表不回显 endpoint 与钥匙
        expect(JSON.stringify(list)).not.toContain('device-a');
        expect(JSON.stringify(list)).not.toContain(browser.keys.auth);
    });

    it('notifies on approval requests with a link to the session and nothing else', async () => {
        const { fake, enable, browser, subscribe, ownerId } = await boot();
        await enable(true);
        await subscribe(FCM);
        s.bus.publish(ownerId(), {
            seq: 1,
            at: new Date().toISOString(),
            sessionId: '01JAAAAAAAAAAAAAAAAAAAAAAA',
            event: {
                type: 'approval-required',
                runId: '01JBBBBBBBBBBBBBBBBBBBBBBB',
                callId: 'c1',
                summary: 'Send mail to secret@example.com about the merger',
            },
        });
        await expect.poll(() => fake.requests.length).toBe(1);
        const text = decryptPayload(fake.requests[0]!.body, browser.privateKey, browser.keys.auth).toString();
        expect(PushPayload.parse(JSON.parse(text))).toMatchObject({
            kind: 'approval',
            url: '/s/01JAAAAAAAAAAAAAAAAAAAAAAA',
        });
        expect(text).not.toContain('secret@example.com');
        expect(text).not.toContain('merger');
    });

    it('does not send anything once push is turned off again', async () => {
        const { fake, call, enable, subscribe, ownerId } = await boot();
        await enable(true);
        await subscribe(FCM);
        await enable(false);
        s.bus.publish(ownerId(), {
            seq: 1,
            at: new Date().toISOString(),
            sessionId: null,
            event: { type: 'approval-required', runId: '01JBBBBBBBBBBBBBBBBBBBBBBB', callId: 'c1', summary: 'x' },
        });
        await new Promise((r) => setTimeout(r, 20));
        expect(fake.requests).toHaveLength(0);
        expect((await call('POST', '/push/test')).status).toBe(409);
        // 关闭时外连清单仍列出推送服务,但标为未使用
        const egress = EgressTargetList.parse(await (await call('GET', '/settings/egress-targets')).json());
        expect(egress.targets.filter((t) => t.category === 'push')).toEqual([
            expect.objectContaining({ origin: 'https://fcm.googleapis.com', enabled: false }),
        ]);
    });

    it('drops subscriptions the push service reports as gone (404 / 410)', async () => {
        const { call, enable, subscribe } = await boot((url) => (url === MOZ ? 410 : 201));
        await enable(true);
        await subscribe(FCM);
        await subscribe(MOZ);
        expect(await (await call('POST', '/push/test')).json()).toEqual({ sent: 1, failed: 0, removed: 1 });
        const list = (await (await call('GET', '/push/subscriptions')).json()) as { items: unknown[] };
        expect(list.items).toHaveLength(1);
    });

    it('ties a device subscription to the device and forgets it when the device is revoked', async () => {
        const { call, enable, subscribe } = await boot();
        await enable(true);
        const code = CreatedPairingCode.parse(await (await call('POST', '/devices/pairing-codes')).json()).code;
        const tokens = DeviceTokens.parse(
            await (await s.app.request('/api/v1/devices/pair', jsonBody({ code, name: 'phone' }))).json(),
        );
        const created = (await (await subscribe(FCM, tokens.accessToken)).json()) as { deviceId: string };
        expect(created.deviceId).toBe(tokens.device.id);
        expect((await call('DELETE', `/devices/${tokens.device.id}`)).status).toBe(204);
        const list = (await (await call('GET', '/push/subscriptions')).json()) as { items: unknown[] };
        expect(list.items).toHaveLength(0);
    });

    it('keeps accounts apart: a member cannot see, delete or trigger the owner’s subscriptions', async () => {
        const { call, enable, subscribe, fake } = await boot();
        await enable(true);
        const created = (await (await subscribe(FCM)).json()) as { id: string };
        const { code } = (await (await call('POST', '/admin/users/invites')).json()) as { code: string };
        const member = sessionFrom(
            await s.app.request(
                '/api/v1/auth/invite/accept',
                jsonBody({ code, username: 'kid', password: TEST_PASSWORD }),
            ),
        );
        const asMember = (method: string, path: string) =>
            s.app.request(`/api/v1${path}`, {
                method,
                headers: { cookie: member.cookie, 'X-CSRF-Token': member.csrf },
            });
        const list = (await (await asMember('GET', '/push/subscriptions')).json()) as { items: unknown[] };
        expect(list.items).toHaveLength(0);
        expect((await asMember('DELETE', `/push/subscriptions/${created.id}`)).status).toBe(404);
        // 成员自己没打开推送:测试通知被拒绝,也不会发到业主的设备
        expect((await asMember('POST', '/push/test')).status).toBe(409);
        expect(fake.requests).toHaveLength(0);
        expect((await call('DELETE', `/push/subscriptions/${created.id}`)).status).toBe(204);
    });
});
