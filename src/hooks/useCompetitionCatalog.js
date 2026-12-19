import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../utils/api';

export function useCompetitionCatalog({ token, currentUser, revealEnabled = true }) {
    const sessionIdentity = currentUser?.id ? `${currentUser.id}:${currentUser.role}` : '';
    const revealEnabledRef = useRef(revealEnabled);
    revealEnabledRef.current = revealEnabled;
    const [links, setLinks] = useState([]);
    const [linksPhase, setLinksPhase] = useState('loading');
    const [loadedSession, setLoadedSession] = useState(null);
    const [linksLoadError, setLinksLoadError] = useState('');
    const [studentAccountsByCard, setStudentAccountsByCard] = useState({});
    const [studentAccountsLoadError, setStudentAccountsLoadError] = useState('');
    const hasLinksRef = useRef(false);
    const linksRequestRef = useRef({ id: 0, controller: null });
    const accountsRequestRef = useRef({ id: 0, controller: null });

    useEffect(() => {
        hasLinksRef.current = links.length > 0;
    }, [links.length]);

    const fetchLinks = useCallback(async ({ animate = !hasLinksRef.current } = {}) => {
        linksRequestRef.current.controller?.abort();
        const requestId = linksRequestRef.current.id + 1;
        const controller = new AbortController();
        linksRequestRef.current = { id: requestId, controller };
        if (!token || !sessionIdentity) {
            setLinks([]);
            setLoadedSession(null);
            setLinksLoadError('');
            setLinksPhase('ready');
            return;
        }

        const shouldAnimate = animate && revealEnabledRef.current;
        if (animate) setLinksPhase('loading');
        setLinksLoadError('');
        try {
            const data = await api.get('/competitions', {
                fallback: '竞赛卡片读取失败', signal: controller.signal
            });
            if (linksRequestRef.current.id !== requestId) return;
            setLinks(Array.isArray(data) ? data : []);
            // Freeze the login history. A first click already syncs the account and
            // must not trigger a second background pass when has_executed changes.
            setLoadedSession(previous => previous?.token === token && previous.sessionIdentity === sessionIdentity
                ? previous : { token, sessionIdentity, opened: new Set((Array.isArray(data) ? data : [])
                    .filter(card => Number(card.has_executed) === 1).map(card => card.id)) });
            setLinksPhase(shouldAnimate ? 'revealing' : 'ready');
        } catch (error) {
            if (error?.name === 'AbortError' || linksRequestRef.current.id !== requestId) return;
            const message = error.message || '竞赛卡片暂时没有加载成功，请检查网络后重试';
            // A failed background refresh (polls repeat it) keeps the cards already shown.
            if (animate || !hasLinksRef.current) {
                setLinksLoadError(message);
                setLinksPhase('error');
            } else {
                console.warn('[cards] background refresh failed:', message);
            }
        }
    }, [sessionIdentity, token]);

    const completeLinksReveal = useCallback(() => {
        setLinksPhase(previous => previous === 'revealing' ? 'ready' : previous);
    }, []);

    const fetchStudentAccounts = useCallback(async () => {
        accountsRequestRef.current.controller?.abort();
        const requestId = accountsRequestRef.current.id + 1;
        const controller = new AbortController();
        accountsRequestRef.current = { id: requestId, controller };
        if (!token) {
            setStudentAccountsByCard({});
            setStudentAccountsLoadError('');
            return;
        }
        setStudentAccountsLoadError('');
        try {
            const rows = await api.get('/sso/student-accounts', {
                fallback: '学生账号读取失败', signal: controller.signal
            });
            if (accountsRequestRef.current.id !== requestId) return;
            const grouped = (Array.isArray(rows) ? rows : []).reduce((result, account) => {
                const key = String(account.competitionId);
                if (!result[key]) result[key] = [];
                result[key].push(account);
                return result;
            }, {});
            setStudentAccountsByCard(grouped);
        } catch (error) {
            if (error?.name === 'AbortError' || accountsRequestRef.current.id !== requestId) return;
            setStudentAccountsLoadError(error.message || '学生账号读取失败，请重试');
        }
    }, [token]);

    const resetCompetitionCatalog = useCallback(() => {
        linksRequestRef.current.controller?.abort();
        accountsRequestRef.current.controller?.abort();
        linksRequestRef.current = { id: linksRequestRef.current.id + 1, controller: null };
        accountsRequestRef.current = { id: accountsRequestRef.current.id + 1, controller: null };
        setLinks([]);
        setLoadedSession(null);
        setLinksLoadError('');
        setLinksPhase('ready');
        setStudentAccountsByCard({});
        setStudentAccountsLoadError('');
    }, []);

    useEffect(() => () => {
        linksRequestRef.current.controller?.abort();
        accountsRequestRef.current.controller?.abort();
    }, []);

    return {
        links,
        setLinks,
        linksPhase,
        openedAtLogin: loadedSession?.opened,
        linksLoadedForSession: Boolean(token && loadedSession?.token === token && loadedSession.sessionIdentity === sessionIdentity),
        linksLoadError,
        studentAccountsByCard,
        setStudentAccountsByCard,
        studentAccountsLoadError,
        fetchLinks,
        fetchStudentAccounts,
        completeLinksReveal,
        resetCompetitionCatalog
    };
}
