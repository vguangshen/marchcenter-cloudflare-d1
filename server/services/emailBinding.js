import pool from '../config/db.js';
import { createVerificationCode, verificationCodeHash } from '../utils/verificationCode.js';
import { emailServiceState, isValidEmail, readEmailSettings, sendBindingCodeEmail } from './emailService.js';

const BIND_PURPOSE = 'bind_email';
const MAX_ATTEMPTS = 5;
const problem = (status, message) => Object.assign(new Error(message), { status });

async function availableEmail(user, input) {
    const email = typeof input === 'string' ? input.trim().toLowerCase() : '';
    if (!isValidEmail(email) || email.length > 254) throw problem(400, '请输入有效的邮箱地址');
    const [[current]] = await pool.query('SELECT email FROM users WHERE id = ?', [user.id]);
    if (!current) throw problem(404, '用户不存在');
    if (current.email?.trim()) throw problem(409, '账号已绑定邮箱，如需更换请联系管理员');
    const [taken] = await pool.query(`SELECT 1 FROM users WHERE id <> ? AND
        (email = ? COLLATE NOCASE OR username = ? COLLATE NOCASE) LIMIT 1`, [user.id, email, email]);
    if (taken.length) throw problem(409, '该邮箱已被其他账号使用');
    return email;
}

function bindingHash(userId, email, code) {
    return verificationCodeHash(`${userId}\n${email}`, code, BIND_PURPOSE);
}

export async function requestBindingCode(user, address) {
    const email = await availableEmail(user, address);
    const settings = await readEmailSettings();
    if (!emailServiceState(settings).ready) throw problem(503, '邮件服务尚未启用，请联系管理员');
    const code = createVerificationCode();
    const hash = await bindingHash(user.id, email, code);
    const now = Date.now();
    const [reservation] = await pool.query(`INSERT INTO login_verification_codes
        (user_id, purpose, code_hash, requested_at, expires_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id, purpose) DO UPDATE SET code_hash = excluded.code_hash,
        requested_at = excluded.requested_at, expires_at = excluded.expires_at, attempt_count = 0, consumed_at = NULL
        WHERE login_verification_codes.requested_at <= ?`,
    [user.id, BIND_PURPOSE, hash, now, now + settings.codeTtlMinutes * 60000, now - settings.resendSeconds * 1000]);
    if (!reservation.affectedRows) throw problem(429, '验证码发送过于频繁，请稍后重试');
    try {
        await sendBindingCodeEmail({ settings, to: email, username: user.username, code });
    } catch {
        await pool.query('DELETE FROM login_verification_codes WHERE user_id = ? AND purpose = ? AND code_hash = ? AND requested_at = ?',
            [user.id, BIND_PURPOSE, hash, now]);
        throw problem(502, '验证码发送失败，请稍后重试');
    }
    return { retryAfter: settings.resendSeconds, expiresIn: settings.codeTtlMinutes * 60 };
}

export async function bindVerifiedEmail(user, input) {
    const email = await availableEmail(user, input?.email);
    const code = String(input?.code ?? '').trim();
    if (!/^\d{6}$/.test(code)) throw problem(400, '请输入 6 位邮箱验证码');
    const hash = await bindingHash(user.id, email, code);
    const now = Date.now();
    const challenge = 'user_id = ? AND purpose = ? AND consumed_at IS NULL AND expires_at > ? AND attempt_count < ?';
    const params = [user.id, BIND_PURPOSE, now, MAX_ATTEMPTS];
    const [updated] = await pool.batch([
        [`UPDATE users SET email = ? WHERE id = ? AND COALESCE(trim(email), '') = ''
          AND EXISTS (SELECT 1 FROM login_verification_codes WHERE ${challenge} AND code_hash = ?)`,
        [email, user.id, ...params, hash]],
        [`UPDATE login_verification_codes SET attempt_count = attempt_count + 1
          WHERE ${challenge} AND code_hash <> ?`, [...params, hash]],
        [`DELETE FROM login_verification_codes WHERE user_id = ? AND purpose = ? AND code_hash = ?
          AND EXISTS (SELECT 1 FROM users WHERE id = ? AND email = ?)`, [user.id, BIND_PURPOSE, hash, user.id, email]]
    ]);
    if (!updated.affectedRows) throw problem(400, '验证码错误或已过期，请检查邮箱或重新获取');
}
