// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// Web Push 订阅(ADR 0045 第 5 节)。打开 / 关闭推送走 PUT /settings 的 push.enabled。
import { createRoute, z } from '@hono/zod-openapi';
import { CreatePushSubscription, Id, PushConfig, PushSubscription, PushTestResult, pageOf } from '@fatcat-ai/shared';
import { requireOwner } from '../auth/middleware.js';
import { ApiError, notFound } from '../errors.js';
import { PushError, type PushService } from '../push/push-service.js';
import { authErrors, json, problem, router } from './common.js';

const configRoute = createRoute({
    method: 'get',
    path: '/push/config',
    tags: ['push'],
    summary: 'Whether push notifications are on, and the VAPID public key (generated on this server the first time)',
    responses: {
        200: json(PushConfig, 'Push config'),
        503: problem('The push key cannot be read or saved'),
        ...authErrors,
    },
});

const listRoute = createRoute({
    method: 'get',
    path: '/push/subscriptions',
    tags: ['push'],
    summary: 'List push subscriptions (push service origin only, never the endpoint or keys)',
    responses: { 200: json(pageOf(PushSubscription), 'Subscriptions'), ...authErrors },
});

const createRouteDef = createRoute({
    method: 'post',
    path: '/push/subscriptions',
    tags: ['push'],
    summary: 'Register this browser for push notifications; the endpoint must be a known browser push service',
    request: { body: { content: { 'application/json': { schema: CreatePushSubscription } }, required: true } },
    responses: {
        201: json(PushSubscription, 'Subscribed'),
        400: problem('The endpoint is not a known browser push service'),
        409: problem('Push notifications are turned off'),
        ...authErrors,
    },
});

const deleteRoute = createRoute({
    method: 'delete',
    path: '/push/subscriptions/{id}',
    tags: ['push'],
    summary: 'Remove a push subscription',
    request: { params: z.object({ id: Id }) },
    responses: { 204: { description: 'Removed' }, 404: problem('Subscription not found'), ...authErrors },
});

const testRoute = createRoute({
    method: 'post',
    path: '/push/test',
    tags: ['push'],
    summary: 'Send a test notification to every subscription of this account',
    responses: {
        200: json(PushTestResult, 'Result'),
        409: problem('Push notifications are turned off'),
        ...authErrors,
    },
});

function toApiError(error: unknown): never {
    if (error instanceof PushError) {
        if (error.code === 'push_disabled') throw new ApiError(409, 'push_disabled', 'Conflict', error.message);
        if (error.code === 'push_endpoint_not_allowed') {
            throw new ApiError(400, 'push_endpoint_not_allowed', 'Bad Request', error.message);
        }
        throw new ApiError(503, 'push_unavailable', 'Service Unavailable', error.message);
    }
    throw error;
}

export function pushRoutes(deps: { push: PushService }) {
    const { push } = deps;
    return router()
        .openapi(configRoute, (c) => {
            const ownerId = requireOwner(c);
            try {
                return c.json(push.config(ownerId), 200);
            } catch (error) {
                return toApiError(error);
            }
        })
        .openapi(listRoute, (c) => {
            const ownerId = requireOwner(c);
            return c.json({ items: push.list(ownerId), nextCursor: null }, 200);
        })
        .openapi(createRouteDef, (c) => {
            const auth = c.get('auth');
            const ownerId = requireOwner(c);
            const deviceId = auth?.kind === 'device' ? auth.deviceId : null;
            try {
                return c.json(push.subscribe(ownerId, c.req.valid('json'), deviceId), 201);
            } catch (error) {
                return toApiError(error);
            }
        })
        .openapi(deleteRoute, (c) => {
            const ownerId = requireOwner(c);
            if (!push.remove(ownerId, c.req.valid('param').id)) throw notFound('Subscription');
            return c.body(null, 204);
        })
        .openapi(testRoute, async (c) => {
            const ownerId = requireOwner(c);
            if (!push.enabled(ownerId))
                toApiError(new PushError('push_disabled', 'Push notifications are turned off.'));
            return c.json(await push.notify(ownerId, 'test', '/settings'), 200);
        });
}
