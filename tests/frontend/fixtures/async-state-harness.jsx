import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import Root from '../../../src/Root.jsx';
import AgentTaskCard from '../../../src/components/cards/AgentTaskCard.jsx';
import WindowTransition from '../../../src/components/feedback/WindowTransition.jsx';
import AddUserModal from '../../../src/components/modals/AddUserModal.jsx';
import EditGiftModal from '../../../src/components/modals/EditGiftModal.jsx';
import ProfileModal from '../../../src/components/modals/ProfileModal.jsx';
import ApiEngine from '../../../src/components/views/settings/ApiEngine.jsx';
import TaskAppModal from '../../../src/components/modals/TaskAppModal.jsx';
import UserManager from '../../../src/components/views/settings/UserManager.jsx';
import { useAgentTaskResults } from '../../../src/hooks/useAgentTaskResults.js';
import { useAuthSession } from '../../../src/hooks/useAuthSession.js';
import { useCompetitionActions } from '../../../src/hooks/useCompetitionActions.js';
import { useModalSizeTransition } from '../../../src/hooks/useModalSizeTransition.js';
import { getBrandImageCenterOffset } from '../../../src/utils/brandImageAlignment.js';
import { prepareLogoDataUrl } from '../../../src/utils/logoUpload.js';

const scenario = new URLSearchParams(window.location.search);
const mode = scenario.get('mode');
const incomingGifts = scenario.has('incomingGifts');
if (mode === 'logo-upload') {
    window.__prepareLogoDataUrl = prepareLogoDataUrl;
    window.__getBrandImageCenterOffset = getBrandImageCenterOffset;
}

const moduleFixtureLink = (id, title, softwareUnique, agentModule, agentResult) => ({
    id, title, ssoMethod: 'paasV2', paasV2SoftwareUnique: softwareUnique,
    agentModule, agentResult
});
const marketModule = { id: '1', title: '市场分析', order: 1 };
const supplyModule = { id: '2', title: '供应链数据分析', order: 2 };
const moduleFixtureLinks = [
    moduleFixtureLink(43, '仓储任务', 'sjfxah', { ...supplyModule, taskOrder: 1 }),
    moduleFixtureLink(42, '甲类指标解读', 'sjfxah', { ...marketModule, taskOrder: 2 }),
    moduleFixtureLink(45, '补充练习', 'sjfxah'),
    moduleFixtureLink(41, '乙类指标解读', 'sjfxah', { ...marketModule, taskOrder: 1 }, { status: 'completed', score: 0 }),
    moduleFixtureLink(51, '独立平台案例', 'another-platform', marketModule),
    moduleFixtureLink(52, '独立平台练习', 'another-platform', supplyModule),
    moduleFixtureLink(61, '历史任务', 'legacy-platform')
];
const moduleFixturePlatforms = [
    { softwareUnique: 'sjfxah', code: 'SJFX', name: '数据分析方法与工具应用' },
    { softwareUnique: 'another-platform', code: 'OTHER', name: '独立平台' },
    { softwareUnique: 'legacy-platform', code: 'LEGACY', name: '历史平台' }
];
const missingDeleteBinding = '班级删除映射未配置';
const unconfiguredMaintenance = {
    delete: missingDeleteBinding,
    repair: '登录修复未绑定平台实例',
    initialize: '系统初始化未绑定平台实例'
};
let configuredJavaCard = {
    id: 73, title: '已绑定实训', url: 'https://fixture.example/bound', ssoMethod: 'java', teacherReady: 1,
    classDeleteMapping: {
        enabled: true, apiId: 'fixture-account-service', databaseName: 'training', classTable: 'classes',
        classNameColumn: 'class_name', classIdColumn: 'id', userTable: 'accounts', userClassColumn: 'class_id'
    }
};

const avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
window.__calls = [];
window.__notifications = [];
window.__activeCoverRequests = 0;
window.__maxCoverRequests = 0;
window.__agentResult = mode === 'agent-modules' ? { status: 'completed', score: 86.5 } : null;
window.__failRefresh = scenario.get('rejectRefresh') === '1';
window.__profileUser = {
    id: 7, username: 'fixture-user', role: scenario.get('role') || (mode === 'maintenance' || scenario.has('directory') ? 'super_admin' : incomingGifts ? 'teacher' : 'student'),
    avatarDataUrl: avatar,
    // remind=1: an administrator-created account inside its 7-day reminder
    // period, without an email. mustChange=1: the period has already ended.
    email: scenario.get('remind') === '1' ? null : 'fixture-user@example.invalid',
    passwordChangeRecommended: scenario.get('mustChange') === '1' || scenario.get('remind') === '1',
    passwordChangeDeadline: scenario.get('remind') === '1'
        ? new Date(Date.now() + 3 * 24 * 60 * 60 * 1000 - 60_000).toISOString() : null,
    // These scenarios model the super administrator's lock switch turned on.
    passwordChangeLockEnabled: scenario.get('mustChange') === '1' || scenario.get('remind') === '1'
};
window.__testApi = async (method, url, body, requestToken) => {
    window.__calls.push({ method, url, body });
    if (url.startsWith('/competition-events/simulations') || (scenario.has('simulationTest') && url.startsWith('/competition-events/cards'))) {
        return window.__simulationApi?.(method, url, body) ?? { races: [], serverNow: Date.now() };
    }
    if (method === 'POST' && url === '/sso/class/remove') return { deleted: true, className: '演示班' };
    if (mode === 'add-user' && method === 'GET' && url === '/users/groups') {
        if (window.__failGroups) throw new Error('网络连接中断');
        return { groups: [{ id: 41, username: 'group-admin', kind: 'admin' }] };
    }
    if (method === 'POST' && url === '/sso/account-readiness/73/repair') {
        const student = { loginRole: 'student', studentIndex: 1 };
        return body.targets ? { repaired: [student], failed: [] }
            : { repaired: [{ loginRole: 'teacher', studentIndex: 1 }], failed: [student] };
    }
    if (method === 'DELETE') return new Promise(resolve => { window.__releaseDelete = resolve; });
    if (method === 'PATCH' && url === '/users/me/profile') {
        window.__profileUser = { ...window.__profileUser, ...body };
        return { success: true, user: window.__profileUser };
    }
    if (method === 'POST' && url === '/users/me/email/code') {
        window.__emailCodeSentTo = body.email;
        return { success: true, retryAfter: 60 };
    }
    if (method === 'PATCH' && url === '/users/me/email') {
        if (body.email !== window.__emailCodeSentTo || body.code !== '246810') {
            const error = new Error('邮箱验证码无效或已过期');
            error.status = 400;
            throw error;
        }
        window.__profileUser = { ...window.__profileUser, email: body.email.toLowerCase() };
        return { user: window.__profileUser };
    }
    if (method === 'POST' && url === '/auth/change-password') {
        if (scenario.get('mustChange') !== '1' && scenario.get('remind') !== '1') return { success: true };
        window.__profileUser = { ...window.__profileUser, passwordChangeRecommended: false };
        return { success: true, token: 'rotated-token' };
    }
    if (method === 'POST' && url === '/auth/login') return { user: window.__profileUser, token: 'fixture-token' };
    if (method === 'POST' && url === '/paas-v2/result') return window.__agentResult;
    if (method === 'POST' && url === '/paas-v2/reset') {
        if (window.__failAgentReset) throw new Error('Fixture reset failed');
        return { success: true };
    }
    if ((scenario.has('official') || scenario.has('firstEntry')) && url === '/sso/execute/stream') return new Promise((resolve, reject) => {
        window.__finishOfficial = failed => failed ? reject(new Error('平台连接失败'))
            : resolve({ success: true, redirectUrl: location.origin + '/provider' });
    });
    if (method === 'POST' && url === '/sso/execute/stream') {
        if (window.__failAgentLaunch) throw new Error('Fixture launch failed');
        return { success: true, redirectUrl: `${location.origin}/provider` };
    }
    if (method === 'POST' && url === '/paas-v2/covers/cache') {
        window.__activeCoverRequests += 1;
        window.__maxCoverRequests = Math.max(window.__maxCoverRequests, window.__activeCoverRequests);
        await new Promise(resolve => setTimeout(resolve, 10));
        window.__activeCoverRequests -= 1;
        if (body.urls[0]?.endsWith('/100.png')) throw Object.assign(new Error('Fixture blocked cover'), { code: 'cover_url_not_allowed' });
        return { covers: Object.fromEntries(body.urls.map(url => [url, `/cached/${url.split('/').at(-1)}`])) };
    }
    if (method === 'POST' && url === '/competitions/batch-paas-v2') return { created: body.tasks.length };
    if (url === '/auth/me' && scenario.has('authOffline')) throw new Error('Fixture offline');
    if (url === '/auth/me' && scenario.get('deferAuth') === '1') return new Promise((resolve, reject) => {
        window.__releaseAuth = () => {
            window.dispatchEvent(new CustomEvent('fixture-unauthorized', { detail: { token: requestToken } }));
            reject(Object.assign(new Error('Fixture old token expired'), { status: 401 }));
            window.__oldAuthRejected = true;
        };
    });
    if (url === '/auth/me' && scenario.get('deferAuth') === 'success') {
        await new Promise(resolve => { window.__releaseAuth = resolve; });
    }
    if (url === '/auth/me') return { user: requestToken === 'replacement-token'
        ? { id: 8, username: 'replacement-user', role: 'student' } : window.__profileUser };
    if (mode === 'maintenance' && method === 'GET' && url === '/sso-config') {
        return [{ id: 'fixture-java', configData: { method: 'java' } }];
    }
    if (mode === 'maintenance' && method === 'PUT' && url === '/competitions/73') {
        configuredJavaCard = { ...configuredJavaCard, ...body };
        return { success: true };
    }
    if (scenario.has('official') && url === '/competitions') return [
        { id: 42, title: '校内实训', category: 'ITMC校赛', ssoMethod: 'net', has_executed: 1 },
        { id: 41, title: '官方实训', category: 'ITMC官方', ssoMethod: 'net', has_executed: 1, studentReady: 1 }
    ];
    if (scenario.has('queue') && url === '/competitions') {
        return Array.from({ length: 16 }, (_, i) => ({
            id: i + 1, title: 'Queue ' + (i + 1), ssoMethod: 'net', has_executed: 1,
            url: 'https://server' + (i < 6 ? 0 : i) + '.example:' + (9000 + i) + '/platform'
        }));
    }
    if (scenario.has('queue') && url === '/sso/student-accounts') return [{ competitionId: 5, studentIndex: 2 }];
    if (scenario.has('queue') && url === '/sso/prepare') return new Promise(resolve => {
        window.__checks ||= {};
        window.__checks[body.competitionId] = () => resolve({ success: true, studentIndexes: [1, 2] });
    });
    if (scenario.has('preparation') && url === '/competitions') return [
        { id: 31, title: '常用平台', ssoMethod: 'java', has_executed: 1 },
        { id: 32, title: '新平台', ssoMethod: 'net', has_executed: 0, studentReady: 1 },
        { id: 33, title: '已移除平台', ssoMethod: 'net', has_executed: 1, classRemoved: 1 },
        { id: 34, title: '未开放平台', ssoMethod: 'net', has_executed: 1, unlockTime: '2099-01-01' }
    ];
    if (url === '/sso/prepare' && scenario.has('failPreparation')) throw new Error('offline');
    if (url === '/sso/prepare') return new Promise(resolve => {
        window.__finishPreparation = () => resolve({ success: true });
    });
    if (url === '/competitions/32/complete') return { success: true };
    if (url === '/competitions' && scenario.has('timedCards')) {
        const opensAt = new Date(Date.now() + 20_000).toISOString();
        return Array.from({ length: 80 }, (_, index) => ({
            id: index + 1, title: `Fixture card ${index + 1}`, unlockTime: index === 0 ? opensAt : null
        }));
    }
    if (url === '/competitions' && mode === 'maintenance') return [
        { id: 71, title: 'Java 实训', url: 'https://fixture.example/java', ssoMethod: 'java', maintenance: unconfiguredMaintenance },
        { id: 72, title: '直达实训', url: 'https://fixture.example/direct', ssoMethod: 'direct' },
        {
            ...configuredJavaCard,
            maintenance: {
                delete: configuredJavaCard.classDeleteMapping?.enabled ? null : missingDeleteBinding,
                repair: null,
                initialize: null
            }
        }
    ];
    if (url === '/competitions' && mode === 'agent-modules') {
        if (scenario.has('dragCards')) {
            return Array.from({ length: 25 }, (_, index) => ({
                agentSortOrder: window.__agentOrder?.indexOf(700 + index) ?? null,
                id: 700 + index, ssoMethod: 'paasV2', title: (index < 2 ? '安徽赛题' : '其他') + index,
                paasV2PlugFlag: String(index), agentGroupId: window.__placements?.[700 + index] || 1,
                agentGroupTitle: window.__placements?.[700 + index] === 2 ? '安徽分组' : 'Other智能体'
            }));
        }
        const links = [...(window.__officialCards || []), ...moduleFixtureLinks, { id: 90, title: '普通竞赛', ssoMethod: 'java' }];
        if (scenario.get('deferCatalog') === '1') {
            await new Promise(resolve => { window.__releaseCatalog = resolve; });
        }
        return links;
    }
    if (url === '/competitions') return [];
    if (url === '/sso/student-accounts') return [];
    if (url === '/paas-v2/dayu-account') {
        if (method === 'PUT') {
            if (body.password === 'wrong') throw new Error('大渔平台登录失败：用户名或密码错误');
            window.__dayuAccount = body.username;
        }
        return { username: window.__dayuAccount || '' };
    }
    if (scenario.has('directory') && url.startsWith('/paas-v2/groups')) {
        if (scenario.has('dragCards')) {
            if (method === 'GET') return { groups: [{ id: 1, title: 'Other智能体' }, { id: 2, title: '安徽分组' }], entries: [] };
            if (url.endsWith('/order')) {
                if (window.__failSort) throw new Error('保存失败');
                window.__agentOrder = body.cards;
                return { sorted: body.cards.length };
            }
            if (url.endsWith('/move')) {
                if (window.__deferAgentMove) {
                    await new Promise((resolve, reject) => {
                        window.__completeAgentMove = ok => ok ? resolve() : reject(new Error('分组保存失败'));
                    });
                }
                window.__placements ||= {};
                for (const id of body.cards) window.__placements[id] = body.groupId;
                return { moved: body.cards.length };
            }
        }
        const data = window.__directory ||= {
            groups: [{ id: 1, title: 'Other智能体' }],
            entries: Array.from({ length: 25 }, (_, i) => ({ groupId: 1, title: '广场任务' + i, flag: 'flag-' + i }))
        };
        if (method === 'GET') return structuredClone(data);
        if (url.endsWith('/refresh')) {
            if (window.__officialError) throw Object.assign(new Error(window.__officialError), { code: 'dayu_account' });
            const fresh = window.__official || [];
            if (body.apply) {
                // The server turns them into cards, which only /competitions returns.
                window.__officialCards = fresh.map((title, i) => ({ id: 900 + i, title, ssoMethod: 'paasV2',
                    paasV2PlugFlag: 'new-' + i, agentGroupId: 1, agentGroupTitle: 'Other智能体' }));
                window.__official = [];
            }
            return { total: 25 + fresh.length, fresh: fresh.length, titles: fresh.slice(0, 5), listed: 0, missing: 1, added: body.apply ? fresh.length : 0 };
        }
        if (url.endsWith('/move')) {
            for (const row of data.entries) if (body.flags.includes(row.flag)) row.groupId = body.groupId;
            return { moved: body.flags.length };
        }
        const group = { id: body.id || 2, title: body.title };
        data.groups = data.groups.filter(g => g.id !== group.id).concat(group);
        return group;
    }
    if (url === '/paas-v2/groups') return { groups: [], entries: [] };
    if (url === '/paas-v2/platforms') return mode === 'agent-modules' ? moduleFixturePlatforms : [];
    if (url.startsWith('/paas-v2/catalog')) return { tasks: scenario.get('largeCatalog') === '1'
        ? Array.from({ length: 500 }, (_, index) => ({ title: `Fixture task ${index}`, plugFlag: `task-${index}`, answerType: '1', cover: `https://covers.example/${index}.png` }))
        : [{ title: 'Fixture task', plugFlag: 'task-1', answerType: '1' }] };
    if (incomingGifts && method === 'PATCH' && url.startsWith('/content/gifts/')) return { revision: '2' };
    if (url.startsWith('/content/updates')) return {
        announcements: { changed: false, revision: '1' },
        gifts: incomingGifts ? { changed: true, revision: '1', items: [
            { id: 'note', title: '学习笔记', content: '这是礼物正文。', type: 'text', targetUserId: 7 },
            { id: 'link', title: '练习链接', content: 'https://gifts.example/lesson', type: 'link', targetUserId: 7 },
            { id: 'unrelated', title: '其他人的礼物', content: '不应显示', type: 'text', targetUserId: 99 }
        ] } : { changed: false, revision: '1' },
        serverTime: new Date().toISOString()
    };
    return {};
};

