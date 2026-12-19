import React, { useEffect, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { api } from '../../../utils/api';
import { confirmAction, notify } from '../../../utils/uiFeedback';

/**
 * Super-administrator switch: whether an administrator-chosen password (new
 * account or reset) locks the account once its reminder period ends. Off by
 * default, so users are only reminded. Other user managers read the policy
 * through `onLoaded` to word their reset confirmations.
 */
export default function PasswordPolicySwitch({ editable, onLoaded }) {
    const [policy, setPolicy] = useState(null);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        const controller = new AbortController();
        api.get('/users/password-policy', { signal: controller.signal, retry: 0, fallback: '读取密码策略失败' })
            .then(data => { setPolicy(data); onLoaded?.(data); })
            .catch(() => {});
        return () => controller.abort();
    }, [onLoaded]);

    if (!editable || !policy) return null;
    const { lockEnabled, graceDays } = policy;

    const toggle = async () => {
        const next = !lockEnabled;
        if (next && !await confirmAction({
            title: '开启到期强制改密',
            message: `开启后，使用管理员设置密码（新建账号或重置密码）超过 ${graceDays} 天仍未修改的账号，登录后必须先修改密码才能继续使用。关闭期间已经超期的账号会重新获得 ${graceDays} 天修改期。`,
            confirmText: '开启'
        })) return;
        setSaving(true);
        try {
            const data = await api.patch('/users/password-policy', { lockEnabled: next }, { retry: 0, fallback: '保存密码策略失败' });
            setPolicy(data);
            onLoaded?.(data);
            notify(next ? '已开启到期强制改密' : '已关闭到期强制改密，用户只会收到修改提醒', 'success');
        } catch (error) {
            notify(error.message || '保存密码策略失败', 'error');
        } finally {
            setSaving(false);
        }
    };

    return (
        <button type="button" role="switch" aria-checked={lockEnabled} disabled={saving} onClick={toggle}
            title={lockEnabled
                ? `管理员设置的密码 ${graceDays} 天内未修改将锁定账号，直到用户改密`
                : '管理员设置的密码只提醒修改，不会锁定账号'}
            className="user-toolbar-btn password-policy-switch border border-slate-200 bg-white text-slate-600 transition-colors hover:border-indigo-300 hover:text-indigo-600 disabled:opacity-60">
            <KeyRound className="h-4 w-4" aria-hidden="true" />
            到期强制改密
            <span aria-hidden="true" className="password-policy-switch__track"><span /></span>
        </button>
    );
}
