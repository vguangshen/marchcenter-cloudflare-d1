import React, { useEffect, useId, useState } from 'react';
import { Eye, EyeOff, Loader2, Mail, ShieldCheck } from 'lucide-react';
import { bindMyEmail, changePassword, requestCurrentEmailCode, requestEmailBindingCode } from '../../utils/api';
import { validateEmail, validateNewPassword } from './accountSecurity';

const LABEL = 'mb-1.5 block text-xs font-bold text-slate-600 dark:text-slate-300';
const ERROR = 'min-h-4 text-[11px] font-bold text-red-600 dark:text-red-400';

function useCooldown() {
    const [seconds, setSeconds] = useState(0);
    useEffect(() => {
        if (!seconds) return;
        const timer = setTimeout(() => setSeconds(value => Math.max(0, value - 1)), 1000);
        return () => clearTimeout(timer);
    }, [seconds]);
    return [seconds, setSeconds];
}

const CODE_INPUT = { autoComplete: 'one-time-code', inputMode: 'numeric', maxLength: 6 };

// nested: render without a <form> of its own, for use inside another form.
// currentEmail: the address bound now; replacing it also needs a code sent there.
export function EmailBindForm({ onBound, autoFocus = false, nested = false, currentEmail = '' }) {
    const emailId = useId();
    const codeId = useId();
    const currentCodeId = useId();
    const replacing = Boolean(currentEmail);
    const [email, setEmail] = useState('');
    const [code, setCode] = useState('');
    const [sentTo, setSentTo] = useState('');
    const [retryAfter, setRetryAfter] = useCooldown();
    const [currentCode, setCurrentCode] = useState('');
    const [currentSent, setCurrentSent] = useState(false);
    const [currentRetryAfter, setCurrentRetryAfter] = useCooldown();
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const address = email.trim().toLowerCase();
    const awaitingCode = Boolean(address && sentTo === address);

    const sendCurrent = async () => {
        if (loading || currentRetryAfter) return;
        setLoading(true);
        setError('');
        try {
            const result = await requestCurrentEmailCode();
            setCurrentSent(true);
            setCurrentRetryAfter(Number(result.retryAfter) || 60);
        } catch (requestError) {
            setError(requestError.message || '验证码发送失败');
        } finally {
            setLoading(false);
        }
    };

    const send = async () => {
        if (loading || retryAfter) return;
        const problem = validateEmail(address);
        if (problem) { setError(problem); return; }
        setLoading(true);
        setError('');
        try {
            const result = await requestEmailBindingCode(address);
            setSentTo(address);
            setCode('');
            setRetryAfter(Number(result.retryAfter) || 60);
        } catch (requestError) {
            setError(requestError.message || '验证码发送失败');
        } finally {
            setLoading(false);
        }
    };

    const submit = async event => {
        event?.preventDefault();
        if (loading) return;
        if (replacing && !/^\d{6}$/.test(currentCode)) {
            setError(currentSent ? '请输入当前邮箱收到的 6 位验证码' : '请先发送验证码到当前邮箱');
            return;
        }
        if (!awaitingCode) { await send(); return; }
        if (!/^\d{6}$/.test(code)) { setError('请输入 6 位邮箱验证码'); return; }
        setLoading(true);
        setError('');
        try {
            const user = await bindMyEmail(address, code, replacing ? currentCode : undefined);
            await onBound?.(user);
        } catch (requestError) {
            setError(requestError.message || '邮箱绑定失败');
            setLoading(false);
        }
    };

    // Enter in a field must not submit the surrounding form when nested.
    const Container = nested ? 'div' : 'form';
    const containerProps = nested
        ? { onKeyDown: event => { if (event.key === 'Enter' && event.target.tagName === 'INPUT') submit(event); } }
        : { onSubmit: submit, noValidate: true };
    return (
        <Container {...containerProps} className="space-y-1.5">
            {replacing && <>
                <label className={LABEL} htmlFor={currentCodeId}>当前邮箱验证码</label>
                <div className="flex gap-2">
                    <input id={currentCodeId} {...CODE_INPUT} autoFocus={autoFocus} disabled={loading}
                        className="mc-input mc-input--compact min-w-0 flex-1" value={currentCode} placeholder="6 位数字"
                        onChange={event => { setCurrentCode(event.target.value); setError(''); }} />
                    <button type="button" onClick={sendCurrent} disabled={loading || currentRetryAfter > 0} className="mc-button mc-button--secondary mc-button--compact shrink-0">
                        {currentRetryAfter ? `${currentRetryAfter} 秒` : currentSent ? '重新发送' : '发送验证码'}
                    </button>
                </div>
                <p className="break-all text-[11px] leading-5 text-slate-500 dark:text-slate-400">
                    {currentSent ? `验证码已发送到 ${currentEmail}` : `先向当前邮箱 ${currentEmail} 发送验证码，确认是本人操作。`}
                </p>
            </>}
            <label className={LABEL} htmlFor={emailId}>{replacing ? '新邮箱' : '绑定邮箱'}</label>
            <div className="flex gap-2">
                <div className="relative min-w-0 flex-1">
                    <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input id={emailId} type="email" autoComplete="email" autoFocus={autoFocus && !replacing} disabled={loading}
                        value={email} onChange={event => { setEmail(event.target.value); setCode(''); setError(''); }}
                        className="mc-input mc-input--compact !pl-9" placeholder="用于验证码登录和找回密码" />
                </div>
                <button type="button" onClick={send} disabled={loading || retryAfter > 0} className="mc-button mc-button--secondary mc-button--compact shrink-0">
                    {retryAfter ? `${retryAfter} 秒` : awaitingCode ? '重新发送' : '发送验证码'}
                </button>
            </div>
            {awaitingCode && <>
                <label className={LABEL} htmlFor={codeId}>邮箱验证码</label>
                <div className="flex gap-2">
                    <input id={codeId} {...CODE_INPUT}
                        className="mc-input mc-input--compact min-w-0 flex-1" value={code} placeholder={replacing ? '新邮箱收到的 6 位数字' : '输入邮件中的 6 位数字'}
                        onChange={event => { setCode(event.target.value); setError(''); }} />
                    <button type={nested ? 'button' : 'submit'} onClick={nested ? submit : undefined} disabled={loading} className="mc-button mc-button--secondary mc-button--compact shrink-0">{replacing ? '确认更换' : '确认绑定'}</button>
                </div>
            </>}
            <div className={ERROR} aria-live="polite">{error}</div>
        </Container>
    );
}

