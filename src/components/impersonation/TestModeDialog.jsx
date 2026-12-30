import React, { useEffect, useId, useRef, useState } from 'react';
import { FlaskConical, Search, X } from 'lucide-react';
import { useModalAccessibility } from '../../hooks/useModalAccessibility';
import { externalAddress, matchingLoginTargets, ssoCards, testLoginTargets } from './testLoginTargets';
import { api } from '../../utils/api';

function SsoChoices({ link, account, openingKeys, onSelect }) {
    const [identities, setIdentities] = useState(null);
    useEffect(() => {
        const controller = new AbortController();
        const timer = setTimeout(() => {
            api.get(`/sso/test-identities/${link.id}`, { signal: controller.signal, retry: 0 })
                .then(data => { if (!controller.signal.aborted) setIdentities(data.identities); })
                .catch(() => { if (!controller.signal.aborted) setIdentities(false); });
        }, 250);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [link.id]);
    if (!identities) return <p role="status">{identities === null ? '正在读取我的单点登录账号…' : '无法读取账号，请检查卡片配置后重试。'}</p>;
    const choices = identities.filter(item => !account.trim() || item.accountName === account.trim());
    return (
        <div className="space-y-2 rounded-xl border border-blue-200 p-3">
            <strong>{link.title} · {link.ssoMethod === 'java' ? 'Java' : '.NET'} 单点登录</strong>
            {choices.length === 0 ? <p>该账号未绑定到当前用户。清空账号可查看可用身份。</p> : <>
                <p className="text-xs">沿用卡片登录流程，可能创建或同步班级和账号。</p>
                {choices.map(item => {
                    const key = `${link.id}:${item.loginRole}:${item.studentIndex || ''}`;
                    const busy = openingKeys.has(key);
                    return <button key={key} type="button" disabled={busy} onClick={() => onSelect(link, item.loginRole, item.studentIndex)}
                        className="block w-full break-all rounded-xl bg-blue-600 px-3 py-2 font-bold text-white disabled:opacity-60">
                        {busy ? '登录中…' : '单点登录'} · {item.loginRole === 'teacher' ? '教师' : '学生'} {item.accountName}
                    </button>;
                })}
            </>}
        </div>
    );
}

function ExternalEntry({ value, onChange, account, onAccount, url, children }) {
    const [notice, setNotice] = useState('');
    async function copyAccount() {
        if (!account.trim()) return;
        try {
            await navigator.clipboard.writeText(account.trim());
            setNotice('账号已复制，可在目标平台粘贴。');
        } catch {
            setNotice('浏览器未允许复制，请手动复制账号。');
        }
    }
    const field = 'mt-1 block w-full rounded-xl border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-slate-600';
    return (
        <div className="space-y-3 text-sm text-slate-800 dark:text-slate-100">
            <label className="block">外部平台链接
                <input type="url" className={field} value={value} autoComplete="off" spellCheck={false}
                    placeholder="https://example.com/login" onChange={e => { onChange(e.target.value); setNotice(''); }} />
            </label>
            <label className="block">平台账号（选填）
                <input className={field} value={account} autoComplete="off" spellCheck={false}
                    placeholder="仅填写账号，请勿输入密码" onChange={e => { onAccount(e.target.value); setNotice(''); }} />
            </label>
            {children}
            {url ? (
                <a href={url.href} target="_blank" rel="noopener noreferrer" onClick={copyAccount}
                    className="block break-all rounded-xl border border-slate-300 px-4 py-2 text-center font-bold">
                    {account.trim() ? '复制账号并打开 ' : '打开 '}{url.host}（手动登录）
                </a>
            ) : value.trim() && <p role="alert">请输入完整的 HTTP 或 HTTPS 链接，网址中不能包含登录凭据。</p>}
            <p role="status" className="text-xs text-slate-500 dark:text-slate-400">
                {notice || '手动登录只打开网页，不会请求单点登录。'}
            </p>
        </div>
    );
}

export default function TestModeDialog({ links, openingKeys, onClose, onLaunch, onSso }) {
    const [query, setQuery] = useState('');
    const [external, setExternal] = useState(false);
    const [addressInput, setAddressInput] = useState('');
    const [account, setAccount] = useState('');
    const url = externalAddress(addressInput);
    const cards = ssoCards(links, url);
    function showExternal() {
        if (!external && externalAddress(query)) setAddressInput(query.trim());
        setExternal(true);
    }
    const title = useId();
    const initialFocusRef = useRef(null);
    const dialogRef = useModalAccessibility(true, onClose, { initialFocusRef });
    const targets = external ? matchingLoginTargets(links, url, account) : testLoginTargets(links, query);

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
                            <p className="text-xs text-slate-500 dark:text-slate-400">使用卡片管理员账号，或通过外部链接选择我的单点登录账号。</p>
                        </div>
                    </div>
                    <button type="button" onClick={onClose} aria-label="关闭测试模式" className="mc-icon-button mc-modal__close"><X className="h-5 w-5" /></button>
                </div>
                <div className="mc-modal__body space-y-3">
                    <div className="impersonate-filters__group" role="group" aria-label="选择测试方式">
                        <button type="button" className="impersonate-filter" aria-pressed={!external}
                            data-active={!external || undefined} onClick={() => setExternal(false)}>已配置卡片</button>
                        <button type="button" className="impersonate-filter" aria-pressed={external}
                            data-active={external || undefined} onClick={showExternal}>外部链接</button>
                    </div>
                    {external ? <ExternalEntry value={addressInput} onChange={setAddressInput}
                        account={account} onAccount={setAccount} url={url}>
                        {url && !cards.length && <p role="status">未匹配到 Java / .NET 卡片。请核对完整卡片网址，或在目标平台手动登录。</p>}
                        {cards.map(link => <SsoChoices key={link.id} link={link} account={account} openingKeys={openingKeys}
                            onSelect={(card, role, index) => { onClose(); onSso(card, role, index); }} />)}
                    </ExternalEntry> : (
                    <label className="impersonate-search">
                        <Search className="impersonate-search__icon" aria-hidden="true" />
                        <input ref={initialFocusRef} type="search" value={query} autoComplete="off" spellCheck={false}
                            onChange={event => setQuery(event.target.value)} aria-label="搜索测试平台"
                            placeholder="输入平台链接、账号或卡片名称" className="impersonate-search__input" />
                    </label>)}
                    {(!external || targets.length > 0) && <p role="status" className="text-xs text-slate-500 dark:text-slate-400">
                        {targets.length ? '可用平台 · ' + targets.length : <>没有匹配的卡片。
                            <button type="button" className="font-bold text-blue-500" onClick={showExternal}>改用外部链接</button></>}
                    </p>}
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
