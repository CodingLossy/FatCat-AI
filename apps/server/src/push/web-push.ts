// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 尹绪柏 (Theodore Yin)

// Web Push 的两部分密码学(ADR 0045 第 5 节),只用 node:crypto,不引入依赖:
// - 负载加密:RFC 8291(Message Encryption for Web Push)+ RFC 8188 的 aes128gcm 内容编码,单记录。
// - 服务器身份:RFC 8292(VAPID),ES256 签名的 JWT,`Authorization: vapid t=..., k=...`。
import { createECDH, createHmac, createCipheriv, createPrivateKey, randomBytes, sign } from 'node:crypto';

export const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
export const fromB64url = (text: string): Buffer => Buffer.from(text, 'base64url');

/** 浏览器订阅里的两把钥匙:p256dh 是 65 字节未压缩公钥,auth 是 16 字节共享秘密。 */
export interface SubscriptionKeys {
    p256dh: string;
    auth: string;
}

/** 单记录的记录大小;负载远小于它(通知只有通用文字和深链)。 */
const RECORD_SIZE = 4096;
/** 明文上限:记录大小减去 AES-GCM 标签(16)与分隔符(1)。 */
export const MAX_PLAINTEXT_BYTES = RECORD_SIZE - 17;

const hmac = (key: Uint8Array, data: Uint8Array): Buffer => createHmac('sha256', key).update(data).digest();

/** 只取第一块的 HKDF-Expand(输出不超过 32 字节)。 */
const expand = (prk: Uint8Array, info: Uint8Array, length: number): Buffer =>
    hmac(prk, Buffer.concat([info, Buffer.from([1])])).subarray(0, length);

export interface EncryptOptions {
    /** 测试用:固定应用服务器的临时私钥(32 字节)与盐(16 字节),以便对照 RFC 8291 附录 A。 */
    ephemeralPrivateKey?: Uint8Array;
    salt?: Uint8Array;
}

/** 按 RFC 8291 加密,返回 aes128gcm 编码的请求体(头部 + 单个记录)。 */
export function encryptPayload(plaintext: Uint8Array, keys: SubscriptionKeys, options: EncryptOptions = {}): Buffer {
    if (plaintext.length > MAX_PLAINTEXT_BYTES) throw new Error('push payload too large');
    const uaPublic = fromB64url(keys.p256dh);
    const authSecret = fromB64url(keys.auth);
    if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('invalid p256dh key');
    if (authSecret.length !== 16) throw new Error('invalid auth secret');

    const ecdh = createECDH('prime256v1');
    if (options.ephemeralPrivateKey) ecdh.setPrivateKey(Buffer.from(options.ephemeralPrivateKey));
    else ecdh.generateKeys();
    const asPublic = ecdh.getPublicKey();
    const shared = ecdh.computeSecret(uaPublic);
    const salt = options.salt ? Buffer.from(options.salt) : randomBytes(16);

    const prkKey = hmac(authSecret, shared);
    const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'latin1'), uaPublic, asPublic]);
    const ikm = expand(prkKey, keyInfo, 32);
    const prk = hmac(salt, ikm);
    const cek = expand(prk, Buffer.from('Content-Encoding: aes128gcm\0', 'latin1'), 16);
    const nonce = expand(prk, Buffer.from('Content-Encoding: nonce\0', 'latin1'), 12);

    const cipher = createCipheriv('aes-128-gcm', cek, nonce);
    // 0x02:最后一个记录的分隔符,不加填充
    const body = Buffer.concat([cipher.update(Buffer.concat([plaintext, Buffer.from([2])])), cipher.final()]);
    const header = Buffer.alloc(21);
    salt.copy(header, 0);
    header.writeUInt32BE(RECORD_SIZE, 16);
    header.writeUInt8(asPublic.length, 20);
    return Buffer.concat([header, asPublic, body, cipher.getAuthTag()]);
}

/** VAPID 密钥对:私钥只以 32 字节 d 的 base64url 形式存进 secrets。 */
export interface VapidKeys {
    privateKey: string;
    publicKey: string;
}

export function generateVapidKeys(): VapidKeys {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    return { privateKey: b64url(ecdh.getPrivateKey()), publicKey: b64url(ecdh.getPublicKey()) };
}

/** 由私钥算出公钥(65 字节未压缩点的 base64url);私钥无效时抛错。 */
export function vapidPublicKey(privateKey: string): string {
    const d = fromB64url(privateKey);
    if (d.length !== 32) throw new Error('invalid VAPID private key');
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(d);
    return b64url(ecdh.getPublicKey());
}

/**
 * VAPID 的 Authorization 头(RFC 8292 第 3 节)。aud 是推送服务的 origin,exp 最长 24 小时,这里取 12 小时;
 * sub 是联系方式(https: 或 mailto:),这里用项目的源码地址,不含任何用户信息。
 */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, now: Date): string {
    const aud = new URL(endpoint).origin;
    const exp = Math.floor(now.getTime() / 1000) + 12 * 60 * 60;
    const head = b64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
    const claims = b64url(Buffer.from(JSON.stringify({ aud, exp, sub: subject })));
    const pub = fromB64url(keys.publicKey);
    const key = createPrivateKey({
        format: 'jwk',
        key: {
            kty: 'EC',
            crv: 'P-256',
            d: keys.privateKey,
            x: b64url(pub.subarray(1, 33)),
            y: b64url(pub.subarray(33, 65)),
        },
    });
    const signature = sign('sha256', Buffer.from(`${head}.${claims}`), { key, dsaEncoding: 'ieee-p1363' });
    return `vapid t=${head}.${claims}.${b64url(signature)}, k=${keys.publicKey}`;
}
