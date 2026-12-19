// Shared rules for the account-security reminder (initial/reset password and
// missing email). The server enforces the same deadline in authMiddleware.
export const RESET_DEFAULT_PASSWORD = '123456';
/** sessionStorage prefix for "the reminder was collapsed during this sign-in". */
export const ACCOUNT_REMINDER_COLLAPSED_KEY = 'marchcenter:account-reminder-collapsed:';

/** A new sign-in shows the reminder card again, even if it was collapsed before. */
export function resetAccountReminder() {
    try {
        for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
            const key = sessionStorage.key(index);
            if (key?.startsWith(ACCOUNT_REMINDER_COLLAPSED_KEY)) sessionStorage.removeItem(key);
        }
    } catch { /* storage unavailable: nothing is remembered anyway */ }
}
const DAY_MS = 24 * 60 * 60 * 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// The deadline only matters while the super administrator has the lock
// switched on; otherwise the reminder has no due date and never locks.
export function passwordChangeDue(user, now = Date.now()) {
    if (!user?.passwordChangeRecommended || !user.passwordChangeLockEnabled) return null;
    const due = user.passwordChangeDeadline ? Date.parse(user.passwordChangeDeadline) : NaN;
    return Number.isFinite(due) ? due : now;
}

export function isPasswordChangeEnforced(user, now = Date.now()) {
    // The server never locks an impersonation session (the lock is for the owner).
    if (user?.impersonation) return false;
    if (user?.passwordChangeRecommended && user.passwordChangeEnforced) return true;
    const due = passwordChangeDue(user, now);
    return due !== null && now >= due;
}

export function remainingDaysLabel(due, now = Date.now()) {
    const left = due - now;
    if (left <= 0) return '已到期';
    if (left < DAY_MS) return '今天内到期';
    return `剩余 ${Math.ceil(left / DAY_MS)} 天`;
}

export function validateNewPassword(password, confirm) {
    if (password.length < 6 || password.length > 128) return '新密码长度需为 6–128 位';
    if (password === RESET_DEFAULT_PASSWORD) return '新密码不能继续使用默认密码 123456';
    if (password !== confirm) return '两次输入的新密码不一致';
    return '';
}

export function validateEmail(email) {
    const value = email.trim();
    if (!EMAIL_PATTERN.test(value) || value.length > 254) return '请输入有效的邮箱地址';
    return '';
}
