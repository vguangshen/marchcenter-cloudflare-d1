// A ticket or a 200 alone does not prove that the teacher is signed in.
// Use a fresh, origin-scoped cookie jar for each trial, never a user's cookies.
export function classifyLanding(html, name) {
    const text = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
    const logout = /(?:退出登录|退出系统|安全退出|注销登录|退出登陆|注销系统|>\s*(?:退出|注销)\s*<|(?:href|onclick)\s*=\s*["'][^"']*(?:logout|signout))/i.test(text);
    if (logout && /班级管理|教学管理|教师中心|个人中心|竞赛管理|修改密码|学生管理/.test(text)) return 'in';
    if (html.length < 12000 && /(?:密码(?:错误|不正确|已被修改)|账号或密码|用户名或密码|请先登[录陆]|登录失败|登录信息失效|认证失败|无效的[票令]牌|用户不存在|用户未登录)/.test(html)) return 'login';
    if (/<input\b[^>]*\btype\s*=\s*['"]?password\b/i.test(text)
        || /<title[^>]*>[^<]*(登录|登陆|sign in|log in)/i.test(text)
        || (html.length < 2048 && /(?:location(?:\.href)?\s*=|location\.replace\()\s*['"][^'"]*\/login(?:[.?'"]|$)/i.test(html))
        || (/password/i.test(text) && /登\s*[录陆]/.test(text))
        || /(?:用户名或密码错误|密码不正确|请重新登录)/.test(text)) return 'login';
    if (logout
        || (text.includes(name) && /班级管理|教学管理|教师中心|个人中心|竞赛管理/.test(text))) return 'in';
    return 'unknown';
}

const loginPath = path => /\/(?:login|showloginpage|signin|tologin|loginindex)(?:\.[a-z]+)?(?:[;/]|$)/i.test(path);

// For dashboards without a visible logout link, compare the same read-only
// landing page without cookies or a ticket. Only a login challenge is proof.
async function requiresSession(url, request, signal) {
    const path = url.pathname.split(';')[0];
    if (!/\/(?:index|home|main|desktop|dashboard|welcome|teacher|student)(?:\.[a-z]+)?\/?$/i.test(path)) return false;
    const anonymous = await request(url.origin + path, { redirect: 'manual', signal });
    await anonymous.body?.cancel();
    if (anonymous.status === 401 || anonymous.status === 403) return true;
    if (anonymous.status < 300 || anonymous.status >= 400 || !anonymous.headers.has('location')) return false;
    const target = new URL(anonymous.headers.get('location'), url);
    return target.origin === url.origin && loginPath(target.pathname);
}

export async function checkLanding(base, entry, name, request = fetch) {
    const root = new URL(base);
    const prefix = root.pathname.replace(/\/+$/, '') + '/';
    let url = new URL(entry);
    const cookies = new Map();
    const signal = AbortSignal.timeout(6500);
    for (let i = 0; i < 6; i++) {
        if (url.origin !== root.origin || url.username || url.password
            || !(url.pathname === root.pathname || url.pathname.startsWith(prefix))) return 'unknown';
        if (i && loginPath(url.pathname) && !url.searchParams.has('data')) return 'login';
        const headers = { Accept: 'text/html', 'Cache-Control': 'no-store' };
        if (cookies.size) headers.Cookie = [...cookies].map(([k, v]) => k + '=' + v).join('; ');
        const response = await request(url.href, { headers, redirect: 'manual', signal });
        if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
            for (const cookie of response.headers.getSetCookie?.() || response.headers.getAll?.('Set-Cookie') || []) {
                const pair = cookie.split(';')[0];
                const eq = pair.indexOf('=');
                if (eq > 0) cookies.set(pair.slice(0, eq), pair.slice(eq + 1));
            }
            await response.body?.cancel();
            url = new URL(response.headers.get('location'), url);
            continue;
        }
        if (response.status === 401) {
            await response.body?.cancel();
            return 'login';
        }
        if (!response.ok || !response.body) {
            await response.body?.cancel();
            return response.status === 403 ? 'blocked' : 'unknown';
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let html = '';
        try {
            while (html.length < 512000) {
                const { done, value } = await reader.read();
                if (done) break;
                html += decoder.decode(value, { stream: true });
            }
        } finally { await reader.cancel(); }
        const evidence = classifyLanding(html, name);
        if (evidence !== 'unknown') return evidence;
        if (!html.trim()) return 'empty';
        if (i && cookies.size && await requiresSession(url, request, signal)) return 'in';
        return /<script\b/i.test(html) ? 'app' : 'unknown';
    }
    return 'unknown';
}

export function passwordVerdict(before, changed, restored) {
    if (before !== 'in' || restored !== 'in') return 'uncertain';
    if (changed === 'login') return 'required';
    if (changed === 'in') return 'compatible';
    return 'uncertain';
}