function ProfileFixture() {
    const [user, setUser] = useState(window.__profileUser);
    const [open, setOpen] = useState(true);
    return open ? <ProfileModal isOpen user={user} onClose={() => setOpen(false)} onSaved={async savedUser => {
        if (window.__failRefresh) throw new Error('Fixture refresh offline');
        setUser(savedUser || window.__profileUser);
    }} /> : <p>PROFILE CLOSED</p>;
}

function PlatformFixture() {
    const [open, setOpen] = useState(true);
    const [platforms, setPlatforms] = useState([{ code: 'FIXTURE', name: 'Fixture platform', softwareUnique: 'scyxcjrh', theme: 'violet' }]);
    const [ssoConfigs, setSsoConfigs] = useState([]);
    window.__setSsoConfigs = setSsoConfigs;
    window.__renderedSsoConfigCount = ssoConfigs.length;
    return open ? <TaskAppModal isOpen platforms={platforms} ssoConfigs={scenario.get('lateSso') === '1' ? ssoConfigs : undefined} onClose={() => setOpen(false)} onPlatformsChange={async () => { setPlatforms([]); return []; }} /> : <p>TASK CLOSED</p>;
}

function AuthFixture() {
    window.__session = useAuthSession();
    return <p data-testid="session-user">{window.__session.currentUser?.username || 'anonymous'}</p>;
}

