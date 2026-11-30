import React, { createContext, useContext, useLayoutEffect, useState } from 'react';

const WindowActiveContext = createContext(true);
const EXIT_MS = 210;

export function useWindowActive() {
    return useContext(WindowActiveContext);
}

export default function WindowTransition({ children, className = '' }) {
    const parentActive = useWindowActive();
    const open = Boolean(children);
    const [retained, setRetained] = useState(null);

    useLayoutEffect(() => {
        if (open) {
            // Keep the last committed window even when the caller clears its data on close.
            setRetained(children);
            return undefined;
        }
        if (!retained) return undefined;

        const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
        if (motion.matches) {
            setRetained(null);
            return undefined;
        }
        const finish = () => setRetained(null);
        const timer = window.setTimeout(finish, EXIT_MS);
        motion.addEventListener('change', finish);
        return () => {
            window.clearTimeout(timer);
            motion.removeEventListener('change', finish);
        };
    }, [children, open, retained]);

    if (!open && !retained) return null;
    const active = open && parentActive;
    return (
        <div className={`mc-window-transition ${className}`} data-window-state={open ? 'open' : 'closing'} inert={!active}>
            <WindowActiveContext.Provider value={active}>
                {open ? children : retained}
            </WindowActiveContext.Provider>
        </div>
    );
}
