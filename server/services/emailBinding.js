import pool from '../config/db.js';
import { createVerificationCode, verificationCodeHash } from '../utils/verificationCode.js';
import {
    emailServiceState, isValidEmail, readEmailSettings, sendBindingCodeEmail, sendCurrentEmailCodeEmail
} from './emailService.js';

// A new address proves itself with a 'bind_email' code. Replacing a bound
// address also needs a 'confirm_email_change' code sent to the current one, so
// a borrowed session alone cannot move account recovery to another inbox.
const BIND_PURPOSE = 'bind_email';
const CURRENT_PURPOSE = 'confirm_email_change';
const MAX_ATTEMPTS = 5;
const problem = (status, message) => Object.assign(new Error(message), { status });
const normalizedEmail = input => (typeof input === 'string' ? input.trim().toLowerCase() : '');

async function currentEmail(user) {
    const [[row]] = await pool.query('SELECT email FROM users WHERE id = ?', [user.id]);
    if (!row) throw problem(404, '用户不存在');
    return normalizedEmail(row.email);
}

async function availableEmail(user, input) {
    const email = normalizedEmail(input);
    if (!isValidEmail(email) || email.length > 254) throw problem(400, '请输入有效的邮箱地址');
    const current = await currentEmail(user);
    if (current === email) throw problem(400, '新邮箱与当前绑定邮箱相同');
    const [taken] = await pool.query(`SELECT 1 FROM users WHERE id <> ? AND
        (email = ? COLLATE NOCASE OR username = ? COLLATE NOCASE) LIMIT 1`, [user.id, email, email]);
    if (taken.length) throw problem(409, '该邮箱已被其他账号使用');
    return { email, current };
}

const codeHash = (purpose, userId, email, code) => verificationCodeHash(`${userId}\n${email}`, code, purpose);

async function sendCode(user, purpose, email, deliver) {
    const settings = await readEmailSettings();
    if (!emailServiceState(settings).ready) throw problem(503, '邮件服务尚未启用，请联系管理员');
    const code = createVerificationCode();
    const hash = await codeHash(purpose, user.id, email, code);
    const now = Date.now();
    const [reservation] = await pool.query(`INSERT INTO login_verification_codes
        (user_id, purpose, code_hash, requested_at, expires_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id, purpose) DO UPDATE SET code_hash = excluded.code_hash,
        requested_at = excluded.requested_at, expires_at = excluded.expires_at, attempt_count = 0, consumed_at = NULL
        WHERE login_verification_codes.requested_at <= ?`,
    [user.id, purpose, hash, now, now + settings.codeTtlMinutes * 60000, now - settings.resendSeconds * 1000]);
    if (!reservation.affectedRows) throw problem(429, '验证码发送过于频繁，请稍后重试');
    try {
        await deliver({ settings, to: email, username: user.username, code });
    } catch {
        await pool.query('DELETE FROM login_verification_codes WHERE user_id = ? AND purpose = ? AND code_hash = ? AND requested_at = ?',
            [user.id, purpose, hash, now]);
        throw problem(502, '验证码发送失败，请稍后重试');
    }
    return { retryAfter: settings.resendSeconds, expiresIn: settings.codeTtlMinutes * 60 };
}

export async function requestBindingCode(user, address) {
    const { email } = await availableEmail(user, address);
    return sendCode(user, BIND_PURPOSE, email, sendBindingCodeEmail);
}

/** Sends a code to the address the account is bound to now, to approve replacing it. */
export async function requestCurrentEmailCode(user) {
    const current = await currentEmail(user);
    if (!current) throw problem(400, '账号尚未绑定邮箱，可直接绑定');
    return sendCode(user, CURRENT_PURPOSE, current, sendCurrentEmailCodeEmail);
}

const CHALLENGE = 'user_id = ? AND purpose = ? AND consumed_at IS NULL AND expires_at > ? AND attempt_count < ?';
const challengeParams = (userId, purpose, now) => [userId, purpose, now, MAX_ATTEMPTS];
const codeMatches = (purpose, hash, userId, now) => [
    `EXISTS (SELECT 1 FROM login_verification_codes WHERE ${CHALLENGE} AND code_hash = ?)`,
    [...challengeParams(userId, purpose, now), hash]
];
const countMiss = (purpose, hash, userId, now) => [
    `UPDATE login_verification_codes SET attempt_count = attempt_count + 1 WHERE ${CHALLENGE} AND code_hash <> ?`,
    [...challengeParams(userId, purpose, now), hash]
];

export async function bindVerifiedEmail(user, input) {
    const { email, current } = await availableEmail(user, input?.email);
    const code = String(input?.code ?? '').trim();
    const currentCode = String(input?.currentCode ?? '').trim();
    if (current && !/^\d{6}$/.test(currentCode)) throw problem(400, '请输入当前邮箱收到的 6 位验证码');
    if (!/^\d{6}$/.test(code)) throw problem(400, '请输入新邮箱收到的 6 位验证码');
    const now = Date.now();
    const newHash = await codeHash(BIND_PURPOSE, user.id, email, code);

    if (current) {
        // Check the current-address code first so a wrong one gets its own message.
        const currentHash = await codeHash(CURRENT_PURPOSE, user.id, current, currentCode);
        const [match, miss] = [codeMatches(CURRENT_PURPOSE, currentHash, user.id, now), countMiss(CURRENT_PURPOSE, currentHash, user.id, now)];
        const [[found]] = await pool.query(`SELECT ${match[0]} AS ok`, match[1]);
        if (!found?.ok) {
            await pool.query(...miss);
            throw problem(400, '当前邮箱验证码错误或已过期，请重新获取');
        }
        const newMatch = codeMatches(BIND_PURPOSE, newHash, user.id, now);
        const [updated] = await pool.batch([
            // Both codes and the address being replaced are rechecked together.
            [`UPDATE users SET email = ? WHERE id = ? AND lower(trim(email)) = ? AND ${match[0]} AND ${newMatch[0]}`,
                [email, user.id, current, ...match[1], ...newMatch[1]]],
            countMiss(BIND_PURPOSE, newHash, user.id, now),
            [`DELETE FROM login_verification_codes WHERE user_id = ? AND purpose IN (?, ?)
              AND EXISTS (SELECT 1 FROM users WHERE id = ? AND email = ?)`, [user.id, BIND_PURPOSE, CURRENT_PURPOSE, user.id, email]]
        ]);
        if (!updated.affectedRows) throw problem(400, '新邮箱验证码错误或已过期，请检查邮箱或重新获取');
        return;
    }

    const newMatch = codeMatches(BIND_PURPOSE, newHash, user.id, now);
    const [updated] = await pool.batch([
        [`UPDATE users SET email = ? WHERE id = ? AND COALESCE(trim(email), '') = '' AND ${newMatch[0]}`,
            [email, user.id, ...newMatch[1]]],
        countMiss(BIND_PURPOSE, newHash, user.id, now),
        [`DELETE FROM login_verification_codes WHERE user_id = ? AND purpose = ?
          AND EXISTS (SELECT 1 FROM users WHERE id = ? AND email = ?)`, [user.id, BIND_PURPOSE, user.id, email]]
    ]);
    if (!updated.affectedRows) throw problem(400, '验证码错误或已过期，请检查邮箱或重新获取');
}
