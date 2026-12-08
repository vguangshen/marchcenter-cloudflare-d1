import React, { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import { GLASS_INPUT } from '../../constants/config';
import { useModalAccessibility } from '../../hooks/useModalAccessibility';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';

const EditGiftModal = ({ isOpen, onClose, gift, onSave }) => {
    const [formData, setFormData] = useState({ title: '', content: '', type: 'link' });
    const { requestClose, guardProps } = useUnsavedChangesGuard(isOpen, formData, onClose);
    const dialogRef = useModalAccessibility(isOpen, requestClose);

    useEffect(() => {
        if (isOpen && gift) {
            setFormData({
                title: gift.title,
                content: gift.content,
                type: gift.type
            });
        }
    }, [isOpen, gift]);

    if (!isOpen) return null;

    return (
        <div className="mc-modal-backdrop mc-modal-backdrop--nested">
            <div ref={dialogRef} {...guardProps} role="dialog" aria-modal="true" aria-labelledby="edit-gift-title" tabIndex={-1} className="mc-modal max-w-md">
                <div className="mc-modal__header">
                    <h3 id="edit-gift-title" className="text-base font-bold text-slate-800 dark:text-slate-100">编辑礼物</h3>
                    <button type="button" onClick={requestClose} aria-label="关闭编辑礼物窗口" className="mc-icon-button mc-modal__close"><X className="h-5 w-5" /></button>
                </div>
                <div className="mc-modal__body space-y-4">
                    <div>
                        <label className="text-xs font-bold text-slate-500 mb-1 block">礼物名称</label>
                        <input className={`w-full px-3 py-2 rounded-lg text-sm ${GLASS_INPUT}`} value={formData.title} onChange={e => setFormData({...formData, title: e.target.value})} />
                    </div>
                    <div>
                        <label className="text-xs font-bold text-slate-500 mb-1 block">类型</label>
                        <select className="theme-form-control w-full px-3 py-2 rounded-lg text-sm bg-slate-50 border-slate-200 outline-none" value={formData.type} onChange={e => setFormData({...formData, type: e.target.value})}>
                            <option value="link">链接</option>
                            <option value="text">文本</option>
                        </select>
                    </div>
                    <div>
                        <label className="text-xs font-bold text-slate-500 mb-1 block">内容</label>
                        <textarea rows="3" className={`w-full px-3 py-2 rounded-lg text-sm resize-none ${GLASS_INPUT}`} value={formData.content} onChange={e => setFormData({...formData, content: e.target.value})} />
                    </div>
                </div>
                <div className="mc-modal__footer">
                    <button type="button" onClick={requestClose} className="mc-button mc-button--secondary">取消</button>
                    <button type="button" onClick={() => onSave(gift.id, formData)} className="mc-button mc-button--primary">保存修改</button>
                </div>
            </div>
        </div>
    );
};

export default EditGiftModal;