window.__agentPopups = [];
if (scenario.get('mode') === 'agent-score' || scenario.has('preparation') || scenario.has('official')) {
    window.open = () => {
        const popup = {
            document: document.implementation.createHTMLDocument('Fixture popup'),
            closed: false,
            close() { this.closed = true; },
            location: { replace(url) { popup.url = url; } }
        };
        window.__agentPopups.push(popup);
        return popup;
    };
}

function AgentScoreFixture() {
    const [links, setLinks] = useState([{
        id: 42, title: 'Fixture agent task', ssoMethod: 'paasV2',
        agentResult: scenario.get('legacyProgress') === '1' ? { status: 'in_progress', score: null } : null
    }]);
    const { agentScoreStates, refreshAgentTaskScore, handleResetAgentTask, trackAgentTaskReturn } = useAgentTaskResults({
        token: 'fixture-token', userId: window.__profileUser.id, links, setLinks, fetchLinks: async () => {}
    });
    const { handleOpenCompetition, openingCompetitionKeys } = useCompetitionActions({
        token: 'fixture-token', currentUser: window.__profileUser, setLinks, refreshAgentTaskScore, trackAgentTaskReturn
    });
    const link = links[0];
    const scoreState = agentScoreStates[link.id];
    const openTask = (card, role, target, options) => {
        window.__calls.push({ action: 'open-agent', cardId: card.id, role, target, options });
        return handleOpenCompetition(card, role, target, options);
    };
    return <AgentTaskCard link={link} scoreResult={scoreState?.result} scoreLoading={scoreState?.loading}
        scoreError={scoreState?.error} resetting={scoreState?.resetting} onRefreshScore={refreshAgentTaskScore}
        onOpen={openTask} onReset={handleResetAgentTask}
        openingCompetitionKeys={openingCompetitionKeys} />;
}

