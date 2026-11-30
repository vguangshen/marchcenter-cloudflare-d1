import { getJwtSecret } from '../config/env.js';

export function createVerificationCode() {
    const values = new Uint32Array(1);
    crypto.getRandomValues(values);
    return String(values[0] % 1_000_000).padStart(6, '0');
}

export async function verificationCodeHash(subject, code, purpose = 'login') {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey('raw', encoder.encode(getJwtSecret()),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(`${purpose}:${subject}:${code}`));
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
