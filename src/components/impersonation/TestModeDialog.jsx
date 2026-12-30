import React, { useId, useRef, useState } from 'react';
import { FlaskConical, Search, X } from 'lucide-react';
import { useModalAccessibility } from '../../hooks/useModalAccessibility';
import { testLoginTargets } from './testLoginTargets';

export default function TestModeDialog({ links, openingKeys, onClose, onLaunch }) {
    const [query, setQuery] = useState('');
    const title = useId();
    const initialFocusRef = useRef(null);
    const dialogRef = useModalAccessibility(true, onClose, { initialFocusRef });
    const targets = testLoginTargets(links, query);

    return (
        <div className="mc-modal-backdrop mc-modal-backdrop--elevated"
            onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
            <section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={title} tabIndex={-1}
                className="mc-modal max-w-lg">
                <div className="mc-modal__header">
                    <div className="flex items-center gap-3">
                        <span className="impersonate-dialog__icon"><FlaskConical className="h-5 w-5" /></span>
                        <div>
                            <h3 id={title} className="text-base font-black text-slate-900 dark:text-white">测试模式</h3>
                            <p className="text-xs text-slate-500 dark:text-slate-400">使用卡片已配置的管理员账号，在新窗口直接登录。</p>
                        </div>
                    </div>
                    <button type="button" onClick={onClose} aria-label="关闭测试模式" className="mc-icon-button mc-modal__close"><X className="h-5 w-5" /></button>
                </div>
                <div className="mc-modal__body space-y-3">
                    <label className="impersonate-search">
                        <Search className="impersonate-search__icon" aria-hidden="true" />
                        <input ref={initialFocusRef} type="search" value={query} autoComplete="off" spellCheck={false}
                            onChange={event => setQuery(event.target.value)} aria-label="搜索测试平台"
                            placeholder="输入平台链接、账号或卡片名称" className="impersonate-search__input" />
                    </label>
                    <p role="status" className="text-xs text-slate-500 dark:text-slate-400">
                        {targets.length ? '可用平台 · ' + targets.length : '没有匹配的平台。请检查搜索内容，或在 Java / .NET 卡片中配置管理员账户服务。'}
                    </p>
                    <div className="max-h-[48vh] space-y-2 overflow-y-auto">
                        {targets.map(({ link, address }) => {
                            const busy = openingKeys.has(`${link.id}:admin-entry:`);
                            return (
                                <button key={link.id} type="button" disabled={busy} onClick={() => onLaunch(link)}
                                    className="flex w-full items-center gap-3 rounded-xl border border-slate-200 p-3 text-left hover:bg-blue-50 disabled:opacity-60 dark:border-slate-700 dark:hover:bg-slate-800">
                                    <span className="min-w-0 flex-1 break-all text-sm font-bold text-slate-800 dark:text-white">
                                        {link.title} · {link.ssoMethod === 'java' ? 'Java' : '.NET'}
                                        <span className="block text-xs font-normal text-slate-500 dark:text-slate-400">{address}</span>
                                        <span className="block text-xs">账号 {link.adminEntryUsername}</span>
                                    </span>
                                    <span className="text-sm font-bold text-blue-500">{busy ? '登录中…' : '直接登录'}</span>
                                </button>
                            );
                        })}
                    </div>
                </div>
            </section>
        </div>
    );
}
