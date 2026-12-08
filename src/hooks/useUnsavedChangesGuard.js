import { useCallback, useEffect, useRef } from 'react';
import { confirmAction } from '../utils/uiFeedback';

/**
 * Asks before an editor dialog throws away what the user entered.
 *
 * The baseline is the form value at the user's first key press, pointer press
 * or input inside the dialog, so values an editor fills in by itself while loading
 * never count as unsaved changes. Spread `guardProps` on the dialog root and
 * route Escape, the close button and Cancel through `requestClose`; a
 * successful save should still call the plain onClose.
 */
export function useUnsavedChangesGuard(isOpen, value, onClose) {
    const valueRef = useRef(value);
    valueRef.current = value;
    const closeRef = useRef(onClose);
    closeRef.current = onClose;
    const baselineRef = useRef(null);
    const askingRef = useRef(false);

    useEffect(() => { baselineRef.current = null; }, [isOpen]);

    const markInteraction = useCallback(() => {
        if (baselineRef.current === null) baselineRef.current = JSON.stringify(valueRef.current);
    }, []);

    const requestClose = useCallback(async () => {
        const dirty = baselineRef.current !== null && JSON.stringify(valueRef.current) !== baselineRef.current;
        if (!dirty) { closeRef.current?.(); return; }
        if (askingRef.current) return;
        askingRef.current = true;
        try {
            const discard = await confirmAction({
                title: '放弃未保存的修改？',
                message: '关闭后，本次填写的内容不会保存。',
                confirmText: '放弃修改',
                cancelText: '继续编辑'
            });
            if (discard) closeRef.current?.();
        } finally {
            askingRef.current = false;
        }
    }, []);

    // Input capture runs before the field's onChange updates state, which
    // covers autofill and paste without a key or pointer press.
    return {
        requestClose,
        guardProps: { onPointerDownCapture: markInteraction, onKeyDownCapture: markInteraction, onInputCapture: markInteraction }
    };
}
