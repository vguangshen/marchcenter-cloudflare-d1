import React, { useState, useEffect } from 'react';
import { Bot, Sparkle, X } from 'lucide-react';
import { api } from '../../utils/api';
import { useModalAccessibility } from '../../hooks/useModalAccessibility';

const AiGuideModal = ({ isOpen, onClose, link, aiConfig }) => {
    const [loading, setLoading] = useState(false);
    const [advice, setAdvice] = useState('');
    const [error, setError] = useState('');
    const dialogRef = useModalAccessibility(isOpen, onClose);

    useEffect(() => {
        if (isOpen && link) {
            setLoading(true);
            setAdvice('');
            setError('');
            generateAdvice(link);
        }
    }, [isOpen, link]);

    const generateAdvice = async (targetLink) => {
        try {
            const token = localStorage.getItem('authToken');
            if (!token) throw new Error('请先登录');
            const data = await api.post('/ai/generate', {
                title: targetLink.title,
                category: targetLink.category,
                description: targetLink.description
            });
            setAdvice(data.content || '无建议');

        } catch (err) { setError(err.message); } finally { setLoading(false); }
    };

    if (!isOpen) return null;

    return (
        <div className="mc-modal-backdrop mc-modal-backdrop--elevated">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ai-guide-title" tabIndex={-1} className="mc-modal max-w-2xl">
                <div className="mc-modal__header">
                    <div className="flex items-center gap-2">
                        <div className="rounded-lg bg-indigo-100 p-1.5 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-300">
                            <Bot className="h-4 w-4" />
                        </div>
                        <div>
                            <h3 id="ai-guide-title" className="text-base font-bold text-slate-800 dark:text-slate-100">AI 备赛助手</h3>
                            <p className="text-xs text-slate-400">Powered by {aiConfig?.modelName || 'GLM'}</p>
                        </div>
                    </div>
                    <button type="button" onClick={onClose} aria-label="关闭 AI 备赛助手" className="mc-icon-button mc-modal__close"><X className="h-5 w-5" /></button>
                </div>
                <div className="mc-modal__body custom-scrollbar sm:p-6">
                    {loading ? (
                        <div className="flex flex-col items-center justify-center py-16 space-y-6">
                            <div className="relative"><div className="w-16 h-16 border-4 border-indigo-100 border-t-indigo-500 rounded-full animate-spin"></div><Sparkle className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-indigo-500 w-6 h-6 animate-pulse" /></div>
                            <p className="animate-pulse text-sm font-medium text-slate-500 dark:text-slate-400">正在分析竞赛数据，生成专属攻略...</p>
                        </div>
                    ) : error ? (
                        <div className="mx-4 rounded-2xl border border-red-100 bg-red-50 py-10 text-center dark:border-red-900/60 dark:bg-red-950/35">
                            <p className="mb-4 font-medium text-red-600 dark:text-red-300">{error}</p>
                            <button onClick={() => generateAdvice(link)} className="rounded-lg border border-red-200 bg-white px-4 py-2 text-sm font-bold text-red-600 shadow-sm hover:bg-red-50 dark:border-red-800 dark:bg-slate-900 dark:text-red-300 dark:hover:bg-red-950/50">重试</button>
                        </div>
                    ) : (
                        <div className="prose prose-indigo max-w-none">
                            <div className="mb-6 flex items-start gap-3 rounded-2xl border border-indigo-100 bg-indigo-50 p-4 dark:border-indigo-900/60 dark:bg-indigo-950/40">
                                <Sparkle className="w-5 h-5 text-indigo-500 shrink-0 mt-0.5" />
                                <div><h4 className="m-0 text-sm font-bold text-indigo-900 dark:text-indigo-200">关于 {link?.title}</h4><p className="m-0 mt-1 text-xs text-indigo-700 dark:text-indigo-300">以下建议由 AI 生成，仅供参考，具体赛制请以官网为准。</p></div>
                            </div>
                            <div className="whitespace-pre-wrap rounded-2xl border border-slate-100 bg-white p-6 text-sm font-medium leading-relaxed text-slate-700 shadow-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 md:text-base">{advice}</div>
                        </div>
                    )}
                </div>
                <div className="mc-modal__footer">
                    <button type="button" onClick={onClose} className="mc-button mc-button--secondary">知道了</button>
                </div>
            </div>
        </div>
    );
};

export default AiGuideModal;
