import React, { useRef, useState } from 'react';
import { CalendarClock, Edit2, Plus, Save, Sparkles, X } from 'lucide-react';
import { THEMES } from '../../constants/themes';
import { SYSTEM_ICONS } from '../../constants/icons';
import { GLASS_INPUT } from '../../constants/config';
import { normalizeCardStyle } from '../../constants/cardStyles';
import { notify } from '../../utils/uiFeedback';
import { inputTimeFromStored, storedTimeFromInput } from '../../utils/permissionTime';
import { useModalAccessibility } from '../../hooks/useModalAccessibility';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import CardStylePicker from './CardStylePicker';
import SuggestionInput from './SuggestionInput';

const ICON_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'];
const LABEL = 'mb-1 block text-xs font-bold text-slate-500';
const INPUT = `w-full rounded-xl px-3 py-2 text-sm ${GLASS_INPUT}`;

const PLAIN_COLORS = { transparent: '透明', white: '白色' };

function Swatches({ label, value, onChange }) {
    return (
        <div>
            <span className={LABEL}>{label}</span>
            <div role="group" aria-label={label} className="flex items-center gap-3 overflow-x-auto px-2 py-3 custom-scrollbar">
                {['transparent', 'white', ...Object.keys(THEMES)].map(key => (
                    <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}
                        aria-label={THEMES[key]?.label || PLAIN_COLORS[key]} title={THEMES[key]?.label || PLAIN_COLORS[key]}
                        className={`h-8 w-8 shrink-0 rounded-full border transition ${THEMES[key] ? `border-transparent bg-gradient-to-br ${THEMES[key].gradient}`
                            : key === 'white' ? 'edit-logo-white-surface border-slate-300 bg-white' : 'border-dashed border-slate-400 bg-transparent'} ${value === key ? 'scale-110 ring-2 ring-indigo-400 ring-offset-2' : 'opacity-70 hover:opacity-100'}`} />
                ))}
            </div>
        </div>
    );
}