if (['app', 'auth', 'agent-score', 'agent-modules', 'maintenance'].includes(mode) && scenario.get('signedOut') !== '1') {
    localStorage.setItem('authToken', 'fixture-token');
    localStorage.setItem('authUser', JSON.stringify(window.__profileUser));
}
function UserDirectoryFixture() {
    const [revision, setRevision] = useState(0);
    const teacher = { id: 700, role: 'teacher', username: 'Teacher', studentCount: 52 };
    return <UserManager users={[teacher]} currentUser={{ id: 800, role: 'admin' }} total={53}
        listRevision={revision} onToggleStatus={() => setRevision(value => value + 1)} />;
}
function PaneHeightFixture() {
    const [tall, setTall] = useState(true);
    const dialog = useRef(null);
    const content = useRef(null);
    useModalSizeTransition(dialog, content);
    return <div role="dialog" ref={dialog} style={{ width: 300, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
        <button type="button" onClick={() => setTall(value => !value)}>切换</button>
        <div style={{ flex: '1 1 auto', minHeight: 0, overflow: 'hidden' }}><div ref={content} style={{ height: tall ? 400 : 100 }} /></div>
        <footer>底部</footer>
    </div>;
}
function WindowMotionFixture() {
    const [open, setOpen] = useState(false);
    return (
        <>
            <button type="button" onClick={() => setOpen(true)}>打开窗口</button>
            <WindowTransition>{open && <EditGiftModal isOpen gift={{ id: 1, title: '练习链接', content: 'https://gifts.example', type: 'link' }}
                onClose={() => setOpen(false)} onSave={() => setOpen(false)} />}</WindowTransition>
        </>
    );
}
function GiftEditorFixture() {
    const [open, setOpen] = useState(true);
    return open ? <EditGiftModal isOpen gift={{ id: 1, title: '练习链接', content: 'https://gifts.example', type: 'link' }}
        onClose={() => setOpen(false)} onSave={() => setOpen(false)} /> : <p>EDITOR CLOSED</p>;
}
function AddUserFixture() {
    const [open, setOpen] = useState(true);
    if (scenario.get('failGroups') === '1') window.__failGroups = true;
    return open ? <AddUserModal isOpen currentUser={{ id: 1, role: 'super_admin' }} onAdd={async () => {}}
        onClose={() => setOpen(false)} /> : <p>EDITOR CLOSED</p>;
}
function AiSettingsFixture() {
    const [aiConfig, setAiConfig] = useState(() => ({
        apiKey: '', modelName: 'model', maxTokens: 2000, apiUrl: scenario.get('apiUrl') || '',
        ...(scenario.get('provider') ? { provider: scenario.get('provider') } : {})
    }));
    window.__aiConfig = aiConfig;
    return <ApiEngine aiConfig={aiConfig} setAiConfig={setAiConfig} onSave={async () => {}} onTest={async () => {}} onDiscoverModels={async () => ({ models: [] })} />;
}
const fixtures = {
    profile: ProfileFixture, platform: PlatformFixture, auth: AuthFixture,
    'agent-score': AgentScoreFixture, 'user-directory': UserDirectoryFixture,
    'window-motion': WindowMotionFixture, 'pane-height': PaneHeightFixture, 'gift-editor': GiftEditorFixture,
    'add-user': AddUserFixture, 'ai-settings': AiSettingsFixture
};
// Root, like main.jsx: the workbench, or the race arena page at /race/<id>.
const Fixture = fixtures[mode] || Root;
// Tests that must control the very first requests (e.g. background
// prefetches) install their transport before the page renders.
if (window.__testApiOverride) window.__testApi = window.__testApiOverride;
createRoot(document.getElementById('root')).render(<Fixture />);
