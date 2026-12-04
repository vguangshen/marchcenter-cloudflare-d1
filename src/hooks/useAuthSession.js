import { useCallback, useEffect, useRef, useState } from 'react';
import { api, onTokenRotated, onUnauthorized, revokeSession, stopImpersonationSession } from '../utils/api';
import { getTabToken, setTabToken } from '../utils/tabSession';
import { prefersReducedMotion } from '../utils/motionPreferences';
import { notify } from '../utils/uiFeedback';
import { resetAccountReminder } from '../components/views/accountSecurity';

function readCachedUser(token) {
    if (!token) return null;
    try {
        const cached = JSON.parse(localStorage.getItem('authUser') || 'null');
        if (!cached) return null;
        if (Object.hasOwn(cached, 'token')) return cached.token === token ? cached.user : null;

        // Legacy caches stored just a profile. Match its owner before using it
        // while offline. The server still verifies the token on every API call.
        const encoded = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
        const claims = JSON.parse(new TextDecoder().decode(bytes));
        return cached.id != null && String(cached.id) === String(claims.id) && cached.role === claims.role ? cached : null;
    } catch { return null; }
}

function cacheUser(token, user) {
    localStorage.setItem('authUser', JSON.stringify({ token, user }));
}

// While a super administrator impersonates an account, their own session is
// kept here so leaving the impersonation returns straight to it.
const IMPERSONATOR_KEY = 'impersonatorSession';
function readImpersonator() {
    try {
        const saved = JSON.parse(localStorage.getItem(IMPERSONATOR_KEY) || 'null');
        return saved?.token && saved?.user ? saved : null;
    } catch { return null; }
}

function switchSession(tokenValue, user) {
    cacheUser(tokenValue, user);
    localStorage.setItem('authToken', tokenValue);
    setTabToken(tokenValue);
    // A fresh document shows the account exactly as a fresh sign-in would.
    window.location.reload();
}

