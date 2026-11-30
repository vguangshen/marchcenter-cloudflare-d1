import React, { useEffect, useId, useRef, useState } from 'react';
import { ArrowUpRight, ChevronsRight, Clock, Gift } from 'lucide-react';
import WindowTransition from '../../feedback/WindowTransition';

const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' });

export default function GiftNotice({ gifts, onRead }) {
    const headingId = useId();
    const launcherRef = useRef(null);
    const collapseRef = useRef(null);
    const [collapsed, setCollapsed] = useState(false);
    const [previewId, setPreviewId] = useState(null);
    const unread = gifts.filter(gift => !gift.read);
    const preview = gifts.find(gift => gift.id === previewId);
    const gift = preview || unread[0];
    const hasGift = Boolean(gift);
    const expanded = hasGift && !collapsed;
    const sentAt = new Date(gift?.sentAt);

    useEffect(() => {
        if (!hasGift) setCollapsed(false);
    }, [hasGift]);

    function minimize() {
        setPreviewId(null);
        setCollapsed(true);
        window.requestAnimationFrame(() => launcherRef.current?.focus({ preventScroll: true }));
    }

    function expand() {
        setCollapsed(false);
        window.requestAnimationFrame(() => collapseRef.current?.focus({ preventScroll: true }));
    }

    function finishPreview() {
        setPreviewId(null);
        window.requestAnimationFrame(() => collapseRef.current?.focus({ preventScroll: true }));
    }

    return (
        <div className="gift-notice-dock" data-state={expanded ? 'open' : hasGift ? 'edge' : 'empty'}>
            <WindowTransition>{expanded && (
                <section aria-labelledby={headingId} className="gift-notice mc-window-surface mc-glass"
                    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); minimize(); } }}>
                    <header className="gift-notice__header">
                        <span className="mc-edge-tab__icon"><Gift className="h-4 w-4" aria-hidden="true" /></span>
                        <h2 id={headingId} className="min-w-0 flex-1 text-sm font-black">礼物</h2>
                        <button ref={collapseRef} type="button" onClick={minimize} aria-label="收起礼物到右侧边缘" title="收起到边缘"
                            className="mc-icon-button !h-9 !w-9 !min-w-9"><ChevronsRight className="h-4 w-4" aria-hidden="true" /></button>
                    </header>
                    <div className="gift-notice__body">
                        <article key={gift.id} className="gift-notice__card mc-modal__pane--enter">
                            <h3 className="wrap-anywhere text-sm font-extrabold">{gift.title}</h3>
                            {gift.sentAt && Number.isFinite(sentAt.getTime()) && (
                                <time dateTime={sentAt.toISOString()} className="mt-1 flex items-center gap-1 text-xs text-[var(--mc-color-muted)]">
                                    <Clock className="h-3.5 w-3.5" aria-hidden="true" />{dateFormat.format(sentAt)}
                                </time>
                            )}
                            {preview && <p className="gift-notice__content">{gift.content}</p>}
                        </article>
                    </div>
                    <footer className="gift-notice__footer">
                        {preview ? (
                            <button type="button" onClick={finishPreview} className="mc-button mc-button--accent mc-button--compact">完成</button>
                        ) : (
                            <>
                                <button type="button" onClick={minimize} className="mc-button mc-button--ghost mc-button--compact">稍后查看</button>
                                {gift.type === 'link' ? (
                                    <a href={gift.content} target="_blank" rel="noopener noreferrer" onClick={() => { void onRead(gift.id); }}
                                        className="mc-button mc-button--accent mc-button--compact">
                                        <ArrowUpRight className="h-4 w-4" aria-hidden="true" />立即打开
                                    </a>
                                ) : (
                                    <button type="button" onClick={() => { setPreviewId(gift.id); void onRead(gift.id); }}
                                        className="mc-button mc-button--accent mc-button--compact">查看详情</button>
                                )}
                            </>
                        )}
                    </footer>
                </section>
            )}</WindowTransition>
            {hasGift && !expanded && (
                <button ref={launcherRef} type="button" className="gift-notice-launcher mc-edge-tab mc-glass" data-attention={unread.length > 0 || undefined}
                    aria-expanded={false} aria-label={`打开礼物，${unread.length} 份未读`} title="打开礼物" onClick={expand}>
                    <span className="mc-edge-tab__icon">
                        <Gift className="h-4 w-4" aria-hidden="true" />
                        {unread.length > 0 && <span className="mc-edge-tab__badge" aria-hidden="true">{unread.length > 99 ? '99+' : unread.length}</span>}
                    </span>
                    <span className="mc-edge-tab__label" aria-hidden="true">礼物</span>
                </button>
            )}
        </div>
    );
}
