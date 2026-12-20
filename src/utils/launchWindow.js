import { BRAND_NAME } from '../constants/brand.js';

function append(parent, tagName, { className = '', text = '' } = {}) {
    const element = parent.ownerDocument.createElement(tagName);
    if (className) element.className = className;
    if (text) element.textContent = text;
    parent.appendChild(element);
    return element;
}

export function renderLaunchWindow(opened, {
    title = '正在进入竞赛平台',
    message = '正在准备免密登录，请稍候…',
    tone = 'indigo'
} = {}) {
    if (!opened || opened.closed) return;
    const palette = tone === 'amber'
        ? { accent: '#f59e0b', accentEnd: '#f97316', soft: '#fff7ed' }
        : tone === 'violet'
            ? { accent: '#7c3aed', accentEnd: '#4f46e5', soft: '#f5f3ff' }
            : { accent: '#4f46e5', accentEnd: '#2563eb', soft: '#eef2ff' };
    const doc = opened.document;
    doc.title = `${BRAND_NAME} · ${title}`;
    doc.documentElement.lang = 'zh-CN';
    doc.documentElement.style.background = palette.soft;
    doc.body.replaceChildren();
    Object.assign(doc.body.style, {
        margin: '0', minHeight: '100vh', display: 'grid', placeItems: 'center',
        background: `linear-gradient(145deg, ${palette.soft} 0%, #ffffff 52%, #f8fafc 100%)`,
        color: '#1e293b', fontFamily: "system-ui,-apple-system,'Segoe UI',sans-serif"
    });
    const main = append(doc.body, 'main');
    main.setAttribute('aria-live', 'polite');
    Object.assign(main.style, { width: 'min(440px,calc(100vw - 48px))', textAlign: 'center' });
    const panel = append(main, 'section');
    Object.assign(panel.style, {
        padding: '42px 38px', border: `1px solid ${palette.accent}33`, borderRadius: '28px',
        background: 'rgba(255,255,255,.9)', boxShadow: '0 24px 70px rgba(15,23,42,.13)'
    });
    const icon = append(panel, 'div', { text: '⌁' });
    Object.assign(icon.style, {
        width: '64px', height: '64px', margin: '0 auto 22px', borderRadius: '20px',
        display: 'grid', placeItems: 'center', color: '#fff', fontSize: '29px',
        background: `linear-gradient(135deg,${palette.accent},${palette.accentEnd})`,
        boxShadow: `0 12px 28px ${palette.accent}42`
    });
    const heading = append(panel, 'h1', { text: title });
    Object.assign(heading.style, { fontSize: '24px', margin: '0 0 12px' });
    const copy = append(panel, 'p', { text: message });
    Object.assign(copy.style, { fontSize: '15px', lineHeight: '1.7', color: '#64748b', margin: '0 0 25px' });
    const progress = append(panel, 'div');
    Object.assign(progress.style, {
        height: '6px', borderRadius: '999px', overflow: 'hidden', background: `${palette.accent}20`
    });
    const bar = append(progress, 'i');
    Object.assign(bar.style, {
        display: 'block', width: '46%', height: '100%', borderRadius: 'inherit',
        background: `linear-gradient(90deg,${palette.accent},${palette.accentEnd})`,
        animation: 'marchcenter-launch-progress 1.05s ease-in-out infinite alternate'
    });
    const hint = append(panel, 'p', { text: '窗口会在准备完成后自动跳转，请不要关闭' });
    Object.assign(hint.style, { fontSize: '12px', color: '#94a3b8', margin: '18px 0 0' });
    const style = append(doc.head, 'style');
    style.textContent = '@keyframes marchcenter-launch-progress{from{transform:translateX(-25%)}to{transform:translateX(145%)}}';
}

// Simulation races mirror the original arena: Element UI's full-screen
// v-loading spinner, no card, no text.
export function renderSpinnerWindow(opened, title = '正在进入') {
    if (!opened || opened.closed) return;
    const doc = opened.document;
    doc.title = title;
    doc.documentElement.lang = 'zh-CN';
    doc.body.replaceChildren();
    Object.assign(doc.body.style, { margin: '0', minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#fff' });
    const main = append(doc.body, 'main');
    main.setAttribute('role', 'status');
    main.setAttribute('aria-label', title);
    const ns = 'http://www.w3.org/2000/svg';
    const svg = doc.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '25 25 50 50');
    svg.setAttribute('aria-hidden', 'true');
    Object.assign(svg.style, { display: 'block', width: '42px', height: '42px', animation: 'sim-spin-rotate 2s linear infinite' });
    const circle = doc.createElementNS(ns, 'circle');
    for (const [name, value] of Object.entries({ cx: 50, cy: 50, r: 20, fill: 'none' })) circle.setAttribute(name, value);
    Object.assign(circle.style, {
        stroke: '#409eff', strokeWidth: '2', strokeLinecap: 'round', strokeDasharray: '90,150',
        animation: 'sim-spin-dash 1.5s ease-in-out infinite'
    });
    svg.appendChild(circle);
    main.appendChild(svg);
    const style = append(doc.head, 'style');
    style.textContent = '@keyframes sim-spin-rotate{to{transform:rotate(360deg)}}'
        + '@keyframes sim-spin-dash{0%{stroke-dasharray:1,200;stroke-dashoffset:0}'
        + '50%{stroke-dasharray:90,150;stroke-dashoffset:-40px}100%{stroke-dasharray:90,150;stroke-dashoffset:-120px}}';
}

// Posts a platform's login form from the opened window (a POST cannot be a plain redirect).
export function submitLaunchForm(opened, postForm) {
    if (!opened || opened.closed) throw new Error('登录窗口已被关闭，请重试');
    const doc = opened.document;
    doc.body.replaceChildren();
    const form = doc.createElement('form');
    form.action = postForm.action;
    form.method = postForm.method || 'POST';
    form.style.display = 'none';
    for (const [name, value] of Object.entries(postForm.fields || {})) {
        const input = doc.createElement('input');
        input.type = 'hidden';
        input.name = name;
        input.value = String(value ?? '');
        form.appendChild(input);
    }
    doc.body.appendChild(form);
    form.submit();
}
