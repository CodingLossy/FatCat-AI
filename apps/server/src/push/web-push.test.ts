// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

import { createECDH, createPublicKey, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptPayload, newBrowserKeys } from './testing.js';
import {
    b64url,
    encryptPayload,
    fromB64url,
    generateVapidKeys,
    MAX_PLAINTEXT_BYTES,
    vapidAuthorization,
    vapidPublicKey,
} from './web-push.js';

// RFC 8291 附录 A 的测试向量
const RFC = {
    plaintext: 'When I grow up, I want to be a watermelon',
    asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
    uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
    uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    salt: 'DGv6ra1nlYgDCS1FRnbzlw',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
    body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

describe('encryptPayload (RFC 8291)', () => {
    it('matches the RFC 8291 appendix A test vector', () => {
        const body = encryptPayload(
            Buffer.from(RFC.plaintext),
            { p256dh: RFC.uaPublic, auth: RFC.auth },
            { ephemeralPrivateKey: fromB64url(RFC.asPrivate), salt: fromB64url(RFC.salt) },
        );
        expect(b64url(body)).toBe(RFC.body);
        expect(decryptPayload(body, RFC.uaPrivate, RFC.auth).toString()).toBe(RFC.plaintext);
    });

    it('uses a fresh key and salt every time and round-trips', () => {
        const browser = newBrowserKeys();
        const a = encryptPayload(Buffer.from('{"t":1}'), browser.keys);
        const b = encryptPayload(Buffer.from('{"t":1}'), browser.keys);
        expect(a.equals(b)).toBe(false);
        expect(decryptPayload(a, browser.privateKey, browser.keys.auth).toString()).toBe('{"t":1}');
    });

    it('rejects bad keys and payloads that do not fit one record', () => {
        const browser = newBrowserKeys();
        expect(() => encryptPayload(Buffer.from('x'), { ...browser.keys, auth: b64url(Buffer.alloc(8)) })).toThrow(
            /auth/,
        );
        expect(() => encryptPayload(Buffer.from('x'), { ...browser.keys, p256dh: b64url(Buffer.alloc(65)) })).toThrow(
            /p256dh/,
        );
        expect(() => encryptPayload(Buffer.alloc(MAX_PLAINTEXT_BYTES + 1), browser.keys)).toThrow(/too large/);
    });
});

describe('VAPID (RFC 8292)', () => {
    it('signs an ES256 JWT for the push service origin that the public key verifies', () => {
        const keys = generateVapidKeys();
        expect(vapidPublicKey(keys.privateKey)).toBe(keys.publicKey);
        const now = new Date('2026-12-09T00:00:00Z');
        const header = vapidAuthorization(
            'https://fcm.googleapis.com/fcm/send/abc?x=1',
            keys,
            'https://example.org/src',
            now,
        );
        const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
        expect(match).not.toBeNull();
        const [, head, claims, signature, k] = match!;
        expect(k).toBe(keys.publicKey);
        expect(JSON.parse(fromB64url(head!).toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
        expect(JSON.parse(fromB64url(claims!).toString())).toEqual({
            aud: 'https://fcm.googleapis.com',
            exp: now.getTime() / 1000 + 12 * 3600,
            sub: 'https://example.org/src',
        });
        const pub = fromB64url(keys.publicKey);
        const key = createPublicKey({
            format: 'jwk',
            key: { kty: 'EC', crv: 'P-256', x: b64url(pub.subarray(1, 33)), y: b64url(pub.subarray(33)) },
        });
        expect(
            verify(
                'sha256',
                Buffer.from(`${head}.${claims}`),
                { key, dsaEncoding: 'ieee-p1363' },
                fromB64url(signature!),
            ),
        ).toBe(true);
    });

    it('rejects a private key of the wrong length', () => {
        expect(() => vapidPublicKey(b64url(Buffer.alloc(16)))).toThrow(/VAPID/);
        // 不是 0 的 32 字节随机数一定是合法私钥
        const ecdh = createECDH('prime256v1');
        ecdh.generateKeys();
        expect(vapidPublicKey(b64url(ecdh.getPrivateKey()))).toBe(b64url(ecdh.getPublicKey()));
    });
});
