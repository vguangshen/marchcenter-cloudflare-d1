import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, ImagePlus, KeyRound, Loader2, MailPlus, PencilLine, Save, ShieldCheck, UserRound, X } from 'lucide-react';
import { api, changePassword as requestPasswordChange } from '../../utils/api';
import { notify } from '../../utils/uiFeedback';
import { useModalAccessibility } from '../../hooks/useModalAccessibility';
import { useModalSizeTransition } from '../../hooks/useModalSizeTransition';
import { EmailBindForm } from '../views/AccountSecurityForms';

const MAX_AVATAR_BYTES = 100 * 1024;
const AVATAR_DATA_URL = /^data:image\/(png|jpeg|webp|gif|avif);base64,([A-Za-z0-9+/]+={0,2})$/i;
const AVATAR_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
const ROLE_LABELS = { super_admin: '超级管理员', admin: '管理员', teacher: '教师', student: '学生', user: '学生' };
const profileDraft = user => ({ avatarDataUrl: typeof user?.avatarDataUrl === 'string' ? user.avatarDataUrl : '' });

function avatarBytes(value) {
    const match = AVATAR_DATA_URL.exec(value);
    if (!match) return 0;
    const data = match[2];
    return Math.floor(data.length * 3 / 4) - (data.endsWith('==') ? 2 : Number(data.endsWith('=')));
}

