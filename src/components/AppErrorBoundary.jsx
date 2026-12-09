import React from 'react';
import { isStaleChunkError, recoverFromStaleChunk } from '../utils/staleChunk';

/**
 * Last line of defence: a render error (most often a lazy chunk that a deploy
 * removed while the page was open) used to unmount the whole app and leave a
 * white screen. A stale chunk reloads the page; anything else shows a message
 * with a reload button.
 */
export default class AppErrorBoundary extends React.Component {
    constructor(props) {
        super(props);
        this.state = { error: null, reloading: false };
    }

    static getDerivedStateFromError(error) {
        return { error };
    }

    componentDidCatch(error) {
        if (isStaleChunkError(error) && recoverFromStaleChunk()) this.setState({ reloading: true });
        else console.error('[app] render failed', error);
    }

    render() {
        const { error, reloading } = this.state;
        if (!error) return this.props.children;
        return (
            <div style={{ maxWidth: 440, margin: '20vh auto 0', padding: '0 24px', textAlign: 'center',
                font: "15px/1.7 system-ui, -apple-system, 'Microsoft YaHei', sans-serif", color: '#475569' }}>
                <strong style={{ display: 'block', fontSize: 18, marginBottom: 8, color: '#0f172a' }}>
                    {reloading ? '网站已更新，正在重新加载…' : '页面加载出错了'}
                </strong>
                {!reloading && (
                    <>
                        <p>请重新加载页面。如果一直出现，请换用新版 Chrome、Edge，或把 360、QQ 等浏览器切换到“极速模式”。</p>
                        <button type="button" onClick={() => window.location.reload()}
                            style={{ marginTop: 12, padding: '8px 20px', borderRadius: 10, border: 0, background: '#4f46e5', color: '#fff', cursor: 'pointer' }}>
                            重新加载
                        </button>
                    </>
                )}
            </div>
        );
    }
}
