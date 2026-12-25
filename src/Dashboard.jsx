import React, { lazy, Suspense, useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { flushSync } from 'react-dom';
import {
    Sparkles, Network, Key, Users, Megaphone, Gift, Palette,
    RefreshCw, Quote,
    Database, Loader2, AlertTriangle, Mail, Edit2, Trash2, Headset, Settings, ScrollText
} from 'lucide-react';

// --- 组件引入 ---
import { useAgentDrag } from './hooks/useAgentDrag';
import Navbar from './components/layouts/Navbar';
import SupportChatWidget from './components/layouts/SupportChatWidget';
import AnnouncementBanner from './components/views/dashboard/AnnouncementBanner';
import { AgentGroupBody, useAgentDirectory } from './components/views/dashboard/AgentDirectory';
import GiftNotice from './components/views/dashboard/GiftNotice';
import FeedbackCenter from './components/feedback/FeedbackCenter';
import { api } from './utils/api';
import { confirmAction, notify } from './utils/uiFeedback';
import LoadErrorNotice from './components/feedback/LoadErrorNotice';
import ModalLoadingNotice from './components/feedback/ModalLoadingNotice';
import WindowTransition from './components/feedback/WindowTransition';

// --- 配置 ---
import {
    DEFAULT_AI_CONFIG, DEFAULT_SITE_CONFIG, INK_TEXT_SHADOW
} from './constants/config';
import { THEMES } from './constants/themes';
import { IMMERSIVE_WALLPAPERS } from './constants/immersiveWallpapers';
import LoginPage from './components/views/LoginPage';
import { prefersReducedMotion } from './utils/motionPreferences';
import { isCardExpired } from './utils/permissionTime';
import { useAccountPreparation } from './hooks/useAccountPreparation';
import { useCompetitionActions } from './hooks/useCompetitionActions';
import { useCompetitionCatalog } from './hooks/useCompetitionCatalog';
import { useAgentTaskResults } from './hooks/useAgentTaskResults';
import { useAgentTaskSpotlight } from './hooks/useAgentTaskSpotlight';
import { useTicketUnread } from './hooks/useTicketUnread';
import { useModalSizeTransition } from './hooks/useModalSizeTransition';
import {
    DEFAULT_AGENT_PLATFORMS, normalizeAgentPlatforms, normalizePlatformKey,
    normalizeAgentPlatformTheme, agentPlatformThemeStyle, platformLabel
} from './utils/paasV2Platforms';

// 后台、节日特效和大型弹窗仅在真正使用时下载，避免占用登录页首包。
// Each settings tab is its own chunk; opening System Management fetches them all
// in the background so switching tabs never waits for a download.
const CATEGORY_ARRANGE_HINT_KEY = 'mcgo:category-arrange-shown';
const SETTINGS_TAB_MODULES = {
    api: () => import('./components/views/settings/ApiEngine'),
    sso: () => import('./components/views/settings/SsoManager'),
    users: () => import('./components/views/settings/UserManager'),
    gifts: () => import('./components/views/settings/GiftManager'),
    site: () => import('./components/views/settings/SiteSettings'),
    announcements: () => import('./components/views/settings/AnnouncementManager'),
    database: () => import('./components/views/settings/DatabaseManager'),
    'account-api': () => import('./components/views/settings/AccountManagementApiManager'),
    email: () => import('./components/views/settings/EmailServiceManager'),
    support: () => import('./components/views/settings/SupportChatManager'),
    logs: () => import('./components/views/settings/SystemLogManager')
};
const ApiEngine = lazy(SETTINGS_TAB_MODULES.api);
const SsoManager = lazy(SETTINGS_TAB_MODULES.sso);
const UserManager = lazy(SETTINGS_TAB_MODULES.users);
const GiftManager = lazy(SETTINGS_TAB_MODULES.gifts);
const SiteSettings = lazy(SETTINGS_TAB_MODULES.site);
const AnnouncementManager = lazy(SETTINGS_TAB_MODULES.announcements);
const DatabaseManager = lazy(SETTINGS_TAB_MODULES.database);
const AccountManagementApiManager = lazy(SETTINGS_TAB_MODULES['account-api']);
const EmailServiceManager = lazy(SETTINGS_TAB_MODULES.email);
const SupportChatManager = lazy(SETTINGS_TAB_MODULES.support);
const SystemLogManager = lazy(SETTINGS_TAB_MODULES.logs);
const SimulationRaces = lazy(() => import('./components/competition-events/SimulationRaces'));
const CompetitionEventsManager = lazy(() => import('./components/competition-events/CompetitionEventsManager'));
const TeacherCompetitionNotice = lazy(() => import('./components/competition-events/TeacherCompetitionNotice'));

const AddUserModal = lazy(() => import('./components/modals/AddUserModal'));
const AdminCardModal = lazy(() => import('./components/modals/AdminCardModal'));
const EditModal = lazy(() => import('./components/modals/EditModal'));
const TaskAppModal = lazy(() => import('./components/modals/TaskAppModal'));
const PermissionModal = lazy(() => import('./components/modals/PermissionModal'));
const AiGuideModal = lazy(() => import('./components/modals/AiGuideModal'));
const EditGiftModal = lazy(() => import('./components/modals/EditGiftModal'));
const ProfileModal = lazy(() => import('./components/modals/ProfileModal'));
const TicketCenter = lazy(() => import('./components/tickets/TicketCenter'));
const ImpersonateDialog = lazy(() => import('./components/impersonation/ImpersonateDialog'));
const ContestCard = lazy(() => import('./components/cards/ContestCard'));
const AgentTaskCard = lazy(() => import('./components/cards/AgentTaskCard'));
const CATEGORY_FLIP_ID = 'category-flip';
const SETTINGS_EXIT_FALLBACK_MS = 520;
const CardLoadingNotice = () => <div className="min-h-[190px] rounded-3xl border border-slate-200/60 bg-white/60 p-5 dark:border-slate-700 dark:bg-slate-900/60" role="status" aria-live="polite"><Loader2 className="mx-auto mt-10 h-5 w-5 animate-spin text-slate-400" /><span className="sr-only">正在加载卡片…</span></div>;
export default function Dashboard({ auth, site, appearance }) {
    const {
        currentUser, token, authStatus, isNavbarTransitioning, completeNavbarTransition,
        refreshCurrentUser, updateCurrentUser, isAdmin, canManageUsers, handleLogout,
        isImpersonating, startImpersonation
    } = auth;
    const { siteConfig, siteConfigLoadError, fetchSiteConfig, persistSiteConfig } = site;
    const {
        isDarkMode, uiThemeSettings, effectiveLightDark, saveUiThemeSettings, activeThemeColor,
        activeImmersive, systemEffects, accentStyle, renderBackground, savedSettings, showPreview, previewView, hasWallpaper
    } = appearance;

    const currentUserId = currentUser?.id;
    const currentUserRole = currentUser?.role;
    const handleProfileSaved = useCallback((savedUser) => {
        if (!token || localStorage.getItem('authToken') !== token) return null;
        if (savedUser) {
            if (String(savedUser.id) !== String(currentUserId)) return null;
            return updateCurrentUser(savedUser);
        }
        return refreshCurrentUser();
    }, [currentUserId, refreshCurrentUser, token, updateCurrentUser]);
    const [pageView, setPageView] = useState({ accountId: null, page: 'dashboard', showSettings: false, dashboardScroll: 0 });
    const pageStage = useRef(null);
    const settingsAvailable = canManageUsers && pageView.accountId === currentUserId;
    const settingsActive = settingsAvailable && pageView.page === 'settings';
    const settingsMounted = settingsAvailable && pageView.showSettings;
    const activePage = settingsActive ? 'settings' : 'dashboard';

    const finishSettingsExit = useCallback(() => {
        setPageView(view => view.page === 'dashboard' && view.showSettings ? { ...view, showSettings: false } : view);
    }, []);

    useEffect(() => {
        if (settingsActive || !settingsMounted) return undefined;
        const timer = window.setTimeout(finishSettingsExit, SETTINGS_EXIT_FALLBACK_MS);
        return () => window.clearTimeout(timer);
    }, [finishSettingsExit, settingsActive, settingsMounted]);

    const navigatePage = page => {
        if (page === activePage || (page === 'settings' && !canManageUsers)) return;
        const outgoingScroll = window.scrollY;
        const dashboardScroll = settingsActive ? pageView.dashboardScroll : outgoingScroll;
        const nextScroll = page === 'dashboard' ? dashboardScroll : 0;

        // Switch document flow before changing scroll, then pin the outgoing
        // pane to the same viewport position for its horizontal transition.
        flushSync(() => setPageView({
            accountId: currentUserId, page, dashboardScroll, showSettings: page === 'settings' || !prefersReducedMotion()
        }));
        if (window.scrollY !== nextScroll) window.scrollTo({ top: nextScroll, behavior: 'instant' });
        pageStage.current?.style.setProperty('--dashboard-outgoing-top', `${window.scrollY - outgoingScroll}px`);
    };

    const [isCardEditMode, setIsCardEditMode] = useState(false);

    // Data
    const [users, setUsers] = useState([]);
    const [giftUsers, setGiftUsers] = useState([]);
    const [usersLoadError, setUsersLoadError] = useState('');
    const [usersPage, setUsersPage] = useState(1);
    const [usersPageSize] = useState(50);
    const [usersTotal, setUsersTotal] = useState(0);
    const [usersSelectableTotal, setUsersSelectableTotal] = useState(0);
    const [usersFilters, setUsersFilters] = useState({});
    const [usersTotalPages, setUsersTotalPages] = useState(1);
    const [usersAppliedSearch, setUsersAppliedSearch] = useState('');
    const [usersListRevision, setUsersListRevision] = useState(0);
    const [usersSearch, setUsersSearch] = useState('');
    // Super administrators browse one group at a time: 'all', 'direct' or an administrator id.
    const [usersGroup, setUsersGroup] = useState('all');
    const [debouncedUsersSearch, setDebouncedUsersSearch] = useState('');
    const usersRequestIdRef = useRef(0);
    const [classOptions, setClassOptions] = useState([]);
    const [ssoConfigsLoadError, setSsoConfigsLoadError] = useState('');
    const [announcements, setAnnouncements] = useState([]);
    const [gifts, setGifts] = useState([]);
    const [contentLoadError, setContentLoadError] = useState('');
    const [ssoConfigs, setSsoConfigs] = useState([]);
    const contentRevisionRef = useRef({ announcements: '', gifts: '' });
    const contentRequestRef = useRef(null);
    const [isPageVisible, setIsPageVisible] = useState(() => typeof document === 'undefined' || document.visibilityState === 'visible');

    // Config
    const [aiConfig, setAiConfig] = useState(DEFAULT_AI_CONFIG);

    const {
        links, setLinks, linksPhase, linksLoadedForSession, openedAtLogin, linksLoadError,
        studentAccountsByCard, setStudentAccountsByCard, studentAccountsLoadError,
        fetchLinks, fetchStudentAccounts, completeLinksReveal, resetCompetitionCatalog
    } = useCompetitionCatalog({
        token,
        currentUser,
        revealEnabled: uiThemeSettings.systemEffects.dashboardCardReveal !== false
    });
    const refreshCompetitionBindings = useCallback(() => {
        if (token && localStorage.getItem('authToken') === token) return fetchLinks({ animate: false });
    }, [fetchLinks, token]);
    const checksPending = links.some(link => ['new', 'queued', 'testing', 'checking', 'recovering', 'cleanup_retry', 'cleanup_only', 'retrying'].includes(link.ssoCheckState));
    useEffect(() => {
        if (!checksPending || !token) return;
        const timer = setInterval(() => { if (!document.hidden) void refreshCompetitionBindings(); }, 10000);
        return () => clearInterval(timer);
    }, [checksPending, refreshCompetitionBindings, token]);
    const [returnedGroupTask, setReturnedGroupTask] = useState(null);
    const { spotlightId: spotlightAgentTaskId, spotlightAgentTask } = useAgentTaskSpotlight();
    const {
        agentScoreStates, refreshAgentTaskScore, refreshReturnedAgentTask, trackAgentTaskReturn, handleResetAgentTask
    } = useAgentTaskResults({
        token, userId: currentUserId, links, setLinks, fetchLinks,
        // Coming back to this tab from the platform: point out the card
        // without moving the page if it is already in view.
        onAgentTaskReturn: link => spotlightAgentTask(link.id, { center: false })
    });
    useEffect(() => {
        if (authStatus !== 'authenticated' || !linksLoadedForSession
            || (linksPhase !== 'ready' && linksPhase !== 'revealing')) return;
        const url = new URL(window.location.href);
        const taskIds = url.searchParams.getAll('agentTaskId');
        if (!taskIds.length) return;

        url.searchParams.delete('agentTaskId');
        window.history.replaceState(window.history.state, '', url);
        const id = Number(taskIds[0]);
        if (taskIds.length !== 1 || !Number.isSafeInteger(id) || id <= 0 || String(id) !== taskIds[0]) return;
        const task = links.find(link => link.id === id && link.ssoMethod === 'paasV2');
        if (!task) return;
        if (task.agentGroupId) setReturnedGroupTask(task.id);
        refreshReturnedAgentTask(task);
        // The platform sent the user back to a fresh page: take them to the
        // task they just worked on and make it glow.
        void spotlightAgentTask(task.id, { center: true });
    }, [authStatus, links, linksLoadedForSession, linksPhase, refreshReturnedAgentTask, spotlightAgentTask]);
    const [dashboardNow, setDashboardNow] = useState(() => Date.now());
    const categoryGridRef = useRef(null);
    const { queue: preparation, states: preparationStates } = useAccountPreparation({
        token: authStatus === 'authenticated' && linksLoadedForSession ? token : null,
        role: currentUserRole, opened: openedAtLogin, links, accounts: studentAccountsByCard,
        now: dashboardNow, setLinks, setAccounts: setStudentAccountsByCard
    });
    const {
        createPanel, setCreatePanel, creatingStudentCardId, deletingStudentKey,
        classActionKey, openingCompetitionKeys, repairFailuresByCard,
        handleCreateStudent, handleDeleteStudent, handleDeleteClass,
        handleInitializeClass, handleRepairAccountReadiness, handleRestoreClass,
        handleOpenCompetition, handleRequestManualCredential, handleOpenAdminEntry
    } = useCompetitionActions({
        token,
        currentUser,
        setLinks,
        preparation,
        setStudentAccountsByCard,
        trackAgentTaskReturn,
        refreshAgentTaskScore,
        refreshCompetitionBindings
    });

    // UI
    const [searchTerm, setSearchTerm] = useState('');
    // 每次进入默认采用连续排列；用户主动点击后，本次页面会话才按分类分行。
    const [categoryArrangeEnabled, setCategoryArrangeEnabled] = useState(false);

    const [settingsTab, setSettingsTab] = useState(() => currentUser?.role === 'super_admin' ? 'api' : 'users');
    const settingsNavRef = useRef(null);
    // On phones the tab strip scrolls sideways: keep the current tab in view
    // (only the strip moves, never the page).
    useEffect(() => {
        const nav = settingsNavRef.current;
        const active = nav?.querySelector('[aria-current="page"]');
        if (!nav || !active || nav.scrollWidth <= nav.clientWidth) return;
        const left = active.getBoundingClientRect().left - nav.getBoundingClientRect().left + nav.scrollLeft;
        if (left < nav.scrollLeft || left + active.offsetWidth > nav.scrollLeft + nav.clientWidth) {
            nav.scrollTo({ left: Math.max(0, left - 16), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
        }
    }, [settingsTab, activePage]);
    const [usersLoading, setUsersLoading] = useState(false);

    // Modals
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [simulationManager, setSimulationManager] = useState(null);
    const [isCompetitionEventsOpen, setIsCompetitionEventsOpen] = useState(false);
    const [isImpersonateOpen, setIsImpersonateOpen] = useState(false);
    const [isTaskAppModalOpen, setIsTaskAppModalOpen] = useState(false);
    const [taskAppSoftwareUnique, setTaskAppSoftwareUnique] = useState('');
    const [platformToEdit, setPlatformToEdit] = useState('');
    const [agentPlatforms, setAgentPlatforms] = useState(DEFAULT_AGENT_PLATFORMS);
    const [agentPlatformsLoadError, setAgentPlatformsLoadError] = useState('');
    const [isProfileModalOpen, setIsProfileModalOpen] = useState(false);
    const [isTicketCenterOpen, setIsTicketCenterOpen] = useState(false);
    const { count: ticketUnread, refresh: refreshTicketUnread } = useTicketUnread(authStatus === 'authenticated' ? token : null);
    const isTicketStaff = currentUserRole === 'super_admin' || currentUserRole === 'admin';
    // Only the super administrator answers support conversations; administrators chat like any user.
    const canManageSupport = isAdmin;
    const canManageCompetitionEvents = isAdmin || currentUserRole === 'admin';
    const platformRequestRef = useRef(0);
    const [isAiModalOpen, setIsAiModalOpen] = useState(false);
    const [isPermissionModalOpen, setIsPermissionModalOpen] = useState(false);
    const [isEditGiftModalOpen, setIsEditGiftModalOpen] = useState(false);
    const [isAddUserModalOpen, setIsAddUserModalOpen] = useState(false);
    const [deletingAccountId, setDeletingAccountId] = useState(null);
    const [deletedAccountIds, setDeletedAccountIds] = useState(() => new Set());

    const loadAgentPlatforms = useCallback(async ({ signal } = {}) => {
        if (!token) return [];
        const requestId = ++platformRequestRef.current;
        const data = await api.get('/paas-v2/platforms', { signal, fallback: '软件平台读取失败' });
        const platforms = normalizeAgentPlatforms(Array.isArray(data) ? data : data.platforms);
        if (requestId === platformRequestRef.current && !signal?.aborted) {
            setAgentPlatforms(platforms);
            setAgentPlatformsLoadError('');
        }
        return platforms;
    }, [token]);

    useEffect(() => {
        if (!token) {
            platformRequestRef.current += 1;
            setAgentPlatforms(DEFAULT_AGENT_PLATFORMS);
            setIsProfileModalOpen(false);
            return undefined;
        }
        const controller = new AbortController();
        loadAgentPlatforms({ signal: controller.signal }).catch(error => {
            if (error.name !== 'AbortError') setAgentPlatformsLoadError(error.message || '软件平台读取失败');
        });
        return () => controller.abort();
    }, [token, loadAgentPlatforms]);

    // 📢 公告状态管理
    const [isAnnouncementVisible, setIsAnnouncementVisible] = useState(true);
    const [isAnnouncementClosing, setIsAnnouncementClosing] = useState(false);

    const serverTimeOffsetRef = useRef(0);
    const announcementCloseAnimationTimerRef = useRef(null);

    // Selection
    const [editingLink, setEditingLink] = useState(null);
    const [currentAiLink, setCurrentAiLink] = useState(null);
    const [targetUserForPermission, setTargetUserForPermission] = useState(null);
    const [editingGift, setEditingGift] = useState(null);

    // Forms
    const [giftForm, setGiftForm] = useState({ title: '', content: '', type: 'link', targetUsers: [] });

    const activeAnnouncement = useMemo(() => announcements.find(item => {
        const closeAt = item.closeAt ? new Date(item.closeAt).getTime() : null;
        const isScheduled = !closeAt || Number.isNaN(closeAt) || closeAt > dashboardNow;
        return isScheduled && (
            currentUser?.role === 'super_admin' || !item.targetType || item.targetType === 'all' || item.targetType === currentUser?.role
        );
    }) || null, [announcements, currentUser?.role, dashboardNow]);

    // Announcement dismissal animation
    const triggerCloseAnnouncement = useCallback(() => {
        window.clearTimeout(announcementCloseAnimationTimerRef.current);
        setIsAnnouncementClosing(true);
        announcementCloseAnimationTimerRef.current = window.setTimeout(() => {
            setIsAnnouncementVisible(false);
            setIsAnnouncementClosing(false);
        }, 700);
    }, []);

    // ⏳ 倒计时逻辑
    useEffect(() => {
        if (!activeAnnouncement || !isAnnouncementVisible || isAnnouncementClosing || Number(activeAnnouncement.duration) <= 0) return undefined;
        const timer = window.setTimeout(triggerCloseAnnouncement, Number(activeAnnouncement.duration) * 1000);
        return () => window.clearTimeout(timer);
    }, [activeAnnouncement, isAnnouncementVisible, isAnnouncementClosing, triggerCloseAnnouncement]);

    useEffect(() => {
        if (!activeAnnouncement || !isAnnouncementVisible || isAnnouncementClosing || !activeAnnouncement.closeAt) return undefined;
        const closeAt = new Date(activeAnnouncement.closeAt).getTime();
        const remaining = closeAt - dashboardNow;
        if (!Number.isFinite(remaining) || remaining <= 0) return undefined;
        const timer = window.setTimeout(triggerCloseAnnouncement, remaining);
        return () => window.clearTimeout(timer);
    }, [activeAnnouncement, isAnnouncementVisible, isAnnouncementClosing, dashboardNow, triggerCloseAnnouncement]);

    useEffect(() => {
        window.clearTimeout(announcementCloseAnimationTimerRef.current);
        setIsAnnouncementVisible(Boolean(activeAnnouncement));
        setIsAnnouncementClosing(false);
    }, [activeAnnouncement]);

    useEffect(() => () => window.clearTimeout(announcementCloseAnimationTimerRef.current), []);

    useEffect(() => {
        const handleVisibilityChange = () => {
            const visible = document.visibilityState === 'visible';
            setIsPageVisible(visible);
            if (visible) setDashboardNow(Date.now() + serverTimeOffsetRef.current);
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        return () => document.removeEventListener('visibilitychange', handleVisibilityChange);
    }, []);

    useEffect(() => {
        if (!isPageVisible) return undefined;
        const timer = window.setInterval(() => setDashboardNow(Date.now() + serverTimeOffsetRef.current), 30_000);
        return () => window.clearInterval(timer);
    }, [isPageVisible]);

    useEffect(() => {
        if (!currentUserId) return;
        setSettingsTab(currentUserRole === 'super_admin' ? 'api' : 'users');
    }, [currentUserId, currentUserRole]);

    const ADMIN_TABS = isAdmin ? [
        { id: 'api', label: 'API 设置', icon: Sparkles },
        { id: 'sso', label: '免密登录配置', icon: Key },
        { id: 'account-api', label: '账号管理 API', icon: Network },
        { id: 'database', label: '数据库配置', icon: Database },
        { id: 'email', label: '邮件服务', icon: Mail },
        { id: 'users', label: '用户管理', icon: Users },
        { id: 'support', label: '客服管理', icon: Headset },
        { id: 'announcements', label: '系统公告', icon: Megaphone },
        { id: 'gifts', label: '赠送礼物', icon: Gift },
        { id: 'site', label: '站点设置', icon: Palette },
        { id: 'logs', label: '日志管理', icon: ScrollText }
    ] : [
        { id: 'users', label: '用户管理', icon: Users }
    ];
    const settingsTabIds = ADMIN_TABS.map(tab => tab.id).join(',');
    const ssoTabSelected = settingsTab === 'sso';
    const [settingsPanels, setSettingsPanels] = useState(() => new Set());
    const settingsSectionRef = useRef(null);
    const settingsContentRef = useRef(null);
    useModalSizeTransition(settingsSectionRef, settingsContentRef, { open: settingsMounted });

    // Visited tabs stay mounted (hidden) so switching back keeps their data and
    // edits. Once the browser is idle the remaining tabs download, and on larger
    // screens mount hidden as well, so the first visit to each is ready too.
    // Phones only download them: mounting every tab at once (wallpapers,
    // previews, editors) can exhaust mobile Safari's memory and reload the page.
    useEffect(() => {
        if (!settingsMounted) {
            setSettingsPanels(current => (current.size ? new Set() : current));
            return;
        }
        setSettingsPanels(current => (current.has(settingsTab) ? current : new Set(current).add(settingsTab)));
    }, [settingsMounted, settingsTab]);
    useEffect(() => {
        if (!settingsMounted) return undefined;
        const ids = settingsTabIds.split(',');
        const warm = () => {
            void Promise.allSettled(ids.map(id => SETTINGS_TAB_MODULES[id]?.()));
            if (window.matchMedia?.('(max-width: 767px)').matches) return;
            setSettingsPanels(current => new Set([...current, ...ids]));
        };
        if (typeof window.requestIdleCallback === 'function') {
            const handle = window.requestIdleCallback(warm, { timeout: 1500 });
            return () => window.cancelIdleCallback(handle);
        }
        const timer = window.setTimeout(warm, 600);
        return () => window.clearTimeout(timer);
    }, [settingsMounted, settingsTabIds]);
    const settingsPanel = (id, element) => {
        const shown = settingsTab === id;
        if (!shown && !settingsPanels.has(id)) return null;
        return (
            <div key={id} className="settings-panel" hidden={!shown}>
                {/* One boundary per tab: a tab still downloading never blanks the visible one. */}
                <Suspense fallback={shown ? (
                    <div className="flex min-h-[420px] items-center justify-center">
                        <Loader2 className="h-6 w-6 animate-spin text-indigo-500" />
                    </div>
                ) : null}>{element}</Suspense>
            </div>
        );
    };

    // Effects
    useEffect(() => {
        if (currentUserId && token) {
            const updateDeviceInfo = async () => {
                const deviceInfo = { userAgent: navigator.userAgent, screenResolution: `${window.screen.width}x${window.screen.height}` };
                try { await api.patch(`/users/${currentUserId}/device`, deviceInfo, { retry: 0, fallback: '设备信息上报失败' }); } catch (e) { if (localStorage.getItem('authToken') === token) notify(e.message || '设备信息上报失败', 'warning'); }
            };
            updateDeviceInfo();
        }
    }, [currentUserId, token]);

    const fetchUsers = useCallback(async ({ signal, page = usersPage, search = debouncedUsersSearch, group = usersGroup } = {}) => {
        if (!token) return;
        const requestId = ++usersRequestIdRef.current;
        setUsersLoading(true);
        setUsersLoadError('');
        try {
            const grouped = settingsTab === 'users';
            const query = new URLSearchParams({ page: String(grouped ? page : 1), pageSize: String(usersPageSize) });
            if (grouped) {
                const filters = Object.entries(usersFilters).filter(([, value]) => value);
                query.set('view', filters.length ? 'filtered' : 'hierarchy');
                for (const [key, value] of filters) query.set(key, value);
                if (search.trim()) query.set('search', search.trim());
                if (group !== 'all') query.set('group', group);
            }
            const data = await api.get(`/users?${query.toString()}`, {
                fallback: '用户列表读取失败',
                signal,
                retry: 0
            });
            if (requestId !== usersRequestIdRef.current) return;
            const list = Array.isArray(data) ? data : (data.users || []);
            if (!grouped) {
                setGiftUsers(list);
                return;
            }
            setUsers(list);
            setUsersTotal(Number(data.total ?? list.length));
            setUsersSelectableTotal(Number(data.selectableTotal ?? data.total ?? 0));
            setUsersTotalPages(data.totalPages || 1);
            setUsersAppliedSearch(search.trim());
            setUsersListRevision(requestId);
            if (page > data.totalPages) setUsersPage(data.totalPages);
        } catch (e) {
            if (e.name !== 'AbortError' && requestId === usersRequestIdRef.current) {
                setUsersLoadError(e.message || '用户列表读取失败，请重试');
            }
        } finally {
            if (requestId === usersRequestIdRef.current) setUsersLoading(false);
        }
    }, [debouncedUsersSearch, settingsTab, token, usersFilters, usersGroup, usersPage, usersPageSize]);
    const fetchClasses = useCallback(async () => {
        if (!token) return;
        try {
            const rows = await api.get('/users/classes', { fallback: '班级列表读取失败' });
            if (localStorage.getItem('authToken') === token && Array.isArray(rows)) setClassOptions(rows);
        } catch { /* 保留从用户列表派生的回退数据 */ }
    }, [token]);
    const searchUsersForGift = useCallback(async (keyword) => {
        const query = new URLSearchParams({ search: String(keyword || '').trim(), pageSize: '50', page: '1' });
        const data = await api.get(`/users?${query.toString()}`, { fallback: '用户搜索失败', retry: 0 });
        return Array.isArray(data) ? data : (data.users || []);
    }, []);
    const fetchSsoConfigs = useCallback(async () => {
        if (!token || !isAdmin) return;
        setSsoConfigsLoadError('');
        try {
            const configs = await api.get('/sso-config', { fallback: 'SSO 配置读取失败' });
            if (localStorage.getItem('authToken') === token) setSsoConfigs(configs);
        } catch (e) {
            if (localStorage.getItem('authToken') === token) setSsoConfigsLoadError(e.message || 'SSO 配置读取失败，请重试');
        }
    }, [isAdmin, token]);
    const fetchSharedContent = useCallback(async () => {
        if (!token) return;
        if (contentRequestRef.current) return contentRequestRef.current;
        const requestToken = token;
        const request = (async () => {
            try {
                const revisions = contentRevisionRef.current;
                const query = new URLSearchParams({
                    announcementRevision: revisions.announcements || '',
                    giftRevision: revisions.gifts || ''
                });
                const data = await api.get(`/content/updates?${query.toString()}`, { fallback: '公告和礼物读取失败' });
                if (localStorage.getItem('authToken') !== requestToken) return false;
                const announcementRevision = Number(data.announcements?.revision);
                if (data.announcements?.changed && announcementRevision >= Number(contentRevisionRef.current.announcements)) {
                    setAnnouncements(Array.isArray(data.announcements.items) ? data.announcements.items : []);
                    contentRevisionRef.current.announcements = String(announcementRevision);
                }
                if (data.gifts?.changed) setGifts(Array.isArray(data.gifts.items) ? data.gifts.items : []);
                contentRevisionRef.current = {
                    announcements: contentRevisionRef.current.announcements,
                    gifts: String(data.gifts?.revision ?? revisions.gifts ?? '')
                };
                const serverTime = Date.parse(data.serverTime);
                if (Number.isFinite(serverTime)) {
                    serverTimeOffsetRef.current = serverTime - Date.now();
                    setDashboardNow(serverTime);
                }
                setContentLoadError('');
                return true;
            } catch (e) {
                if (localStorage.getItem('authToken') !== requestToken) return false;
                setContentLoadError(e.message || '公告和礼物读取失败，请重试');
                return false;
            } finally {
                if (contentRequestRef.current === request) contentRequestRef.current = null;
            }
        })();
        contentRequestRef.current = request;
        return request;
    }, [token]);

    const fetchAiConfig = useCallback(async () => {
        if (!token) return;
        try {
            const serverConfig = await api.get('/ai/config', { fallback: 'AI 配置读取失败' });
            if (localStorage.getItem('authToken') !== token) return;
            setAiConfig({ ...DEFAULT_AI_CONFIG, ...serverConfig });
        } catch (e) { if (localStorage.getItem('authToken') === token) notify(e.message || 'AI 配置读取失败', 'warning'); }
    }, [token]);

    useEffect(() => {
        // The SSO tab is mounted ahead of time, so load its list when settings
        // opens and refresh it again whenever the tab is selected.
        if (token && isAdmin && (isModalOpen || isTaskAppModalOpen || activePage === 'settings')) fetchSsoConfigs();
    }, [activePage, fetchSsoConfigs, isAdmin, isModalOpen, isTaskAppModalOpen, ssoTabSelected, token]);

    useEffect(() => {
        setContentLoadError('');
        contentRevisionRef.current = { announcements: '', gifts: '' };
        contentRequestRef.current = null;
        usersRequestIdRef.current += 1;
        setUsers([]); setGiftUsers([]); setClassOptions([]);
        setDeletedAccountIds(new Set());
        setUsersFilters({}); setUsersSelectableTotal(0);
        setUsersTotal(0); setUsersTotalPages(1); setUsersAppliedSearch('');
        setUsersLoadError(''); setUsersLoading(false); setUsersPage(1); setUsersGroup('all');
        setSsoConfigs([]); setSsoConfigsLoadError(''); setIsProfileModalOpen(false); setIsTicketCenterOpen(false);
        setIsModalOpen(false); setIsTaskAppModalOpen(false); setTaskAppBoxAction(''); setIsPermissionModalOpen(false); setIsAddUserModalOpen(false);
        setAnnouncements([]); setGifts([]);
        setAiConfig(DEFAULT_AI_CONFIG);
        if (token && currentUserId) {
            fetchLinks({ animate: true });
            fetchStudentAccounts();
            fetchAiConfig();
        } else {
            resetCompetitionCatalog();
            setAnnouncements([]);
            setGifts([]);
        }
    }, [currentUserId, currentUserRole, fetchAiConfig, fetchLinks, fetchStudentAccounts, resetCompetitionCatalog, token]);

    useEffect(() => {
        if (!token || !currentUserId || !isPageVisible) return undefined;
        let cancelled = false;
        let timer = null;
        const poll = async () => {
            const succeeded = await fetchSharedContent();
            if (cancelled) return;
            const baseDelay = succeeded === false ? 60_000 : 30_000;
            const jitter = Math.floor(Math.random() * 5_000);
            timer = window.setTimeout(poll, baseDelay + jitter);
        };
        poll();
        return () => {
            cancelled = true;
            if (timer) window.clearTimeout(timer);
        };
    }, [currentUserId, currentUserRole, fetchSharedContent, isPageVisible, token]);

    useEffect(() => {
        const timer = window.setTimeout(() => setDebouncedUsersSearch(usersSearch.trim()), 300);
        return () => window.clearTimeout(timer);
    }, [usersSearch]);

    useEffect(() => {
        if (!token || !canManageUsers || activePage !== 'settings') return;
        const controller = new AbortController();
        switch (settingsTab) {
            case 'users':
            case 'gifts':
                fetchUsers({ signal: controller.signal });
                break;
            default: break;
        }
        if (settingsTab === 'users') fetchClasses();
        return () => controller.abort();
    }, [activePage, canManageUsers, debouncedUsersSearch, fetchClasses, fetchUsers, settingsTab, token, usersPage]);

    const receivedGifts = useMemo(() => gifts.filter(gift => gift.targetUserId === currentUserId), [currentUserId, gifts]);

    const sentGiftsWithUser = useMemo(() => {
        if (!isAdmin) return [];
        return gifts.map(gift => {
            const recipient = giftUsers.find(u => u.id === gift.targetUserId);
            return { ...gift, recipientName: gift.recipientName || (recipient ? recipient.username : '未知用户') };
        }).sort((a, b) => new Date(b.sentAt) - new Date(a.sentAt));
    }, [gifts, giftUsers, isAdmin]);

    const availableClasses = useMemo(() => {
        if (classOptions.length) return classOptions;
        return users
            .filter(user => user.role === 'teacher' && user.class_id)
            .map(user => ({ id: user.class_id, name: user.class_name || user.username, teacherUserId: user.id, teacherUsername: user.username, studentCount: user.studentCount }));
    }, [users, classOptions]);

    const filteredLinks = useMemo(() => {
        // 如果 links 不是数组，返回空数组防止报错
        if (!Array.isArray(links)) return [];

        // A card whose time is up disappears for everyone; in card edit mode
        // whoever manages it still sees it, to extend or delete it.
        const base = links.filter(link => (isCardEditMode && (isAdmin || link.ownCard)) || !isCardExpired(link, dashboardNow));
        const keyword = String(searchTerm || '').trim().toLocaleLowerCase('zh-CN');
        if (!keyword) return base;
        return base.filter(link => {
            const title = String(link.title || '').toLocaleLowerCase('zh-CN');
            const category = String(link.category || '未分类').toLocaleLowerCase('zh-CN');
            const moduleTitle = String(link.agentModule?.title || '').toLocaleLowerCase('zh-CN');
            return title.includes(keyword) || category.includes(keyword) || moduleTitle.includes(keyword) || link.agentGroupTitle?.toLowerCase().includes(keyword);
        });
    }, [dashboardNow, isAdmin, isCardEditMode, links, searchTerm]);

    const competitionLinks = useMemo(() => filteredLinks.filter(link => link.ssoMethod !== 'paasV2'), [filteredLinks]);
    const agentLinks = useMemo(() => filteredLinks.filter(link => link.ssoMethod === 'paasV2'), [filteredLinks]);

    const groupedLinks = useMemo(() => {
        const groups = {};
        competitionLinks.forEach(link => {
            const cat = link.category || '未分类';
            if (!groups[cat]) groups[cat] = { title: cat, items: [] };
            groups[cat].items.push(link);
        });
        return Object.entries(groups).sort((a, b) => a[0].localeCompare(b[0]));
    }, [competitionLinks]);

    // Arranging only reorders competition cards; agent tasks have their own modules.
    const canArrangeCategories = useMemo(
        () => links.filter(link => link.ssoMethod !== 'paasV2').length > 1, [links]);
    // Until the cards load, keep the button's slot (hidden) if it showed last
    // time, so the navbar search does not slide sideways when it appears.
    const [categoryArrangeHint] = useState(() => {
        try { return localStorage.getItem(CATEGORY_ARRANGE_HINT_KEY) === '1'; } catch { return false; }
    });
    useEffect(() => {
        if (!linksLoadedForSession) return;
        try { localStorage.setItem(CATEGORY_ARRANGE_HINT_KEY, canArrangeCategories ? '1' : '0'); } catch { /* storage unavailable */ }
    }, [linksLoadedForSession, canArrangeCategories]);
    const showCategoryArrange = linksLoadedForSession ? canArrangeCategories : categoryArrangeHint;
    // Category switching is a FLIP glide on the live cards rather than a
    // full-page View Transition: a View Transition freezes the page into a
    // snapshot that swallows clicks until it ends, so a quick second click
    // was lost. Here the page stays interactive and a second click reverses
    // from wherever each card is currently drawn.
    const toggleCategoryArrange = useCallback(() => {
        const updateLayout = () => setCategoryArrangeEnabled(enabled => !enabled);
        const grid = categoryGridRef.current;
        if (!grid || prefersReducedMotion() || typeof grid.animate !== 'function') {
            updateLayout();
            return;
        }
        const cardsBefore = [...grid.querySelectorAll('[data-flip-id]')];
        const before = new Map(cardsBefore.map(card => [card.dataset.flipId, card.getBoundingClientRect()]));
        for (const card of cardsBefore) {
            for (const animation of card.getAnimations()) if (animation.id === CATEGORY_FLIP_ID) animation.cancel();
        }
        flushSync(updateLayout);
        for (const card of grid.querySelectorAll('[data-flip-id]')) {
            const previous = before.get(card.dataset.flipId);
            if (!previous) continue;
            const next = card.getBoundingClientRect();
            const dx = previous.left - next.left;
            const dy = previous.top - next.top;
            if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
            // The independent `translate` property leaves the side-panel
            // `transform` offset on these cards untouched.
            const animation = card.animate(
                [{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }],
                { duration: 560, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
            );
            animation.id = CATEGORY_FLIP_ID;
            card.classList.add('category-flip-moving');
            const settle = () => {
                const stillMoving = card.getAnimations().some(other => other.id === CATEGORY_FLIP_ID && other.playState === 'running');
                if (!stillMoving) card.classList.remove('category-flip-moving');
            };
            animation.finished.then(settle, settle);
        }
    }, []);
    // One flat, keyed list in both modes, so switching only reorders the
    // existing card components instead of unmounting and rebuilding them.
    const orderedCompetitionCards = useMemo(() => {
        if (!categoryArrangeEnabled) return competitionLinks.map((link, index) => ({ link, section: 0, index, breakBefore: null }));
        return groupedLinks.flatMap(([category, group], section) => group.items.map((link, index) => ({
            link, section, index, breakBefore: section > 0 && index === 0 ? category : null
        })));
    }, [categoryArrangeEnabled, competitionLinks, groupedLinks]);

    const directory = useAgentDirectory(token, isAdmin, links, searchTerm);
    // Opens the agent window on its box form: 'new' adds a box, 'group:<id>' edits a custom box.
    const [taskAppBoxAction, setTaskAppBoxAction] = useState('');
    const refreshGroups = () => Promise.all([directory.load(), fetchLinks({ animate: false })]);
    const [agentDrop, setAgentDrop] = useState(null);
    const dragAgent = useAgentDrag(isAdmin && isCardEditMode && !settingsActive, token, links, setLinks, setAgentDrop,
        () => fetchLinks({ animate: false }));
    const agentPlatformGroups = useMemo(() => {
        const metadata = new Map(agentPlatforms.map(platform => [normalizePlatformKey(platform.softwareUnique), platform]));
        const allItems = new Map();
        for (const link of links.filter(item => item.ssoMethod === 'paasV2' && !item.agentGroupId)) {
            const key = normalizePlatformKey(link.paasV2SoftwareUnique || link.softwareUnique || 'PT04');
            if (link.agentDisplayPlatform && normalizePlatformKey(link.agentDisplayPlatform) !== key) continue;
            if (!allItems.has(key)) allItems.set(key, []);
            allItems.get(key).push(link);
        }
        const groups = {};
        const custom = new Map();
        // Display groups are boxes like platforms: their own code watermark and colour.
        const ensureGroup = (id, title, box = {}) => {
            if (!custom.has(id)) custom.set(id, {
                id, key: 'display:' + id, custom: true, label: title, title, code: box.code || '',
                theme: normalizeAgentPlatformTheme(box.theme || (id === 1 ? 'blue' : 'violet')), items: []
            });
            return custom.get(id);
        };
        for (const group of directory.groups) ensureGroup(group.id, group.title, group);
        agentLinks.forEach(link => {
            if (link.agentGroupId) {
                ensureGroup(link.agentGroupId, link.agentGroupTitle, { code: link.agentGroupCode, theme: link.agentGroupTheme }).items.push(link);
                return;
            }
            const key = link.agentDisplayPlatform || link.paasV2SoftwareUnique || link.softwareUnique || 'PT04';
            const normalizedKey = normalizePlatformKey(key);
            if (!groups[normalizedKey]) {
                const platform = metadata.get(normalizedKey);
                groups[normalizedKey] = {
                    key, platform,
                    label: platformLabel(platform, link.category || key),
                    // The header shows the name; the code is a watermark.
                    title: platform?.name || platformLabel(platform, link.category || key),
                    code: platform?.code || '',
                    theme: normalizeAgentPlatformTheme(platform?.theme),
                    sortOrder: platform?.sortOrder ?? 1000,
                    items: [], allItems: allItems.get(normalizedKey) || []
                };
            }
            groups[normalizedKey].items.push(link.agentDisplayPlatform && normalizedKey !== normalizePlatformKey(link.paasV2SoftwareUnique)
                ? { ...link, agentModule: null } : link);
        });
        if (isAdmin && isCardEditMode) {
            for (const [key, platform] of metadata) {
                if (!platform.id || groups[key]) continue;
                groups[key] = { key: platform.softwareUnique, platform, label: platformLabel(platform), title: platform.name,
                    code: platform.code, theme: normalizeAgentPlatformTheme(platform.theme), sortOrder: platform.sortOrder,
                    items: [], allItems: allItems.get(key) || [] };
            }
        }
        for (const item of directory.entries) ensureGroup(item.agentGroupId, item.agentGroupTitle).items.push(item);
        for (const group of custom.values()) {
            group.items.sort((a, b) => (a.agentSortOrder ?? Infinity) - (b.agentSortOrder ?? Infinity));
        }
        const display = [...custom.values()].filter(g => g.items.length || (isAdmin && (isCardEditMode || !searchTerm.trim())))
            .sort((a, b) => Number(a.id === 1) - Number(b.id === 1) || a.id - b.id);
        return Object.entries(groups).sort(([, left], [, right]) => left.sortOrder - right.sortOrder || left.label.localeCompare(right.label, 'zh-CN'))
            .concat(display.map(group => [group.key, group]));
    }, [agentLinks, agentPlatforms, links, directory.groups, directory.entries, isAdmin, isCardEditMode, searchTerm]);
    const competitionFieldHistory = useMemo(() => ({
        categories: [...new Set(links.map(link => String(link.category || '').trim()).filter(Boolean))]
            .sort((left, right) => left.localeCompare(right, 'zh-CN')),
        titles: [...new Set(links.map(link => String(link.title || '').trim()).filter(Boolean))]
            .sort((left, right) => left.localeCompare(right, 'zh-CN'))
    }), [links]);

    // Mutations and event handlers
    const handleSave = async (data) => {
        if (!token) return notify('请先登录', 'warning');
        try {
            if (editingLink) await api.put(`/competitions/${editingLink.id}`, data, { fallback: '保存失败' });
            else {
                const saved = await api.post('/competitions', data, { fallback: '保存失败' });
                if (saved?.ssoCheckState === 'new') notify('卡片已进入检测阶段，可在编辑卡片中查看结果', 'success');
            }
            setIsModalOpen(false); setEditingLink(null); await fetchLinks();
        } catch (e) { notify(e.message, 'error'); }
    };
    const handleDelete = async (id) => {
        if (!token || !await confirmAction({
            title: '删除竞赛卡片',
            message: '删除后无法恢复，确定继续吗？',
            confirmText: '删除'
        })) return;
        try {
            await api.delete(`/competitions/${id}`, { fallback: '删除失败' });
            await fetchLinks();
        } catch (e) { notify(e.message, 'error'); }
    };

    const handleDeleteAgentPlatform = async (group) => {
        if (!token) return notify('请先登录', 'warning');
        const ids = [...new Set((group?.allItems || group?.items || []).map(link => link.id).filter(Boolean))];
        if (!ids.length) return;
        if (!await confirmAction({
            title: '删除智能体模块',
            message: `确定要删除「${group.label}」下的 ${ids.length} 个智能体任务吗？删除后无法恢复。`,
            confirmText: '删除模块'
        })) return;
        try {
            const result = await api.post('/competitions/batch-delete', { ids }, { fallback: '删除失败', timeoutMs: 60_000, retry: 0 });
            await fetchLinks();
            notify(`已删除 ${result.deleted} 个智能体任务`, 'success');
        } catch (error) {
            notify(error.message || '删除失败', 'error');
        }
    };

    // Deleting a custom box keeps its agents: they return to their platform box or Other.
    const handleDeleteAgentGroup = async (group) => {
        if (!token) return notify('请先登录', 'warning');
        // The box's items may be narrowed by the search; the directory counts all of them.
        const count = Number(directory.groups.find(item => item.id === group.id)?.taskCount ?? group.items.length) || 0;
        if (!await confirmAction({
            title: '删除智能体框',
            message: count
                ? `确定删除「${group.title}」吗？框里的 ${count} 个智能体不会删除，会回到各自的软件平台框（没有平台的回到 Other智能体）。`
                : `确定删除空白框「${group.title}」吗？`,
            confirmText: '删除框'
        })) return;
        try {
            await api.delete(`/paas-v2/groups/${group.id}`, { fallback: '智能体框删除失败', retry: 0 });
            await refreshGroups();
            notify('智能体框已删除，框内智能体已归位', 'success');
        } catch (error) {
            notify(error.message || '删除失败', 'error');
        }
    };

    const handleAdminAddUser = async (newUsers) => {
        const result = await api.post('/users/batch', { users: newUsers }, { fallback: '批量创建用户失败', timeoutMs: 60_000, retry: 0 });
        notify(`已成功创建 ${result.count ?? newUsers.length} 个账号`, 'success');
        await Promise.all([fetchUsers(), fetchClasses()]);
    };
    const handleAdminDeleteUser = async (userIds) => {
        await api.delete('/users/batch', {
            body: JSON.stringify({ userIds }),
            fallback: '批量删除用户失败',
            timeoutMs: 60_000,
            retry: 0
        });
        setDeletedAccountIds(previous => new Set([...previous, ...userIds]));
    };
    const handleDeleteAccount = async (account) => {
        if (deletingAccountId != null || !account?.id || Number(account.id) === Number(currentUserId)) return;
        const confirmed = await confirmAction({
            title: '删除账号',
            message: `将永久删除「${account.username}」及其关联数据。此操作无法撤销。`,
            confirmText: '确认删除'
        });
        if (!confirmed) return;
        setDeletingAccountId(account.id);
        try {
            await api.delete(`/users/${account.id}`, { fallback: '删除账号失败', retry: 0, timeoutMs: 60_000 });
            setDeletedAccountIds(previous => new Set(previous).add(account.id));
            notify(`已删除账号「${account.username}」`, 'success');
            await Promise.all([fetchUsers(), fetchClasses()]);
        } catch (error) {
            notify(error.message || '删除账号失败', 'error');
        } finally {
            setDeletingAccountId(null);
        }
    };
    const toggleUserStatus = async (user) => {
        if (!token) return;
        try {
            await api.patch(`/users/${user.id}/status`, { is_disabled: !user.is_disabled }, { fallback: '状态更新失败' });
            await fetchUsers();
            return true;
        } catch (e) { notify(e.message, 'error'); }
    };
    const handleChangeUserClass = async (user, classId) => {
        try {
            await api.patch(`/users/${user.id}/class`, { classId: Number(classId) }, { fallback: '班级调整失败' });
            await Promise.all([fetchUsers(), fetchClasses()]);
            return true;
        } catch (e) { notify(e.message, 'error'); }
    };
    const handleSavePermissions = async (userId, selectedIds, timeRules) => {
        try {
            await api.patch(`/users/${userId}/permissions`, { permissions: selectedIds, timeRules }, { fallback: '权限保存失败' });
            setIsPermissionModalOpen(false); setTargetUserForPermission(null); notify('权限已更新', 'success');
            await fetchUsers();
        } catch (e) { notify(e.message, 'error'); }
    };

    const saveAiConfig = async (newConfig) => {
        const configToSave = newConfig || aiConfig;
        try {
            const data = await api.put('/ai/config', configToSave, { fallback: 'AI 配置保存失败', timeoutMs: 15_000, retry: 0 });
            setAiConfig({ ...DEFAULT_AI_CONFIG, ...data.config });
            return { success: true, config: data.config };
        } catch (e) {
            return { success: false, error: e.message };
        }
    };

    const testAiConfig = async (configToTest) => {
        try {
            const data = await api.post('/ai/test', configToTest || aiConfig, { fallback: 'AI 连接测试失败', timeoutMs: 55_000, retry: 0 });
            return { success: true, ...data };
        } catch (e) {
            return { success: false, error: e.message };
        }
    };

    const discoverAiModels = async (configToDiscover) => {
        try {
            const data = await api.post('/ai/models/discover', configToDiscover || aiConfig, {
                fallback: '上游模型识别失败', timeoutMs: 20_000, retry: 0
            });
            return { success: true, ...data };
        } catch (e) {
            return { success: false, error: e.message };
        }
    };

    const handleUpdateAnnouncements = async (operation, item) => {
        const path = `/content/announcements/${encodeURIComponent(item.id)}`;
        const options = { fallback: '公告保存失败', retry: 0 };
        try {
            let result;
            if (operation === 'create') result = await api.post('/content/announcements', item, options);
            else if (operation === 'edit') result = await api.patch(path, item, options);
            else result = await api.delete(path, { ...options, body: JSON.stringify({ version: item.version }) });
            if (localStorage.getItem('authToken') !== token) return false;
            if (Number(result.revision) >= Number(contentRevisionRef.current.announcements)) {
                setAnnouncements(result.announcements);
                contentRevisionRef.current.announcements = String(result.revision);
            }
            return true;
        } catch (error) {
            if (localStorage.getItem('authToken') !== token) return false;
            notify(error.message, 'error');
            if (error.status === 409) await fetchSharedContent();
            return false;
        }
    };

    const handleSendGift = async () => {
        if (!giftForm.title || !giftForm.targetUsers.length) return notify('请完善礼物信息', 'warning');
        const newGifts = giftForm.targetUsers.map(uid => ({
            id: crypto.randomUUID(),
            targetUserId: uid,
            title: giftForm.title,
            content: giftForm.content,
            type: giftForm.type,
            sentAt: new Date().toISOString(),
            read: false
        }));
        try {
            await api.post('/content/gifts', newGifts, { fallback: '礼物发送失败' });
            setGifts(current => [...current, ...newGifts]);
            // The revision is global: other gift changes may lie between ours and the last poll, so reload.
            void fetchSharedContent();
            setGiftForm({ title: '', content: '', type: 'link', targetUsers: [] });
            notify('发送成功', 'success');
        } catch (e) { notify(e.message, 'error'); }
    };

    const handleUpdateGift = async (giftId, data) => {
        try {
            await api.put(`/content/gifts/${giftId}`, data, { fallback: '礼物更新失败' });
            // The revision is global: other gift changes may lie between ours and the last poll, so reload.
            void fetchSharedContent();
            setGifts(current => current.map(g => g.id === giftId ? { ...g, ...data } : g)); setIsEditGiftModalOpen(false);
        } catch (e) { notify(e.message, 'error'); }
    };
    const handleDeleteGift = async (giftId) => {
        if (!await confirmAction({
            title: '撤回礼物',
            message: '确定撤回这份礼物吗？',
            confirmText: '撤回'
        })) return;
        try {
            await api.delete(`/content/gifts/${giftId}`, { fallback: '礼物撤回失败' });
            setGifts(current => current.filter(g => g.id !== giftId));
            // The revision is global: other gift changes may lie between ours and the last poll, so reload.
            void fetchSharedContent();
        } catch (e) { notify(e.message, 'error'); }
    };
    const markGiftAsRead = async (giftId) => {
        if (localStorage.getItem('authToken') !== token) return;
        try {
            await api.patch(`/content/gifts/${giftId}/read`, {}, { fallback: '状态更新失败' });
            // Apply after any in-flight snapshot and let the next poll reconcile the full revision.
            await contentRequestRef.current;
            if (localStorage.getItem('authToken') === token) {
                setGifts(previous => previous.map(gift => gift.id === giftId ? { ...gift, read: true } : gift));
            }
        } catch (e) {
            if (localStorage.getItem('authToken') === token) notify(e.message, 'error');
        }
    };

    const dashboardAlignClass = {
        left: 'text-left items-start',
        center: 'text-center items-center',
        right: 'text-right items-end'
    }[siteConfig.dashboardTextAlign || 'left'];
    const hasImmersiveWallpaper = Object.hasOwn(IMMERSIVE_WALLPAPERS, activeImmersive);

    const getFooterSizeClass = () => ({
        small: 'text-[10px] md:text-xs',
        medium: 'text-xs md:text-sm',
        large: 'text-sm md:text-base'
    }[siteConfig.footerSize || 'small']);

    const shouldShowFooter = (page) => {
        const visibility = siteConfig.footerVisibility || 'all';
        if (visibility === 'none') return false;
        if (visibility === 'all') return true;
        if (visibility === 'login_only' && page === 'login') return true;
        if (visibility === 'dashboard_only' && page === 'dashboard') return true;
        return false;
    };


    return (
        <div data-appearance-preview={previewView} className={`${isDarkMode ? 'dark' : ''} min-h-dvh w-full relative ${
            systemEffects.dashboardCardReveal === false ? 'system-effects-no-card-reveal' : ''
        } ${uiThemeSettings.effectMode === 'default' ? 'system-background-default' : ''}`} style={accentStyle}>

            <FeedbackCenter />
            <div className="fixed left-1/2 top-4 z-[200] w-[min(92vw,560px)] -translate-x-1/2">
                <LoadErrorNotice message={siteConfigLoadError} onRetry={fetchSiteConfig} />
            </div>
            {renderBackground(settingsActive && !previewView)}

            {previewView === 'login' && (
                <div inert aria-hidden="true" className={`relative z-10 ${systemEffects.loginEntrance === false ? 'system-effects-no-login-entrance' : ''}`}>
                    <LoginPage preview siteConfig={siteConfig} isDarkMode={isDarkMode} activeThemeColor={activeThemeColor}
                        immersiveMode={activeImmersive} wallpaperActive={hasWallpaper} systemEffects={systemEffects} />
                </div>
            )}

            <div inert={Boolean(previewView)} className="dashboard-pages relative z-10 min-h-dvh flex flex-col">
                <Navbar
                    isAdmin={isAdmin} canManageUsers={canManageUsers} user={currentUser} onLogout={handleLogout}
                    onOpenProfile={() => setIsProfileModalOpen(true)}
                    activePage={previewView === 'dashboard' ? 'dashboard' : activePage} setActivePage={navigatePage}
                    siteConfig={siteConfig} searchTerm={searchTerm} setSearchTerm={setSearchTerm}
                    onAdd={() => { setEditingLink(null); setIsModalOpen(true); }}
                    onAddTaskApp={!isAdmin ? undefined : () => { setEditingLink(null); setTaskAppSoftwareUnique(''); setPlatformToEdit(''); setTaskAppBoxAction(''); setIsTaskAppModalOpen(true); }}
                    immersiveMode={activeImmersive}
                    isCardEditMode={isCardEditMode}
                    setIsCardEditMode={setIsCardEditMode}
                    hasActiveAnnouncement={!!activeAnnouncement}
                    isAnnouncementVisible={isAnnouncementVisible}
                    onToggleAnnouncement={() => setIsAnnouncementVisible(!isAnnouncementVisible)}
                    showCategoryArrange={showCategoryArrange}
                    categoryArrangeReady={Boolean(linksLoadedForSession)}
                    categoryArrangeEnabled={categoryArrangeEnabled}
                    onToggleCategoryArrange={toggleCategoryArrange}
                    enteringFromLogin={isNavbarTransitioning}
                    onEntryTransitionEnd={completeNavbarTransition}
                    activeThemeColor={activeThemeColor}
                    ticketUnread={ticketUnread}
                    onOpenTickets={() => setIsTicketCenterOpen(true)}
                    onSimulation={currentUserRole === 'super_admin' ? () => setSimulationManager(currentUserId) : undefined}
                    onStartCompetition={canManageCompetitionEvents ? () => setIsCompetitionEventsOpen(true) : undefined}
                    onOpenUsers={() => { setSettingsTab('users'); navigatePage('settings'); }}
                    onImpersonate={isAdmin && !isImpersonating ? () => setIsImpersonateOpen(true) : undefined}
                />

                <div ref={pageStage} className="dashboard-view-stage flex-grow">
                    <div className="dashboard-view dashboard-view--settings" data-active={settingsActive}
                        aria-hidden={settingsActive ? undefined : true} inert={!settingsActive}
                        onTransitionEnd={event => {
                            if (!settingsActive && event.target === event.currentTarget && event.propertyName === 'transform') finishSettingsExit();
                        }}>{settingsMounted && (
                        <div className="settings-shell min-w-0 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-24 sm:py-28 w-full flex flex-col md:flex-row gap-4 md:gap-6 relative z-10">
                            <aside className="settings-surface w-full md:w-56 rounded-3xl p-3 md:p-4 flex-shrink-0 h-fit overflow-hidden">
                                <div className="settings-rail-heading">
                                    <span className="settings-rail-icon" aria-hidden="true"><Settings className="h-[17px] w-[17px]" /></span>
                                    <h2 className="text-sm font-black text-slate-800 dark:text-slate-100">系统管理</h2>
                                </div>
                                <nav ref={settingsNavRef} className="relative flex flex-row overflow-x-auto pb-1 md:pb-0 md:overflow-visible md:flex-col gap-1 text-sm">
                                    <div
                                        className={`hidden md:block absolute left-0 rounded-xl transition-all duration-500 ease-[cubic-bezier(0.34,1.56,0.64,1)] shadow-lg ${
                                            THEMES[activeThemeColor]?.shadow || 'shadow-slate-900/20'
                                        } bg-gradient-to-r ${
                                            THEMES[activeThemeColor]?.gradient || 'from-slate-800 to-slate-900'
                                        }`}
                                        style={{
                                            height: '44px',
                                            width: '100%',
                                            top: `${ADMIN_TABS.findIndex(t => t.id === settingsTab) * 48}px`,
                                            opacity: 1,
                                            zIndex: 0
                                        }}
                                    />
                                    {ADMIN_TABS.map(tab => {
                                        const isActive = settingsTab === tab.id;
                                        return (
                                            <button key={tab.id} onClick={() => setSettingsTab(tab.id)} aria-current={isActive ? 'page' : undefined}
                                                className={`relative z-10 min-w-max md:min-w-0 px-4 py-3 rounded-xl font-bold flex items-center gap-3 md:justify-between transition-colors duration-300 ${isActive ? `settings-nav-active bg-gradient-to-r ${THEMES[activeThemeColor]?.gradient || 'from-slate-800 to-slate-900'} text-white md:bg-none` : 'text-slate-600 hover:bg-slate-50/50'}`}>
                                                <span>{tab.label}</span><tab.icon className="w-4 h-4" />
                                            </button>
                                        );
                                    })}
                                </nav>
                            </aside>

                            <section ref={settingsSectionRef} className="settings-surface min-w-0 flex-1 overflow-hidden rounded-3xl p-4 sm:p-8 min-h-[600px]">
                                <div ref={settingsContentRef} className="settings-panels">
                                {settingsPanel('api', <ApiEngine aiConfig={aiConfig} setAiConfig={setAiConfig} onSave={saveAiConfig} onTest={testAiConfig} onDiscoverModels={discoverAiModels} />)}
                                {settingsPanel('sso', <SsoManager configs={ssoConfigs} token={token} fetchConfigs={fetchSsoConfigs} onBindingsChange={refreshCompetitionBindings} loadError={ssoConfigsLoadError} onRetry={fetchSsoConfigs} />)}
                                {settingsPanel('email', <EmailServiceManager />)}
                                {canManageSupport && settingsPanel('support', <SupportChatManager active={settingsActive && settingsTab === 'support'} canConfigure={isAdmin} onOpenAiSettings={() => setSettingsTab('api')} />)}
                                {isAdmin && settingsPanel('logs', <SystemLogManager active={settingsActive && settingsTab === 'logs'} />)}
                                {settingsPanel('users', (
                                    <UserManager
                                        key={`${currentUserId}-${currentUserRole}`}
                                        isDarkMode={isDarkMode}
                                        allLinks={links}
                                        agentPlatforms={agentPlatforms}
                                        users={users}
                                        currentUser={currentUser}
                                        classes={availableClasses}
                                        page={usersPage}
                                        total={usersTotal}
                                        selectableTotal={usersSelectableTotal}
                                        filters={usersFilters}
                                        onFiltersChange={filters => {
                                            setUsersFilters(filters);
                                            setUsersPage(1);
                                        }}
                                        totalPages={usersTotalPages}
                                        appliedSearch={usersAppliedSearch}
                                        listRevision={usersListRevision}
                                        searchTerm={usersSearch}
                                        onSearchChange={(value) => {
                                            setUsersSearch(value);
                                            setUsersPage(1);
                                        }}
                                        onPageChange={(nextPage) => setUsersPage(Math.max(1, nextPage))}
                                        group={usersGroup}
                                        onGroupChange={(nextGroup) => {
                                            setUsersGroup(String(nextGroup));
                                            setUsersFilters(previous => previous.teacherId ? { ...previous, teacherId: '' } : previous);
                                            setUsersPage(1);
                                        }}
                                        onRoleSwitched={() => Promise.all([fetchUsers(), fetchClasses()])}
                                        onAdd={() => setIsAddUserModalOpen(true)}
                                        onBatchDelete={handleAdminDeleteUser}
                                        onDeleteAccount={handleDeleteAccount}
                                        deletingAccountId={deletingAccountId}
                                        deletedAccountIds={deletedAccountIds}
                                        onRefresh={() => {
                                            fetchUsers();
                                            fetchLinks();
                                            fetchStudentAccounts();
                                        }}
                                        onToggleStatus={toggleUserStatus}
                                        onClassChange={handleChangeUserClass}
                                        onPermission={(u) => { setTargetUserForPermission(u); setIsPermissionModalOpen(true); }}
                                        loading={usersLoading}
                                        loadError={usersLoadError}
                                        onRetry={fetchUsers}
                                    />
                                ))}
                                {settingsPanel('announcements', (
                                    <AnnouncementManager
                                        announcements={announcements}
                                        onUpdate={handleUpdateAnnouncements}
                                        loadError={contentLoadError}
                                        onRetry={fetchSharedContent}
                                    />
                                ))}
                                {settingsPanel('gifts', <GiftManager giftForm={giftForm} setGiftForm={setGiftForm} onSend={handleSendGift} sentGifts={sentGiftsWithUser} onEdit={(g) => { setEditingGift(g); setIsEditGiftModalOpen(true); }} onDelete={handleDeleteGift} users={giftUsers} onSearchUsers={searchUsersForGift} loadError={contentLoadError} onRetry={fetchSharedContent} />)}
                                {settingsPanel('site', (
                                    <SiteSettings
                                        config={siteConfig}
                                        onSaveContent={persistSiteConfig}
                                        settings={savedSettings}
                                        onPreview={showPreview}
                                        effectiveLightDark={effectiveLightDark}
                                        onSaveAppearance={saveUiThemeSettings}
                                        token={token}
                                    />
                                ))}
                                {settingsPanel('database', <DatabaseManager token={token} />)}
                                {settingsPanel('account-api', <AccountManagementApiManager token={token} onBindingsChange={refreshCompetitionBindings} />)}
                                </div>
                            </section>
                        </div>
                    )}</div>
                    <div className="dashboard-view dashboard-view--workbench" data-active={!settingsActive || previewView === 'dashboard'}
                        aria-hidden={settingsActive ? true : undefined} inert={settingsActive}>
                        <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-40 pb-28 md:py-28 w-full relative z-10">

                            <AnnouncementBanner
                                announcement={activeAnnouncement}
                                isVisible={isAnnouncementVisible}
                                isClosing={isAnnouncementClosing}
                                onClose={triggerCloseAnnouncement}
                                themeSettings={uiThemeSettings}
                            />

                            <header className={`mb-8 relative flex flex-col ${dashboardAlignClass} ${isNavbarTransitioning ? 'dashboard-hero-entering' : ''}`}>
                                <LoadErrorNotice message={contentLoadError || studentAccountsLoadError} onRetry={() => { fetchSharedContent(); fetchStudentAccounts(); }} compact />
                                {siteConfig.dailyQuote && (
                                    <div className="inline-flex items-center gap-2 px-3 py-1 mb-3 rounded-full bg-indigo-50/50 border border-indigo-100/50 backdrop-blur-sm w-fit animate-in fade-in slide-in-from-top-2">
                                        <Quote className="w-3 h-3 text-indigo-500 fill-indigo-500" />
                                        <span className="text-xs font-bold text-indigo-600/90">{siteConfig.dailyQuote}</span>
                                    </div>
                                )}
                                <h1 className={`font-black text-3xl sm:text-4xl ${hasImmersiveWallpaper ? 'text-white' : 'text-slate-900 dark:text-white'} ${INK_TEXT_SHADOW}`}>
                                    {(siteConfig.welcomeTitle || "Hello, {username} 👋").replace('{username}', currentUser?.username || 'User').replace(/\s+(\p{Extended_Pictographic})/gu, '\u00a0$1')}
                                </h1>
                                {siteConfig.welcomeSubtitle && (
                                    <p className={`mt-2 font-medium ${hasImmersiveWallpaper ? 'text-slate-100' : 'text-slate-500 dark:text-slate-400'}`}>
                                        {siteConfig.welcomeSubtitle}
                                    </p>
                                )}
                            </header>
                            {authStatus === 'authenticated' && token && <Suspense fallback={null}>
                                <SimulationRaces key={currentUserId} userId={currentUserId}
                                    token={token} dashboardNow={dashboardNow}
                                    manage={currentUserRole === 'super_admin' && simulationManager === currentUserId}
                                    onClose={() => setSimulationManager(null)} />
                            </Suspense>}
                            <div className="relative grid min-h-[360px] pb-20">
                                {(linksPhase === 'loading' || linksPhase === 'revealing') && (
                                    <div className={`competition-loader-layer col-start-1 row-start-1 flex min-h-[360px] flex-col items-center justify-center px-6 text-center ${linksPhase === 'revealing' ? 'competition-loader-layer-exit' : ''}`}>
                                        <div className="competition-loader-orb flex h-16 w-16 items-center justify-center rounded-2xl bg-white/80 text-indigo-600 shadow-lg shadow-indigo-200/40 dark:bg-slate-800 dark:text-indigo-300">
                                            <Loader2 className="h-8 w-8 animate-spin" />
                                        </div>
                                        <h2 className="mt-5 text-lg font-black text-slate-800 dark:text-white">正在加载竞赛卡片</h2>
                                        <p className="mt-2 text-sm font-medium text-slate-500 dark:text-slate-400">正在从云端同步最新内容，请稍候…</p>
                                    </div>
                                )}
                                {linksPhase === 'error' ? (
                                    <div className="col-start-1 row-start-1 flex min-h-[320px] flex-col items-center justify-center rounded-[2rem] border border-red-100 bg-white/50 px-6 text-center shadow-sm backdrop-blur-sm dark:border-red-900/50 dark:bg-slate-900/40">
                                        <AlertTriangle className="h-9 w-9 text-red-500" />
                                        <h2 className="mt-4 text-lg font-black text-slate-800 dark:text-white">竞赛卡片加载失败</h2>
                                        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">{linksLoadError}</p>
                                        <button type="button" onClick={() => fetchLinks({ animate: true })} className="mt-5 flex h-10 items-center gap-2 rounded-xl bg-indigo-600 px-5 text-xs font-black text-white shadow-lg shadow-indigo-200/50"><RefreshCw className="h-4 w-4" />重新加载</button>
                                    </div>
                                ) : linksPhase !== 'loading' && (
                                    // Cards and agent tasks share the loader's grid cell, so they appear in
                                    // their final place while the loader fades out instead of jumping up after it.
                                    <div className="dashboard-content-layer col-start-1 row-start-1 min-w-0">
                                    <div
                                        ref={categoryGridRef}
                                        className={`competition-flow-grid ${categoryArrangeEnabled ? 'competition-flow-grid--categorized' : 'competition-flow-grid--flat'} ${linksPhase === 'revealing' ? 'competition-content-reveal' : ''}`}
                                        onAnimationEnd={(event) => {
                                            if (event.target === event.currentTarget && event.animationName === 'competition-content-reveal') completeLinksReveal();
                                        }}
                                    >
                                        {/* The container stays mounted even when empty: its reveal animation ends the loading phase. */}
                                        {orderedCompetitionCards.length === 0 ? (agentPlatformGroups.length === 0 && (
                                            <div className="flex min-h-[300px] items-center justify-center rounded-[2rem] border border-dashed border-slate-300 bg-white/30 px-6 text-center text-sm font-bold text-slate-500 dark:border-slate-700 dark:bg-slate-900/30">
                                                {searchTerm.trim() ? `没有找到与「${searchTerm.trim()}」匹配的竞赛卡片或智能体任务` : '暂无可显示的竞赛卡片或智能体任务'}
                                            </div>
                                        )) : (
                                            <div className="competition-flow-items grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                                                {orderedCompetitionCards.map(({ link, section, index, breakBefore }) => (
                                                    <React.Fragment key={link.id}>
                                                        {breakBefore && <div className="competition-category-break" aria-hidden="true" />}
                                                        <div
                                                            data-flip-id={link.id}
                                                            className={`competition-flow-card ${linksPhase === 'revealing' ? 'competition-card-reveal' : ''}`}
                                                            style={linksPhase === 'revealing'
                                                                ? { animationDelay: `${Math.min(100 + section * 90 + index * 65, 520)}ms` }
                                                                : undefined}
                                                        >
                                                            <div className="competition-card-category" title={link.category || '未分类'}>
                                                                <span>{link.category || '未分类'}</span>
                                                            </div>
                                                            <Suspense fallback={<CardLoadingNotice />}>
                                                                <ContestCard
                                                                    now={dashboardNow}
                                                                    preparationState={preparationStates[link.id] || 'idle'}
                                                                    link={link} isAdmin={isAdmin} canEdit={isAdmin || Boolean(link.ownCard)} userRole={currentUser?.role} overrideTime={link._overrideTime}
                                                                    onEdit={(l)=>{setEditingLink(l); setIsModalOpen(true);}}
                                                                    onDelete={handleDelete}
                                                                    onAiGuide={(l)=>{setCurrentAiLink(l); setIsAiModalOpen(true);}}
                                                                    onOpen={handleOpenCompetition}
                                                                    studentAccounts={studentAccountsByCard[String(link.id)] || []}
                                                                    expertTargets={studentAccountsByCard[String(link.id)] || []}
                                                                    onCreateStudent={handleCreateStudent}
                                                                    isCreatingStudent={String(creatingStudentCardId) === String(link.id)}
                                                                    onDeleteStudent={handleDeleteStudent}
                                                                    deletingStudentKey={deletingStudentKey}
                                                                    openingCompetitionKeys={openingCompetitionKeys}
                                                                    createPanel={createPanel} setCreatePanel={setCreatePanel}
                                                                    onRequestManualCredential={handleRequestManualCredential}
                                                                    onOpenAdminEntry={handleOpenAdminEntry}
                                                                    immersiveMode={activeImmersive}
                                                                    isCardEditMode={isCardEditMode}
                                                                    categoryArrangeEnabled={categoryArrangeEnabled}
                                                                    aiGuideAvailable={Boolean(aiConfig.hasApiKey && aiConfig.apiUrl && aiConfig.modelName)}
                                                                    onDeleteClass={handleDeleteClass}
                                                                    onInitializeClass={handleInitializeClass}
                                                                    onRepairAccountReadiness={handleRepairAccountReadiness}
                                                                    onRestoreClass={handleRestoreClass}
                                                                    classActionKey={classActionKey}
                                                                    repairFailureCount={repairFailuresByCard?.[link.id]?.length}
                                                                />
                                                            </Suspense>
                                                        </div>
                                                    </React.Fragment>
                                                ))}
                                            </div>
                                        )}
                                    </div>

                                <LoadErrorNotice message={directory.error} onRetry={() => directory.load()} compact />
                                {agentPlatformGroups.length > 0 && (
                                    <div className={`agent-task-modules space-y-6 ${orderedCompetitionCards.length ? 'mt-8' : ''} ${linksPhase === 'revealing' ? 'competition-content-reveal agent-task-modules--reveal' : ''}`}>
                                        <LoadErrorNotice message={agentPlatformsLoadError} onRetry={() => loadAgentPlatforms().catch(error => setAgentPlatformsLoadError(error.message))} compact />
                                        <div className="flex items-center justify-between">
                                            <h2 className="text-lg font-black text-slate-800 dark:text-white">智能体任务</h2>
                                            {isAdmin && <button type="button" className="mc-button mc-button--secondary mc-button--compact" onClick={() => { setEditingLink(null); setTaskAppSoftwareUnique(''); setPlatformToEdit(''); setTaskAppBoxAction('new'); setIsTaskAppModalOpen(true); }}>＋ 新建智能体框</button>}
                                            <span className="rounded-full bg-violet-100 px-3 py-1 text-[10px] font-black text-violet-700 dark:bg-violet-950/50 dark:text-violet-300">{agentLinks.length + directory.entries.length} 个任务</span>
                                        </div>
                                        {agentPlatformGroups.map(([key, group]) => (
                                            <section key={key} data-agent-group={key} style={agentPlatformThemeStyle(group.theme)} className="agent-task-module overflow-hidden rounded-[28px] border border-white/70 bg-white/55 p-4 shadow-[0_18px_50px_rgba(80,70,229,0.10)] backdrop-blur-xl sm:p-5 dark:border-violet-900/50 dark:bg-slate-900/55">
                                                {group.code && <span className="agent-task-module-code" aria-hidden="true">{group.code}</span>}
                                                <div className="mb-4 flex items-center justify-between gap-3">
                                                    <div className="flex items-center gap-2">
                                                        <span className="agent-task-module-icon grid h-9 w-9 shrink-0 place-items-center rounded-2xl text-white shadow-sm"><Sparkles className="h-4 w-4" /></span>
                                                        <div><h3 className="agent-task-module-title text-sm font-black" title={group.label}>{group.title}</h3><p className="text-[10px] font-bold text-slate-500 dark:text-slate-400">共 {group.items.length} 个任务</p></div>
                                                    </div>
                                                    {isAdmin && isCardEditMode && group.custom && group.id !== 1 && (
                                                        <div className="flex shrink-0 items-center gap-1.5">
                                                            <button type="button" onClick={() => { setEditingLink(null); setTaskAppSoftwareUnique(''); setPlatformToEdit(''); setTaskAppBoxAction('group:' + group.id); setIsTaskAppModalOpen(true); }} className="mc-button mc-button--secondary mc-button--compact !px-2.5 !text-[10px]"><Edit2 className="h-3 w-3" />编辑模块</button>
                                                            <button type="button" onClick={() => handleDeleteAgentGroup(group)} className="flex h-8 items-center gap-1 rounded-xl border border-red-200 bg-white/90 px-2.5 text-[10px] font-bold text-red-500 shadow-sm hover:bg-red-50"><Trash2 className="h-3 w-3" />删除模块</button>
                                                        </div>
                                                    )}
                                                    {isAdmin && isCardEditMode && !group.custom && (
                                                        <div className="flex shrink-0 items-center gap-1.5">
                                                            <button type="button" onClick={() => { setEditingLink(null); setTaskAppSoftwareUnique(group.key); setPlatformToEdit(group.key); setTaskAppBoxAction(''); setIsTaskAppModalOpen(true); }} className="mc-button mc-button--secondary mc-button--compact !px-2.5 !text-[10px]"><Edit2 className="h-3 w-3" />编辑模块</button>
                                                            {group.allItems.length > 0 && <button type="button" onClick={() => handleDeleteAgentPlatform(group)} className="flex h-8 items-center gap-1 rounded-xl border border-red-200 bg-white/90 px-2.5 text-[10px] font-bold text-red-500 shadow-sm hover:bg-red-50"><Trash2 className="h-3 w-3" />删除模块</button>}
                                                        </div>
                                                    )}
                                                </div>
                                                <AgentGroupBody drop={agentDrop?.group === group.key ? agentDrop : null} editing={!!dragAgent} returnedTask={returnedGroupTask} group={group} directory={directory} manage={isAdmin} refresh={refreshGroups} renderTask={link => (
                                                        <Suspense key={link.id} fallback={<CardLoadingNotice />}>
                                                            <AgentTaskCard
                                                                link={link}
                                                                onCardDrag={dragAgent ? event => dragAgent(event, link, agentPlatformGroups) : undefined}
                                                                theme={group.theme}
                                                                isAdmin={isAdmin}
                                                                onEdit={(l)=>{setEditingLink(l); setPlatformToEdit(''); setTaskAppBoxAction(''); setIsTaskAppModalOpen(true);}}
                                                                onDelete={handleDelete}
                                                                onOpen={handleOpenCompetition}
                                                                onReset={handleResetAgentTask}
                                                                scoreResult={agentScoreStates[link.id]?.result}
                                                                scoreLoading={agentScoreStates[link.id]?.loading}
                                                                scoreError={agentScoreStates[link.id]?.error}                                                                resetting={agentScoreStates[link.id]?.resetting}
                                                                onRefreshScore={refreshAgentTaskScore}
                                                                openingCompetitionKeys={openingCompetitionKeys}
                                                                isCardEditMode={isCardEditMode}
                                                                spotlight={spotlightAgentTaskId === link.id}
                                                            />
                                                        </Suspense>
                                                )} />
                                            </section>
                                        ))}
                                    </div>
                                )}
                                    </div>
                                )}
                            </div>
                        </main>
                    </div>
                </div>

                {shouldShowFooter('dashboard') && (
                    <footer className="py-8 text-center animate-in fade-in slide-in-from-bottom-4 duration-1000 shrink-0">
                        <p className={`site-footer-copy font-bold ${hasImmersiveWallpaper ? 'text-slate-100' : 'text-slate-400/80 dark:text-slate-600'} ${getFooterSizeClass()}`}>
                            {siteConfig.footerText || DEFAULT_SITE_CONFIG.footerText}
                        </p>
                    </footer>
                )}

            </div>

            {authStatus === 'authenticated' && token && (
                <SupportChatWidget key={`${currentUserId}:${currentUserRole}`} token={token} isStaff={canManageSupport} />
            )}
            {authStatus === 'authenticated' && token && currentUserRole === 'teacher' && (
                <Suspense fallback={null}>
                    <TeacherCompetitionNotice key={currentUserId} token={token} onEnter={event => handleOpenCompetition(
                        { id: event.competitionId, title: event.title }, 'student', null, { competitionEventId: event.id }
                    )} />
                </Suspense>
            )}
            {authStatus === 'authenticated' && token && !isAdmin && (
                <GiftNotice key={currentUserId} gifts={receivedGifts} onRead={markGiftAsRead} />
            )}

            <Suspense key={`windows:${currentUserId}:${currentUserRole}`} fallback={<ModalLoadingNotice />}>
                <WindowTransition>{isAdmin && isImpersonateOpen && (
                    <ImpersonateDialog onClose={() => setIsImpersonateOpen(false)} onStart={startImpersonation} />
                )}</WindowTransition>
                <WindowTransition>{canManageCompetitionEvents && isCompetitionEventsOpen && (
                    <CompetitionEventsManager key={currentUserId} onClose={() => setIsCompetitionEventsOpen(false)}
                        onEnterTeacher={event => handleOpenCompetition(
                            { id: event.competitionId, title: event.title }, 'teacher', null, { competitionEventId: event.id }
                        )} />
                )}</WindowTransition>
                <WindowTransition>{isModalOpen && currentUserRole === 'admin' && <AdminCardModal onClose={() => setIsModalOpen(false)} onSave={handleSave} card={editingLink}
                    categories={competitionFieldHistory.categories} titles={competitionFieldHistory.titles}
                    sources={links.filter(link => link.ssoMethod && link.ssoMethod !== 'paasV2' && !link.reusesLogin)} />}</WindowTransition>
                <WindowTransition>{isModalOpen && isAdmin && <EditModal isOpen onClose={() => setIsModalOpen(false)} onSave={handleSave} initialData={editingLink} existingCategories={competitionFieldHistory.categories} existingTitles={competitionFieldHistory.titles} ssoConfigs={ssoConfigs} authToken={token} />}</WindowTransition>
                <WindowTransition>{isTaskAppModalOpen && <TaskAppModal isOpen onClose={() => { setIsTaskAppModalOpen(false); setPlatformToEdit(''); setTaskAppBoxAction(''); setEditingLink(null); }} agentGroups={directory.groups} initialBoxAction={taskAppBoxAction} onGroupsChange={() => directory.load()} onSave={() => fetchLinks()} onCatalogRefreshed={fetchLinks} onPlatformsChange={async () => { const platforms = await loadAgentPlatforms(); await fetchLinks({ animate: false }); return platforms; }} platforms={agentPlatforms} initialData={editingLink} initialSoftwareUnique={taskAppSoftwareUnique} initialPlatformSoftwareUnique={platformToEdit} ssoConfigs={ssoConfigs} existingLinks={links} />}</WindowTransition>
                <WindowTransition>{isAiModalOpen && <AiGuideModal isOpen onClose={() => setIsAiModalOpen(false)} link={currentAiLink} aiConfig={aiConfig} />}</WindowTransition>
                <WindowTransition>{isPermissionModalOpen && <PermissionModal isOpen onClose={() => setIsPermissionModalOpen(false)} user={targetUserForPermission} allLinks={links} agentPlatforms={agentPlatforms} currentPermissions={targetUserForPermission?.permissions || []} currentUserTimeRules={targetUserForPermission?.timeRules || {}} onSave={handleSavePermissions} />}</WindowTransition>
                <WindowTransition>{isProfileModalOpen && <ProfileModal isOpen user={currentUser} onClose={() => setIsProfileModalOpen(false)} onSaved={handleProfileSaved} />}</WindowTransition>
                {isTicketCenterOpen && <TicketCenter isOpen isStaff={isTicketStaff} currentUserId={currentUserId} cards={links} onClose={() => { setIsTicketCenterOpen(false); refreshTicketUnread(); }} onUnreadChange={refreshTicketUnread} />}
            </Suspense>

            <Suspense key={`admin-windows:${currentUserId}:${currentUserRole}`} fallback={<ModalLoadingNotice />}>
                <WindowTransition>{isEditGiftModalOpen && <EditGiftModal isOpen onClose={() => setIsEditGiftModalOpen(false)} gift={editingGift} onSave={handleUpdateGift} />}</WindowTransition>
                <WindowTransition>{isAddUserModalOpen && (
                    <AddUserModal
                        isOpen
                        onClose={() => setIsAddUserModalOpen(false)}
                        onAdd={handleAdminAddUser}
                        currentUser={currentUser}
                        classes={availableClasses}
                        allLinks={links}
                        agentPlatforms={agentPlatforms}
                        defaultGroup={usersGroup}
                    />
                )}</WindowTransition>
            </Suspense>
        </div>
    );
}