export default function ProfileModal({ isOpen, onClose, onSaved, user }) {
    const [draft, setDraft] = useState(() => profileDraft(user));
    const [saving, setSaving] = useState(false);
    const [password, setPassword] = useState('');
    const [confirmation, setConfirmation] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [changingPassword, setChangingPassword] = useState(false);
    const [passwordError, setPasswordError] = useState('');
    const [passwordSuccess, setPasswordSuccess] = useState('');
    const [error, setError] = useState('');
    const [emailFormOpen, setEmailFormOpen] = useState(false);
    const [refreshPending, setRefreshPending] = useState(null);
    const [refreshing, setRefreshing] = useState(false);
    const userRef = useRef(user);
    userRef.current = user;
    const fileRef = useRef(null);
    const avatarRef = useRef(null);
    const busy = saving || changingPassword || refreshing;
    const close = () => { if (!busy) onClose?.(); };
    const dialogRef = useModalAccessibility(isOpen, close, { initialFocusRef: avatarRef });
    const contentRef = useRef(null);
    useModalSizeTransition(dialogRef, contentRef, { open: isOpen });

    useEffect(() => {
        if (!isOpen) return;
        setDraft(profileDraft(userRef.current));
        setError('');
        setSaving(false);
        setPassword('');
        setConfirmation('');
        setShowPassword(false);
        setChangingPassword(false);
        setPasswordError('');
        setPasswordSuccess('');
        setEmailFormOpen(false);
        setRefreshPending(null);
    }, [isOpen, user?.id]);

    if (!isOpen) return null;
    const username = typeof user?.username === 'string' ? user.username : '';
    const displayName = username || 'mcgo.app 用户';
    const avatarInitial = Array.from(displayName.trim())[0]?.toUpperCase() || 'M';
    const changed = draft.avatarDataUrl !== profileDraft(user).avatarDataUrl;
    const needsEmail = !user?.email;
    const roleLabel = ROLE_LABELS[user?.role] || user?.role || '平台用户';
    const setAvatar = value => { setDraft({ avatarDataUrl: value }); setError(''); };

    const synchronizeSavedUser = async (savedUser, closeAfterRefresh = false) => {
        try {
            await onSaved?.(savedUser);
            setRefreshPending(null);
            if (closeAfterRefresh) onClose?.();
            return true;
        } catch {
            setRefreshPending({ user: savedUser, closeAfterRefresh });
            return false;
        }
    };
    const retryRefresh = async () => {
        if (busy || !refreshPending) return;
        setRefreshing(true);
        try { await synchronizeSavedUser(refreshPending.user, refreshPending.closeAfterRefresh); }
        finally { setRefreshing(false); }
    };

    // The server returns the updated profile; keep the unsaved avatar draft.
    const bindEmail = async boundUser => {
        notify(needsEmail ? '邮箱已绑定' : '邮箱已更换', 'success');
        setEmailFormOpen(false);
        await synchronizeSavedUser(boundUser);
    };

    const chooseFile = event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (!file) return;
        if (!AVATAR_TYPES.has(file.type)) { setError('仅支持 PNG、JPEG、WebP、GIF 或 AVIF 图片'); return; }
        if (file.size > MAX_AVATAR_BYTES) { setError('头像图片不能超过 100KB，请压缩后再上传'); return; }
        const reader = new FileReader();
        reader.onload = () => {
            const dataUrl = String(reader.result || '').trim();
            if (!AVATAR_DATA_URL.test(dataUrl) || avatarBytes(dataUrl) > MAX_AVATAR_BYTES) {
                setError('头像图片不能超过 100KB，请压缩后再上传');
                return;
            }
            setAvatar(dataUrl);
        };
        reader.onerror = () => setError('读取图片失败，请重新选择');
        reader.readAsDataURL(file);
    };

    const save = async event => {
        event.preventDefault();
        if (busy) return;
        if (draft.avatarDataUrl && (!AVATAR_DATA_URL.test(draft.avatarDataUrl) || avatarBytes(draft.avatarDataUrl) > MAX_AVATAR_BYTES)) {
            setError('头像图片不能超过 100KB，请重新选择');
            return;
        }
        setSaving(true);
        setError('');
        let result;
        try {
            result = await api.patch('/users/me/profile', { avatarDataUrl: draft.avatarDataUrl || null }, { fallback: '个人资料保存失败' });
        } catch (requestError) {
            setError(requestError.message || '个人资料保存失败，请稍后重试');
            setSaving(false);
            return;
        }
        notify('个人资料已保存', 'success');
        try { await synchronizeSavedUser(result?.user, true); }
        finally { setSaving(false); }
    };

    const changePassword = async () => {
        if (busy) return;
        setPasswordError('');
        setPasswordSuccess('');
        if (password.length < 6 || password.length > 128) { setPasswordError('新密码长度需为 6–128 位'); return; }
        if (password !== confirmation) { setPasswordError('两次输入的新密码不一致'); return; }
        setChangingPassword(true);
        try {
            await requestPasswordChange({ password });
            setPassword('');
            setConfirmation('');
            setPasswordSuccess('登录密码已更新');
            notify('登录密码已更新', 'success');
        } catch (requestError) {
            setPasswordError(requestError.message || '修改密码失败，请稍后重试');
            setChangingPassword(false);
            return;
        }
        try { await synchronizeSavedUser({ ...user, passwordChangeRecommended: false }); }
        finally { setChangingPassword(false); }
    };

    return (
        <div className="mc-modal-backdrop mc-modal-backdrop--elevated">
            <form ref={dialogRef} onSubmit={save} role="dialog" aria-modal="true" aria-labelledby="profile-modal-title" aria-describedby="profile-modal-description" tabIndex={-1} className="mc-modal mc-modal--medium mc-modal--resizable">
                <div className="mc-modal__header mc-modal__header--dark">
                    <div className="flex min-w-0 items-center gap-3">
                        <div className="rounded-xl border border-white/10 bg-white/10 p-2.5 text-violet-300 backdrop-blur-md"><UserRound className="h-5 w-5" /></div>
                        <div className="min-w-0"><h2 id="profile-modal-title" className="truncate text-lg font-black tracking-tight">个人资料</h2><p id="profile-modal-description" className="mt-0.5 text-xs font-medium text-slate-300">管理您的个人头像与账号安全</p></div>
                    </div>
                    <button type="button" onClick={close} disabled={busy} aria-label="关闭个人资料窗口" className="mc-icon-button mc-modal__close !text-white/60 hover:!bg-white/10 hover:!text-white"><X className="h-5 w-5" /></button>
                </div>
                <div className="mc-modal__body custom-scrollbar">
                    <div ref={contentRef} className="mc-modal__content">
                        {refreshPending && <div className="mc-alert mc-alert--warning mb-4 items-center justify-between" role="status"><span>更改已保存，但账号信息同步失败，请重试刷新。</span><button type="button" disabled={busy} onClick={retryRefresh} className="mc-button mc-button--secondary mc-button--compact">{refreshing ? '刷新中…' : '重试刷新'}</button></div>}
                        <div className="profile-layout">
                            <section className="profile-card profile-card--avatar">
                                <button ref={avatarRef} type="button" onClick={() => fileRef.current?.click()} aria-label="选择个人头像" className="profile-avatar group">
                                    {draft.avatarDataUrl ? <img src={draft.avatarDataUrl} alt="" className="h-full w-full bg-white object-contain p-2" /> : avatarInitial}
                                    <span className="profile-avatar__hint">更换头像</span>
                                </button>
                                <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" className="hidden" onChange={chooseFile} />
                                <p className="profile-name">{displayName}</p>
                                <span className="profile-role">{roleLabel}</span>
                                <div className="profile-avatar-actions">
                                    <button type="button" onClick={() => fileRef.current?.click()} className="mc-button mc-button--secondary mc-button--compact !border-indigo-200 !text-indigo-600 hover:!bg-indigo-50 dark:!border-indigo-800 dark:!text-indigo-300 dark:hover:!bg-indigo-950/60"><ImagePlus className="h-3.5 w-3.5" />选择图片</button>
                                    {draft.avatarDataUrl && <button type="button" onClick={() => setAvatar('')} className="mc-button mc-button--ghost mc-button--compact !text-slate-500">移除</button>}
                                </div>
                                <p className="profile-note">PNG、JPEG、WebP、GIF 或 AVIF，不超过 100KB；保存后显示在右上角。</p>
                            </section>
                            <div className="profile-stack">
                                <section className="profile-card" aria-labelledby="profile-account-title">
                                    <h3 id="profile-account-title" className="profile-card__title"><ShieldCheck aria-hidden="true" className="text-emerald-500" />账号信息</h3>
                                    <dl className="profile-facts">
                                        <div><dt>登录用户名</dt><dd>{username || '未设置'}</dd></div>
                                        <div><dt>登录邮箱</dt><dd>
                                            <span className={user?.email ? 'truncate' : 'truncate text-slate-400'} title={user?.email || undefined}>{user?.email || '未绑定邮箱'}</span>
                                            <button type="button" onClick={() => setEmailFormOpen(open => !open)} aria-expanded={emailFormOpen}
                                                aria-label={emailFormOpen ? '收起' : needsEmail ? '绑定邮箱' : '更换邮箱'} title={emailFormOpen ? '收起' : needsEmail ? '绑定邮箱' : '更换邮箱'}
                                                className="profile-icon-button" data-active={emailFormOpen || undefined}>
                                                {emailFormOpen ? <X aria-hidden="true" /> : needsEmail ? <MailPlus aria-hidden="true" /> : <PencilLine aria-hidden="true" />}
                                            </button>
                                        </dd></div>
                                        <div><dt>当前身份</dt><dd>{roleLabel}</dd></div>
                                        <div><dt>所属班级</dt><dd>{user?.className || '未分配班级'}</dd></div>
                                    </dl>
                                    {emailFormOpen && <div className="profile-email-form">
                                        <EmailBindForm nested autoFocus currentEmail={user?.email || ''} onBound={bindEmail} />
                                        <p className="text-[10px] text-slate-400">验证码会发到新邮箱；绑定后可用它登录和找回密码。</p>
                                    </div>}
                                </section>
                                <section className="profile-card" aria-labelledby="profile-password-title">
                                    <div className="flex items-center justify-between gap-3">
                                        <h3 id="profile-password-title" className="profile-card__title"><KeyRound aria-hidden="true" className="text-violet-500" />登录密码</h3>
                                        <button type="button" onClick={() => setShowPassword(value => !value)} aria-pressed={showPassword}
                                            aria-label={showPassword ? '隐藏密码' : '显示密码'} title={showPassword ? '隐藏密码' : '显示密码'} className="profile-icon-button">
                                            {showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                                        </button>
                                    </div>
                                    {user?.passwordChangeRecommended && <p className="mc-alert mc-alert--warning mt-3 !p-3 text-[11px]">当前使用的是管理员设置的密码，建议尽快设置新密码。</p>}
                                    <div className="mt-3 grid gap-3 sm:grid-cols-2">
                                        <label className="block"><span className="mc-field-label">新密码</span><input type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={password} onChange={event => { setPassword(event.target.value); setPasswordError(''); setPasswordSuccess(''); }} className="mc-input" placeholder="6–128 位" /></label>
                                        <label className="block"><span className="mc-field-label">确认新密码</span><input type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={confirmation} onChange={event => { setConfirmation(event.target.value); setPasswordError(''); setPasswordSuccess(''); }} className="mc-input" placeholder="再次输入新密码" /></label>
                                    </div>
                                    <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                                        <div role={passwordError ? 'alert' : 'status'} className={`min-h-4 text-xs font-bold ${passwordError ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                                            {passwordError || passwordSuccess || <span className="font-medium text-slate-400">更新后，其他设备需要重新登录。</span>}
                                        </div>
                                        <button type="button" onClick={changePassword} disabled={busy || (!password && !confirmation)} className="mc-button mc-button--accent mc-button--compact">{changingPassword ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}{changingPassword ? '正在更新…' : '更新密码'}</button>
                                    </div>
                                </section>
                            </div>
                        </div>
                        {error && <div role="alert" className="mc-alert mc-alert--error mt-5"><span>{error}</span></div>}
                    </div>
                </div>
                <div className="mc-modal__footer"><button type="button" onClick={close} disabled={busy} className="mc-button mc-button--secondary">取消</button><button type="submit" disabled={busy || !changed} className="mc-button mc-button--primary min-w-28">{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}{saving ? '正在保存…' : '保存资料'}</button></div>
            </form>
        </div>
    );
}
