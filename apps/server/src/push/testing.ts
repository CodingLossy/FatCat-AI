// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// 只给测试用:浏览器一侧的钥匙与解密,以及一个记录请求的假推送服务(注入为 fetch,不开端口)。
import { createDecipheriv, createECDH, createHmac, randomBytes } from 'node:crypto';
import { b64url, fromB64url, type SubscriptionKeys } from './web-push.js';

const hmac = (key: Uint8Array, data: Uint8Array): Buffer => createHmac('sha256', key).update(data).digest();
const expand = (prk: Uint8Array, info: Uint8Array, length: number): Buffer =>
    hmac(prk, Buffer.concat([info, Buffer.from([1])])).subarray(0, length);

/** 模拟浏览器生成的订阅钥匙。 */
export function newBrowserKeys(): { keys: SubscriptionKeys; privateKey: string } {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    return {
        keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(randomBytes(16)) },
        privateKey: b64url(ecdh.getPrivateKey()),
    };
}

/** 浏览器一侧按 RFC 8291 解密(单记录)。 */
export function decryptPayload(body: Buffer, uaPrivate: string, auth: string): Buffer {
    const salt = body.subarray(0, 16);
    const idLength = body.readUInt8(20);
    const asPublic = body.subarray(21, 21 + idLength);
    const record = body.subarray(21 + idLength);
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(fromB64url(uaPrivate));
    const uaPublic = ecdh.getPublicKey();
    const shared = ecdh.computeSecret(asPublic);
    const prkKey = hmac(fromB64url(auth), shared);
    const ikm = expand(prkKey, Buffer.concat([Buffer.from('WebPush: info\0', 'latin1'), uaPublic, asPublic]), 32);
    const prk = hmac(salt, ikm);
    const cek = expand(prk, Buffer.from('Content-Encoding: aes128gcm\0', 'latin1'), 16);
    const nonce = expand(prk, Buffer.from('Content-Encoding: nonce\0', 'latin1'), 12);
    const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
    decipher.setAuthTag(record.subarray(record.length - 16));
    const plain = Buffer.concat([decipher.update(record.subarray(0, record.length - 16)), decipher.final()]);
    const end = plain.lastIndexOf(2);
    return plain.subarray(0, end);
}

export interface FakePushRequest {
    url: string;
    headers: Record<string, string>;
    body: Buffer;
}

/** 假推送服务:记录每个请求,按 endpoint 返回预设状态(默认 201)。 */
export function fakePushService(statusFor: (url: string) => number = () => 201) {
    const requests: FakePushRequest[] = [];
    const fetchImpl = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = String(input);
        const headers: Record<string, string> = {};
        new Headers(init?.headers).forEach((value, key) => {
            headers[key] = value;
        });
        requests.push({ url, headers, body: Buffer.from(init?.body as Uint8Array) });
        return new Response(null, { status: statusFor(url) });
    };
    return { requests, fetch: fetchImpl as typeof fetch };
}