export function PasswordChangeForm({ onChanged, submitLabel = '保存新密码', autoFocus = false }) {
    const [password, setPassword] = useState('');
    const [confirm, setConfirm] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');

    const submit = async event => {
        event.preventDefault();
        if (loading) return;
        const problem = validateNewPassword(password, confirm);
        if (problem) { setError(problem); return; }
        setLoading(true);
        setError('');
        try {
            await changePassword({ password });
            await onChanged?.();
        } catch (requestError) {
            setError(requestError.message || '修改密码失败');
            setLoading(false);
        }
    };

    return (
        <form onSubmit={submit} className="space-y-3" noValidate>
            <label className="block">
                <span className={LABEL}>新密码</span>
                <div className="relative">
                    <ShieldCheck className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                    <input autoFocus={autoFocus} type={showPassword ? 'text' : 'password'} autoComplete="new-password"
                        value={password} onChange={event => { setPassword(event.target.value); setError(''); }}
                        className="mc-input mc-input--compact !pl-9 !pr-10" placeholder="6–128 位，不能为 123456" />
                    <button type="button" onClick={() => setShowPassword(value => !value)}
                        aria-label={showPassword ? '隐藏密码' : '显示密码'}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 transition hover:text-indigo-600">
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                </div>
            </label>
            <label className="block">
                <span className={LABEL}>确认新密码</span>
                <input type={showPassword ? 'text' : 'password'} autoComplete="new-password"
                    value={confirm} onChange={event => { setConfirm(event.target.value); setError(''); }}
                    className="mc-input mc-input--compact" placeholder="再次输入" />
            </label>
            <div className={ERROR} aria-live="polite">{error}</div>
            <button type="submit" disabled={loading} className="mc-button mc-button--accent w-full">
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
                {loading ? '正在保存…' : submitLabel}
            </button>
        </form>
    );
}