export function useAuthSession() {
    const [currentUser, setCurrentUser] = useState(() => readCachedUser(getTabToken()));
    const [isUnlocking, setIsUnlocking] = useState(false);
    const [isNavbarTransitioning, setIsNavbarTransitioning] = useState(false);
    const [token, setToken] = useState(getTabToken);
    const [authStatus, setAuthStatus] = useState(() => token ? 'checking' : 'anonymous');
    const verifiedTokenRef = useRef(null);
    const pendingLoginRef = useRef(null);

    const sessionChangedElsewhere = useCallback(() => {
        if (getTabToken() === localStorage.getItem('authToken')) return false;
        window.location.reload();
        return true;
    }, []);

    useEffect(() => {
        const onStorage = event => {
            if (event.storageArea === localStorage && (event.key === 'authToken' || event.key === null)) sessionChangedElsewhere();
        };
        window.addEventListener('storage', onStorage);
        window.addEventListener('pageshow', sessionChangedElsewhere);
        sessionChangedElsewhere();
        return () => {
            window.removeEventListener('storage', onStorage);
            window.removeEventListener('pageshow', sessionChangedElsewhere);
        };
    }, [sessionChangedElsewhere]);

    const updateCurrentUser = useCallback((user) => {
        if (!token || token !== localStorage.getItem('authToken')) return null;
        if (!user || typeof user !== 'object' || !user.id) throw new Error('用户状态无效');
        setCurrentUser(user);
        cacheUser(token, user);
        return user;
    }, [token]);

    const refreshCurrentUser = useCallback(async () => {
        const requestToken = getTabToken();
        if (!requestToken) return null;
        const data = await api.get('/auth/me', { retry: 0, fallback: '用户状态刷新失败' });
        if (localStorage.getItem('authToken') !== requestToken) return null;
        return updateCurrentUser(data.user);
    }, [updateCurrentUser]);

    const completeNavbarTransition = useCallback(() => {
        setIsNavbarTransitioning(false);
    }, []);

    const completeLoginTransition = useCallback(() => {
        const pending = pendingLoginRef.current;
        if (!pending || sessionChangedElsewhere()) return;
        pendingLoginRef.current = null;
        setCurrentUser(pending.user);
        setToken(pending.tokenValue);
        setAuthStatus('authenticated');
        setIsUnlocking(false);
        setIsNavbarTransitioning(pending.shouldAnimate);
    }, [sessionChangedElsewhere]);

    // Leaves an impersonated session and returns to the administrator's own.
    const exitImpersonation = useCallback(() => {
        const impersonator = readImpersonator();
        const current = getTabToken();
        if (!impersonator || impersonator.token === current) {
            localStorage.removeItem(IMPERSONATOR_KEY);
            return false;
        }
        void stopImpersonationSession(current);
        localStorage.removeItem(IMPERSONATOR_KEY);
        switchSession(impersonator.token, impersonator.user);
        return true;
    }, []);

    const startImpersonation = useCallback(async (username) => {
        const adminToken = getTabToken();
        const data = await api.post('/auth/impersonate', { username }, { retry: 0, fallback: '模拟账号失败' });
        if (!data?.token || !data?.user) throw new Error('模拟账号失败');
        localStorage.setItem(IMPERSONATOR_KEY, JSON.stringify({ token: adminToken, user: currentUser }));
        switchSession(data.token, data.user);
    }, [currentUser]);

    const logout = useCallback(() => {
        if (sessionChangedElsewhere()) return;
        // Signing out (or losing) an impersonated session goes back to the
        // administrator rather than to the sign-in page.
        if (exitImpersonation()) return;
        pendingLoginRef.current = null;
        setIsUnlocking(false);
        setIsNavbarTransitioning(false);
        setCurrentUser(null);
        setToken(null);
        setAuthStatus('anonymous');
        const signedOutToken = getTabToken();
        localStorage.removeItem('authUser');
        localStorage.removeItem('authToken');
        setTabToken(null);
        void revokeSession(signedOutToken);
    }, [exitImpersonation, sessionChangedElsewhere]);

    const login = useCallback((user, tokenValue, { animate = true } = {}) => {
        if (sessionChangedElsewhere()) return;
        const shouldAnimate = Boolean(
            animate
            && !prefersReducedMotion()
            && document.visibilityState !== 'hidden'
        );
        resetAccountReminder();
        cacheUser(tokenValue, user);
        localStorage.setItem('authToken', tokenValue);
        setTabToken(tokenValue);
        verifiedTokenRef.current = tokenValue;
        pendingLoginRef.current = { user, tokenValue, shouldAnimate };
        setIsUnlocking(shouldAnimate);
        if (!shouldAnimate) completeLoginTransition();
    }, [completeLoginTransition, sessionChangedElsewhere]);

    useEffect(() => {
        if (!token) {
            setCurrentUser(null);
            setAuthStatus('anonymous');
            return undefined;
        }
        if (verifiedTokenRef.current === token) {
            verifiedTokenRef.current = null;
            setAuthStatus('authenticated');
            return undefined;
        }
        setAuthStatus('checking');
        const controller = new AbortController();
        api.get('/auth/me', { signal: controller.signal, retry: 0, fallback: '登录状态校验失败' })
            .then(data => {
                if (controller.signal.aborted || localStorage.getItem('authToken') !== token) return;
                setCurrentUser(data.user);
                setAuthStatus('authenticated');
                cacheUser(token, data.user);
            })
            .catch(error => {
                if (error.name === 'AbortError' || controller.signal.aborted || localStorage.getItem('authToken') !== token) return;
                if (error.status === 401) logout();
                else {
                    const cachedUser = readCachedUser(token);
                    if (cachedUser) {
                        setCurrentUser(cachedUser);
                        setAuthStatus('authenticated');
                        notify(error.message || '登录服务暂时不可用，已保留当前会话', 'warning');
                    } else {
                        setCurrentUser(null);
                        setAuthStatus('unavailable');
                        notify(error.message || '登录状态暂时无法校验，请稍后重试', 'warning');
                    }
                }
            });
        return () => controller.abort();
    }, [token, logout]);

    // A password change returns a new token; the old one is already revoked.
    useEffect(() => onTokenRotated(event => {
        const { previous, token: next } = event?.detail || {};
        if (!next || !previous || getTabToken() !== previous || localStorage.getItem('authToken') !== previous) return;
        const cachedUser = readCachedUser(previous);
        localStorage.setItem('authToken', next);
        setTabToken(next);
        verifiedTokenRef.current = next;
        if (cachedUser) cacheUser(next, { ...cachedUser, passwordChangeRecommended: false });
        setCurrentUser(user => user ? { ...user, passwordChangeRecommended: false } : user);
        setToken(next);
    }), []);

    useEffect(() => onUnauthorized(event => {
        const activeToken = localStorage.getItem('authToken');
        if (!activeToken) return;
        if (Object.hasOwn(event?.detail || {}, 'token') && event.detail.token !== activeToken) return;
        logout();
        notify('登录状态已失效或账号已被禁用，请重新登录', 'warning');
    }), [logout]);

    return {
        currentUser,
        token,
        authStatus,
        isUnlocking,
        isNavbarTransitioning,
        completeLoginTransition,
        completeNavbarTransition,
        isAdmin: currentUser?.role === 'super_admin',
        canManageUsers: ['super_admin', 'admin', 'teacher'].includes(currentUser?.role),
        handleLoginSuccess: login,
        updateCurrentUser,
        refreshCurrentUser,
        handleLogout: logout,
        isImpersonating: Boolean(currentUser?.impersonation),
        startImpersonation,
        exitImpersonation
    };
}
