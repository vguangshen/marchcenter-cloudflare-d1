import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Flag, X } from 'lucide-react';
import { useModalAccessibility } from '../../hooks/useModalAccessibility';

function useBodyLock() {
    useEffect(() => {
        const old = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        return () => { document.body.style.overflow = old; };
    }, []);
}

// One slim header row: the view title, optional tabs (nav) and the close button.
export default function Overlay({ title, close, nav, children }) {
    const ref = useModalAccessibility(true, close);
    useBodyLock();
    return createPortal(<div className="sim-shade">
        <section className="sim" role="dialog" aria-modal="true" aria-label={title} ref={ref} tabIndex={-1}>
            <header className="sim-top"><span className="sim-top-title"><Flag size={16} aria-hidden="true"/>{title}</span>
                {nav}
                <button className="sim-top-close" aria-label="关闭模拟比赛" onClick={close}><X size={18} /></button>
            </header>
            {children}
        </section>
    </div>, document.body);
}