/** An administrator's own card: a plain link, or another entry to a free-login card they were granted. */
export default function AdminCardModal({ onClose, onSave, card, categories, titles, sources }) {
    const [form, setForm] = useState(() => ({
        title: card?.title ?? '', category: card?.category ?? '', statusText: card?.statusText ?? '长期开放',
        description: card?.description ?? '', url: card?.url ?? '', sourceId: '', color: card?.color || 'blue',
        logoBackground: card?.logoBackground || 'transparent', cardStyle: normalizeCardStyle(card?.cardStyle),
        customIcon: card?.customIcon ?? '', unlockTime: inputTimeFromStored(card?.unlockTime), lockTime: inputTimeFromStored(card?.lockTime)
    }));
    const [entry, setEntry] = useState('link');
    const [saving, setSaving] = useState(false);
    const file = useRef(null);
    const { requestClose, guardProps } = useUnsavedChangesGuard(true, form, onClose);
    const dialog = useModalAccessibility(true, requestClose);
    const set = (key, value) => setForm(previous => ({ ...previous, [key]: value }));
    const freeLogin = card ? Boolean(card.ssoMethod) : entry === 'login';
    const source = sources.find(item => String(item.id) === form.sourceId);
    const ready = Boolean(form.title.trim() && (freeLogin ? card || source : form.url.trim()));

    const pickFile = event => {
        const picked = event.target.files[0];
        event.target.value = '';
        if (!picked) return;
        if (!ICON_TYPES.includes(picked.type) || picked.size > 100 * 1024) {
            notify('请选择 100KB 以内的 PNG、JPEG、WebP、GIF 或 AVIF 图片', 'warning');
            return;
        }
        const reader = new FileReader();
        reader.onload = () => set('customIcon', String(reader.result));
        reader.readAsDataURL(picked);
    };

    const save = async () => {
        let times;
        try {
            times = {
                unlockTime: storedTimeFromInput(form.unlockTime, card?.unlockTime),
                lockTime: storedTimeFromInput(form.lockTime, card?.lockTime)
            };
        } catch {
            notify('请填写有效的开放时间', 'warning');
            return;
        }
        setSaving(true);
        try { await onSave({ ...form, ...times, sourceId: !card && freeLogin ? Number(form.sourceId) : undefined }); }
        finally { setSaving(false); }
    };

    return (
        <div className="mc-modal-backdrop">
            <div ref={dialog} {...guardProps} role="dialog" aria-modal="true" aria-labelledby="admin-card-title" tabIndex={-1} className="edit-competition-modal mc-modal max-w-lg">
                <div className="edit-competition-modal__header mc-modal__header">
                    <h3 id="admin-card-title" className="flex items-center gap-2 text-base font-bold text-slate-800">
                        {card ? <Edit2 className="h-5 w-5 text-indigo-500" /> : <Plus className="h-5 w-5 text-indigo-500" />}
                        {card ? '编辑竞赛卡片' : '创建竞赛卡片'}
                    </h3>
                    <button type="button" onClick={requestClose} aria-label="关闭竞赛卡片窗口" className="mc-icon-button mc-modal__close"><X className="h-5 w-5" /></button>
                </div>

                <div className="edit-competition-modal__body mc-modal__body custom-scrollbar space-y-5 sm:p-6">
                    <div className="grid grid-cols-2 gap-4">
                        <div className="min-w-0">
                            <span className={LABEL}>竞赛名称</span>
                            <SuggestionInput label="竞赛名称" value={form.title} onChange={value => set('title', value)} suggestions={titles} placeholder="填写竞赛名称" newHint="使用新名称" />
                        </div>
                        <div className="min-w-0">
                            <span className={LABEL}>分类</span>
                            <SuggestionInput label="分类" value={form.category} onChange={value => set('category', value)} suggestions={categories} placeholder="默认" newHint="新建分类" />
                        </div>
                    </div>

                    {!card && (
                        <div>
                            <span className={LABEL}>进入方式</span>
                            <div role="group" aria-label="进入方式" className="grid grid-cols-2 gap-2">
                                {[['link', '普通链接'], ['login', '免密登录']].map(([key, label]) => (
                                    <button key={key} type="button" aria-pressed={entry === key} onClick={() => setEntry(key)}
                                        className={`mc-button ${entry === key ? 'mc-button--primary' : 'mc-button--secondary'}`}>{label}</button>
                                ))}
                            </div>
                        </div>
                    )}
                    {!freeLogin ? (
                        <label className="block">
                            <span className={LABEL}>跳转链接</span>
                            <input value={form.url} onChange={event => set('url', event.target.value)} placeholder="https://..." className={`${INPUT} font-mono`} />
                        </label>
                    ) : card ? (
                        <p className="text-xs leading-relaxed text-slate-500">免密登录地址不能修改。需要换系统时，请新建一张卡片。</p>
                    ) : (
                        <label className="block">
                            <span className={LABEL}>沿用哪张卡片的系统</span>
                            <select value={form.sourceId} onChange={event => set('sourceId', event.target.value)} className={INPUT}>
                                <option value="">{sources.length ? '请选择' : '你还没有可免密登录的卡片'}</option>
                                {sources.map(item => <option key={item.id} value={item.id}>{item.title}（{item.category || '未分类'}）</option>)}
                            </select>
                            <span className="mt-1.5 block text-xs leading-relaxed text-slate-500">登录地址和账号与原卡片相同；原卡片停用或到期后，这张卡片也不能进入。</span>
                        </label>
                    )}

                    <label className="block">
                        <span className={LABEL}>简短描述</span>
                        <textarea rows="2" maxLength={500} value={form.description} onChange={event => set('description', event.target.value)} className={INPUT} />
                    </label>
                    <label className="block">
                        <span className={LABEL}>状态文字</span>
                        <input maxLength={30} value={form.statusText} onChange={event => set('statusText', event.target.value)} className={INPUT} />
                    </label>

                    <div>
                        <div className="mb-2 flex items-center justify-between">
                            <span className="flex items-center gap-1.5 text-xs font-bold text-slate-500"><CalendarClock className="h-4 w-4" />开放时间（可不填）</span>
                            {(form.unlockTime || form.lockTime) && (
                                <button type="button" onClick={() => setForm(previous => ({ ...previous, unlockTime: '', lockTime: '' }))} className="text-xs font-bold text-indigo-600">长期可用</button>
                            )}
                        </div>
                        <div className="grid gap-3 sm:grid-cols-2">
                            <input type="datetime-local" aria-label="开始时间" value={form.unlockTime} onChange={event => set('unlockTime', event.target.value)} className={INPUT} />
                            <input type="datetime-local" aria-label="结束时间" value={form.lockTime} onChange={event => set('lockTime', event.target.value)} className={INPUT} />
                        </div>
                    </div>

                    <div>
                        <div className="mb-1 flex items-center justify-between">
                            <span className="text-xs font-bold text-slate-500">图标</span>
                            <button type="button" onClick={() => file.current.click()} className="text-xs font-bold text-indigo-600">上传图片</button>
                            <input ref={file} type="file" hidden accept={ICON_TYPES.join(',')} onChange={pickFile} />
                        </div>
                        <div role="group" aria-label="系统图标" className="grid max-h-24 grid-cols-8 gap-1 overflow-y-auto custom-scrollbar">
                            {Object.entries(SYSTEM_ICONS).map(([key, { icon, label }]) => {
                                const Icon = icon || Sparkles;
                                const active = form.customIcon === `sys:${key}`;
                                return (
                                    <button key={key} type="button" aria-label={label || key} title={label} aria-pressed={active} onClick={() => set('customIcon', `sys:${key}`)}
                                        className={`flex justify-center rounded-lg p-2 ${active ? 'bg-indigo-50 text-indigo-600' : 'text-slate-400 hover:bg-slate-100'}`}><Icon className="h-4 w-4" /></button>
                                );
                            })}
                        </div>
                    </div>
                    <Swatches label="图标背景色" value={form.logoBackground} onChange={value => set('logoBackground', value)} />
                    <Swatches label="卡片主题色" value={form.color} onChange={value => set('color', value)} />
                    <CardStylePicker value={form.cardStyle} onChange={value => set('cardStyle', value)}
                        card={{ ...form, ssoMethod: card?.ssoMethod || (freeLogin && source?.ssoMethod) || null }} />
                </div>

                <div className="edit-competition-modal__footer mc-modal__footer">
                    <button type="button" onClick={requestClose} className="mc-button mc-button--secondary">取消</button>
                    <button type="button" onClick={save} disabled={!ready || saving} className="edit-competition-save mc-button mc-button--primary">
                        <Save className="mr-2 h-4 w-4" />{saving ? '正在保存' : '保存'}
                    </button>
                </div>
            </div>
        </div>
    );
}
