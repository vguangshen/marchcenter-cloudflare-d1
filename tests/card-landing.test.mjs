import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLanding, classifyLanding, passwordVerdict } from '../server/utils/cardLanding.js';

test('only confirmed outcomes can change the password policy', () => {
    assert.equal(passwordVerdict('in', 'login', 'in'), 'required');
    assert.equal(passwordVerdict('in', 'in', 'in'), 'compatible');
    for (const value of ['error', 'unknown', 'login']) {
        assert.equal(passwordVerdict(value, 'login', 'in'), 'uncertain');
        assert.equal(passwordVerdict('in', 'login', value), 'uncertain');
    }
    assert.equal(passwordVerdict('in', 'error', 'in'), 'uncertain');
    assert.equal(classifyLanding('<script>安全退出</script><div id="app"></div>', 'test'), 'unknown');
    assert.equal(classifyLanding('<script>alert(\'登录失败\')</script>', 'test'), 'login');
    assert.equal(classifyLanding('<input type="password">安全退出', 'test'), 'login');
});

test('each landing check starts signed out and never forwards tickets or cookies outside the card', async () => {
    const base = 'https://example.invalid/DS';
    let count = 0;
    const request = async (url, init) => {
        count++;
        assert.equal(init.redirect, 'manual');
        if (url.endsWith('/enter')) {
            assert.equal(init.headers.Cookie, undefined);
            return new Response(null, { status: 302, headers: { Location: '/DS/home', 'Set-Cookie': 'sid=a; HttpOnly' } });
        }
        assert.equal(init.headers.Cookie, 'sid=a');
        assert.equal(url, base + '/home');
        return new Response(null, { status: 302, headers: { Location: count === 2 ? '/DS2/home' : 'https://other.invalid/DS' } });
    };
    for (let i = 0; i < 2; i++) assert.equal(await checkLanding(base, base + '/enter', 'teacher', request), 'unknown');
    assert.equal(count, 4);
});

test('login redirects are distinct from a session-protected teacher dashboard', async () => {
    const base = 'https://example.invalid/DS';
    const redirect = path => new Response(null, { status: 302, headers: { Location: path, 'Set-Cookie': 'sid=x' } });
    const login = () => redirect('/DS/login;JSESSIONID=test');
    assert.equal(await checkLanding(base, base + '/open', 'teacher', login), 'login');
    const request = async (url, init) => {
        if (url.endsWith('/open')) return redirect('/DS/Teacher/Index.aspx');
        if (!init.headers?.Cookie) return login();
        return new Response('<main>Dashboard</main>');
    };
    assert.equal(await checkLanding(base, base + '/open', 'teacher', request), 'in');
});
