import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const app = await readFile(new URL('../../src/Dashboard.jsx', import.meta.url), 'utf8');
const navbar = await readFile(new URL('../../src/components/layouts/Navbar.jsx', import.meta.url), 'utf8');
const editModal = await readFile(new URL('../../src/components/modals/EditModal.jsx', import.meta.url), 'utf8');
const contestCard = await readFile(new URL('../../src/components/cards/ContestCard.jsx', import.meta.url), 'utf8');
const competitionActions = await readFile(new URL('../../src/hooks/useCompetitionActions.js', import.meta.url), 'utf8');
const mainSource = await readFile(new URL('../../src/main.jsx', import.meta.url), 'utf8');
const staleChunkSource = await readFile(new URL('../../src/utils/staleChunk.js', import.meta.url), 'utf8');
const errorBoundarySource = await readFile(new URL('../../src/components/AppErrorBoundary.jsx', import.meta.url), 'utf8');
const workerSource = await readFile(new URL('../../worker/index.js', import.meta.url), 'utf8');
const styles = await readFile(new URL('../../src/index.css', import.meta.url), 'utf8');

test('category arrangement defaults flat and groups every card count only after the user enables it', () => {
    assert.match(app, /const \[categoryArrangeEnabled, setCategoryArrangeEnabled\] = useState\(false\)/);
    // Arranging only reorders competition cards, so agent tasks never count toward it.
    assert.match(app, /const canArrangeCategories = useMemo\(\s*\(\) => links\.filter\(link => link\.ssoMethod !== 'paasV2'\)\.length > 1/);
    assert.match(app, /const showCategoryArrange = linksLoadedForSession \? canArrangeCategories : categoryArrangeHint;/);
    assert.match(app, /if \(!categoryArrangeEnabled\) return competitionLinks\.map/);
    assert.match(app, /groupedLinks\.flatMap/);
    assert.doesNotMatch(app, /marchcenter_category_arrange/);
    assert.match(app, /competition-flow-grid--categorized/);
    assert.match(navbar, /pressed=\{categoryArrangeEnabled\}/);
    assert.match(navbar, /aria-pressed=\{pressed\}/);
    assert.match(navbar, />分类排列</);
    // Each category starts on its own row of the shared card grid.
    assert.match(app, /breakBefore && <div className="competition-category-break"/);
    assert.match(styles, /\.competition-category-break \{[^}]*grid-column: 1 \/ -1/);
    assert.match(styles, /\.competition-flow-card \{[\s\S]*width: 280px/);
});

test('the empty state appears only when neither competition cards nor agent tasks are visible', () => {
    assert.match(app, /orderedCompetitionCards\.length === 0 \? \(agentPlatformGroups\.length === 0 && \(/);
    assert.match(app, /匹配的竞赛卡片或智能体任务/);
    assert.match(app, /'暂无可显示的竞赛卡片或智能体任务'/);
    assert.doesNotMatch(app, />暂无可显示的竞赛卡片</);
    // Without competition cards the agent modules sit at the top of the content.
    assert.match(app, /agent-task-modules space-y-6 \$\{orderedCompetitionCards\.length \? 'mt-8' : ''\}/);
});

test('agent tasks reveal in place with the cards instead of jumping up after the loader', () => {
    // Both share the loader's grid cell; a separate row would sit below the
    // 360px loader until it unmounts and then jump up.
    const layer = app.match(/<div className="dashboard-content-layer col-start-1 row-start-1 min-w-0">([\s\S]*?)<\/main>/)?.[1];
    assert.ok(layer, 'cards and agent tasks share one content layer in the loader cell');
    assert.match(layer, /ref=\{categoryGridRef\}/);
    assert.match(layer, /agentPlatformGroups\.length > 0 && \(/);
    assert.match(app, /linksPhase === 'revealing' \? 'competition-content-reveal agent-task-modules--reveal' : ''/);
    assert.match(styles, /\.agent-task-modules--reveal \{[^}]*animation-delay/);
});

test('category switching glides live cards and keeps the page clickable', () => {
    // A View Transition snapshot swallowed clicks until it finished, and
    // re-parenting cards into per-category sections remounted every card.
    assert.doesNotMatch(app, /startViewTransition/);
    assert.doesNotMatch(app, /<section key=\{category\}/);
    assert.match(app, /<React\.Fragment key=\{link\.id\}>/);
    assert.match(app, /data-flip-id=\{link\.id\}/);
    assert.match(app, /animation\.id === CATEGORY_FLIP_ID\) animation\.cancel\(\)/);
    assert.match(app, /translate: `\$\{dx\}px \$\{dy\}px`/);
    assert.doesNotMatch(styles, /view-transition/);
    assert.match(styles, /\.competition-flow-card\.category-flip-moving \.contest-card-glass::before/);
});

test('competition title and category inputs expose existing values as selectable history', () => {
    assert.match(app, /existingCategories=\{competitionFieldHistory\.categories\}/);
    assert.match(app, /existingTitles=\{competitionFieldHistory\.titles\}/);
    // Custom combobox (not a native <datalist>) so the dropdown behaves the same in every browser.
    assert.doesNotMatch(editModal, /<datalist/);
    assert.match(editModal, /<SuggestionInput label="竞赛名称"[^\n]*suggestions=\{existingTitles\}/);
    assert.match(editModal, /<SuggestionInput label="分类"[^\n]*suggestions=\{existingCategories\}/);
});

test('manual teacher credential drawer has a framework-independent hover entrance', () => {
    assert.match(contestCard, /contest-card-shell/);
    assert.match(contestCard, /manual-login-trigger/);
    assert.match(contestCard, /contest-card-role-actions/);
    assert.match(contestCard, /contest-card-shell--role-actions-hover/);
    assert.match(contestCard, /setRoleActionsHover\(true\)/);
    assert.match(contestCard, /setRoleActionsHover\(false\)/);
    assert.match(contestCard, /aria-label="手动提取账号链接"/);
    assert.match(contestCard, /manual-login-trigger-host pointer-events-none absolute inset-x-0 bottom-0/);
    assert.match(contestCard, /manual-login-panel-enter glass-motion-surface absolute left-0 top-\[calc\(100%\+2\.25rem\)\] z-40 w-full/);
    const shellClasses = contestCard.match(/className=\{`(contest-card-shell[\s\S]*?)`\}/)?.[1];
    const elevationCondition = shellClasses?.match(/\$\{([^{}?]+)\?\s*'z-40'\s*:\s*'z-0'\}/)?.[1];
    assert.ok(elevationCondition, 'the card shell must explicitly elevate its open entry menus');
    assert.deepEqual(elevationCondition.trim().split(/\s*\|\|\s*/).sort(), [
        'isPanelVisible', 'studentMenuOpen', 'teacherMenuOpen'
    ], 'both role menus stay above adjacent cards without changing the manual drawer hover entrance');
    assert.doesNotMatch(elevationCondition, /\bmanualPanelOpen\b/);
    assert.match(contestCard, /new window\.ResizeObserver/);
    assert.match(contestCard, /manual-login-trigger__label">手动提取<\/span>\s*<ChevronDown[^>]*\/>\s*<span className="manual-login-trigger__label">账号链接<\/span>/);
    assert.doesNotMatch(contestCard, /manual-login-trigger__key/);
    assert.doesNotMatch(contestCard, /max-h-56 overflow-y-auto/);
    assert.doesNotMatch(contestCard, /group-hover\/card:opacity-100/);
    assert.match(styles, /\.contest-card-shell:hover \.manual-login-trigger::before,[^{}]*\.manual-login-trigger--open::before \{[^}]*opacity:\s*1/);
    assert.match(styles, /\.contest-card-shell:hover:not\(\.contest-card-shell--role-actions-hover\) \.contest-card-logo[\s\S]*scale\(1\.1\)/);
    assert.match(styles, /\.manual-login-trigger[\s\S]*background-color:\s*transparent\s*!important/);
    assert.match(styles, /\.manual-login-trigger[\s\S]*backdrop-filter:\s*none\s*!important/);
    assert.match(styles, /\.manual-login-trigger::before[\s\S]*opacity:\s*0/);
    assert.match(styles, /\.manual-login-trigger--open::before[\s\S]*opacity:\s*1/);
    assert.match(styles, /\.manual-login-trigger[\s\S]*transform:\s*translate\(-50%,\s*\.6rem\)/);
    assert.match(styles, /\.contest-card-shell:hover \.manual-login-trigger,[^{}]*\.manual-login-trigger--open \{[^}]*transform:\s*translate\(-50%,\s*calc\(100%\s*-\s*3px\)\)/);
    assert.match(styles, /\.manual-login-trigger::before \{[^}]*inset:\s*var\(--manual-login-frame-inset\) 0 0;[^}]*border-radius:\s*\.625rem/);
    assert.match(styles, /\.manual-login-trigger \{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) auto minmax\(0, 1fr\)/);
    assert.match(styles, /\.manual-login-trigger--open \{[^}]*--manual-login-label-opacity:\s*1;[^}]*width:\s*9rem/);
    assert.match(styles, /\.contest-card-shell--role-actions-hover \.contest-card-role-actions[\s\S]*z-index:\s*60/);
    assert.doesNotMatch(styles, /\.contest-card-shell--role-actions-hover \.manual-login-trigger\s*\{/);
    assert.match(styles, /\.manual-login-trigger:is\(:hover, :focus-visible\) \.manual-login-trigger__label \{[^}]*color:\s*inherit/);
    assert.match(styles, /\.contest-card-shell:not\(\.contest-card-shell--role-actions-hover\) \.contest-card-glass:hover/);
    assert.match(contestCard, /updateManualPanelColumnOffsets/);
    assert.match(contestCard, /const container = card\.closest\('\.competition-flow-grid'\);/);
    assert.match(contestCard, /MANUAL_PANEL_TOP_OFFSET = 36/);
    assert.match(contestCard, /MANUAL_PANEL_FALLBACK_HEIGHT = 112/);
    assert.match(contestCard, /Number\.isFinite\(measuredHeight\) && measuredHeight > 0[\s\S]*Math\.ceil\(measuredHeight\)/);
    assert.match(contestCard, /getManualPanelOffset[\s\S]*panel\?\.offsetHeight/);
    assert.match(contestCard, /const nextOffsets = new Map/);
    assert.match(contestCard, /manualColumnSettleTimers/);
    assert.match(contestCard, /markManualColumnMoving\(card\)/);
    assert.doesNotMatch(contestCard, /MANUAL_PANEL_COLUMN_OFFSET = 320/);
    assert.match(contestCard, /dataset\.manualPanelOpen/);
    assert.match(styles, /\.competition-flow-card\[data-manual-panel-open="true"\] \{[\s\S]*z-index:\s*50/);
    assert.match(contestCard, /SIDE_PANEL_ROW_OFFSET = 270/);
    assert.match(contestCard, /dataset\.sidePanelOpen/);
    assert.match(contestCard, /closest\('\.competition-flow-items'\)/);
    assert.match(contestCard, /candidate\.layoutLeft < layoutLeft - 2[\s\S]*Math\.abs\(candidate\.layoutTop - layoutTop\) < 4/);
    assert.match(styles, /\.competition-flow-card \{[\s\S]*transform:\s*translateX\(var\(--side-panel-row-offset,\s*0px\)\)[\s\S]*transition:\s*transform 500ms/);
    assert.match(styles, /\.competition-flow-card\[data-side-panel-open="true"\] \{[\s\S]*z-index:\s*50/);
    assert.doesNotMatch(contestCard, /manualPanelReservesSpace|marginBottom:\s*manualPanelOpen/);
    assert.match(styles, /\.competition-flow-card > \.competition-card-category[\s\S]*transform:\s*translateY\(var\(--manual-column-offset,\s*0px\)\)/);
    assert.match(styles, /\.competition-flow-card > \.contest-card-shell \{[\s\S]*transform:\s*translateY\(var\(--manual-column-offset,\s*0px\)\)[\s\S]*transition:\s*transform/);
    // A card lower in the column moves down; its own panel must move with it
    // or it lands on top of the shifted card.
    assert.match(styles, /\.competition-flow-card > \.mc-window-transition > \.manual-login-panel \{[^}]*translate:\s*0 var\(--manual-column-offset,\s*0px\)/);
    // Offsets are computed from layout positions, so a card still gliding
    // after a category switch is not measured at its old drawn spot.
    assert.match(contestCard, /const getLayoutPosition = \(element\) =>[\s\S]*offsetParent[\s\S]*offsetLeft[\s\S]*offsetTop/);
    assert.match(contestCard, /position: getLayoutPosition\(card\)/);
    assert.doesNotMatch(contestCard, /rect: card\.getBoundingClientRect\(\)/);
    // Shifted cards and panels hang below the grid's layout height; the grid
    // reserves that overflow so the agent task modules move down instead.
    assert.match(contestCard, /container\.style\.setProperty\('--manual-panel-overflow', overflow\)/);
    assert.match(styles, /\.competition-flow-grid \{[^}]*padding-bottom:\s*var\(--manual-panel-overflow,\s*0px\)/);
    // The flow item's own box stays put while its children move down, so it
    // must let clicks reach the shifted card in the row above.
    assert.match(styles, /\.competition-flow-card \{[^}]*pointer-events:\s*none/);
    assert.match(styles, /\.competition-flow-card > \* \{[^}]*pointer-events:\s*auto/);
    assert.match(styles, /\.manual-login-panel \{[\s\S]*backdrop-filter:\s*none\s*!important/);
    assert.doesNotMatch(styles, /\.manual-login-panel \{[\s\S]*min-height:\s*224px/);
    assert.match(styles, /\.contest-card-glass::before \{[\s\S]*background:\s*rgba\(255,\s*255,\s*255,\s*0\.78\)[\s\S]*backdrop-filter:\s*blur\(18px\) saturate\(92%\)[\s\S]*clip-path:\s*inset\(0 round 24px\)/);
    assert.match(styles, /\.competition-flow-card\.manual-column-moving \.contest-card-glass::before[\s\S]*backdrop-filter:\s*none\s*!important/);
    assert.doesNotMatch(styles, /\.competition-flow-card \{[\s\S]*top:\s*var\(--manual-column-offset/);
    assert.match(styles, /\.manual-login-trigger--open \{[\s\S]*color:\s*var\(--color-indigo-600, #4f46e5\)\s*!important/);
    assert.doesNotMatch(contestCard, /密码已加密保存在服务端，重新进入网页时仍会显示/);
    assert.doesNotMatch(contestCard, /再由教师分配和管理具体学生账号/);
    assert.match(contestCard, /再由教师分配学生账号/);
    assert.match(contestCard, /教师主账号/);
    assert.match(contestCard, /handleIssueManualCredential[\s\S]*setManualPanelOpen\(true\)[\s\S]*onRequestManualCredential[\s\S]*setManualPanelOpen\(true\)/);
    assert.doesNotMatch(contestCard, /document\.addEventListener\('pointerdown', handlePointerDown\)/);
    assert.match(contestCard, /min-w-0 items-center gap-2/);
    assert.match(contestCard, /truncate whitespace-nowrap text-\[10px\]/);
    assert.match(contestCard, /copiedField/);
    assert.match(contestCard, /已复制/);
    assert.match(contestCard, /CheckCircle2/);
    assert.match(contestCard, /clipboard\?\.writeText/);
    assert.doesNotMatch(contestCard, /document\.startViewTransition/);
    assert.doesNotMatch(contestCard, /flushSync/);
});

test('competition action buttons keep an explicit dark hover state', () => {
    assert.match(contestCard, /contest-card-action--guide-default/);
    assert.match(contestCard, /contest-card-action--teacher/);
    assert.match(contestCard, /contest-card-action--student/);
    assert.match(styles, /\.contest-card-action--guide-default:not\(:disabled\):is\(:hover, :focus-visible\)[\s\S]*background-color:\s*var\(--color-indigo-600, #4f46e5\)/);
    assert.match(styles, /\.contest-card-action--teacher:not\(:disabled\):is\(:hover, :focus-visible\)[\s\S]*background-color:\s*#2563eb/);
    assert.match(styles, /\.contest-card-action--student:not\(:disabled\):is\(:hover, :focus-visible\)[\s\S]*background-color:\s*#059669/);
    assert.match(styles, /\.contest-card-action--admin:not\(:disabled\):is\(:hover, :focus-visible\)[\s\S]*background-color:\s*#d97706/);
    assert.match(styles, /\.contest-card-action--expert:not\(:disabled\):is\(:hover, :focus-visible\)[\s\S]*background-color:\s*#7c3aed/);
    assert.match(styles, /\.dark \.contest-card-action--teacher:not\(:disabled\):is\(:hover, :focus-visible\)[\s\S]*background-color:\s*#1d4ed8/);
    assert.match(styles, /\.dark \.contest-card-action--student:not\(:disabled\):is\(:hover, :focus-visible\)[\s\S]*background-color:\s*#047857/);
});

test('Java Admin and .NET Root both use their platform-native automatic login entry', () => {
    assert.match(contestCard, /adminEntryLabel = link\.ssoMethod === 'java' \? 'Admin' : 'Root'/);
    assert.match(contestCard, /contest-card-guide-viewport[\s\S]*h-7 w-\[58px\][\s\S]*overflow-hidden/);
    assert.match(contestCard, /contest-card-guide-action[\s\S]*shrink-0[\s\S]*whitespace-nowrap[\s\S]*adminEntryAvailable && teacherMenuOpen \? 'contest-card-guide-action--exiting pointer-events-none'/);
    assert.match(contestCard, /<Sparkles className="mr-1 h-3 w-3 shrink-0" \/>[\s\S]*<span>攻略<\/span>/);
    assert.match(styles, /\.contest-card-guide-action \{[\s\S]*transition-duration:\s*300ms[\s\S]*cubic-bezier\(\.22, 1, \.36, 1\)/);
    assert.match(styles, /\.contest-card-guide-action--exiting \{[\s\S]*translate3d\(-100%, 0, 0\)/);
    assert.match(contestCard, /expertEntryAvailable = supportsExpertLogin && \['admin', 'super_admin'\]\.includes\(userRole\) && !isLocked && !isClassRemoved/);
    assert.match(contestCard, /teacherMenuHasEntries = adminEntryAvailable \|\| expertEntryAvailable/);
    assert.match(contestCard, /absolute left-full top-0[\s\S]*pl-1\.5[\s\S]*contest-card-action--expert/);
    assert.match(contestCard, /aria-hidden=\{!teacherMenuOpen\}[\s\S]*tabIndex=\{teacherMenuOpen \? undefined : -1\}[\s\S]*teacherMenuOpen \? 'contest-card-expert-action--visible' : ''/);
    assert.match(contestCard, /w-\[72px\] pt-1\.5[\s\S]*teacherMenuOpen \? 'visible translate-y-0 opacity-100'/);
    assert.match(contestCard, /expertTargets\.map\(target => \([\s\S]*handleRoleOpen\(e, 'expert', target\)[\s\S]*target\.displayName \|\| target\.accountName/);
    assert.match(app, /expertTargets=\{studentAccountsByCard\[String\(link\.id\)\] \|\| \[\]\}/);
    assert.doesNotMatch(contestCard, /expertMenuOpen/);
    assert.match(contestCard, /h-7 w-\[72px\] overflow-hidden rounded-xl[\s\S]*contest-card-student-action--exiting pointer-events-none/);
    assert.match(styles, /\.contest-card-student-action--exiting \{[\s\S]*translate3d\(100%, 0, 0\)/);
    assert.match(styles, /\.contest-card-expert-action \{[\s\S]*translate3d\(calc\(-100% - \.375rem\), 0, 0\)[\s\S]*opacity:\s*0[\s\S]*transition-duration:\s*300ms/);
    assert.match(styles, /\.contest-card-expert-action--visible \{[\s\S]*translate3d\(0, 0, 0\)[\s\S]*opacity:\s*1/);
    assert.match(contestCard, /tabIndex=\{adminEntryAvailable && teacherMenuOpen \? -1 : undefined\}/);
    assert.match(contestCard, /absolute right-full top-0[\s\S]*pr-1\.5[\s\S]*w-\[78px\][\s\S]*打开 \$\{adminEntryLabel\} 管理员账户服务/);
    assert.match(contestCard, /contest-card-action--admin[\s\S]*h-7 w-\[72px\][\s\S]*bg-amber-50\/95[\s\S]*text-amber-700/);
    assert.match(contestCard, /\['java', 'net'\]\.includes\(link\.ssoMethod\)[\s\S]*onOpenAdminEntry/);
    assert.match(contestCard, /await onOpenAdminEntry\(link\)/);
    assert.match(competitionActions, /api\.post\(`\/sso\/admin-entry\/\$\{link\.id\}\/prepare`/);
    assert.match(competitionActions, /new URL\(preparation\.relayPath, window\.location\.href\)/);
    assert.doesNotMatch(competitionActions, /relayProtocol/);
    assert.doesNotMatch(competitionActions, /preparation\.logoutUrl/);
    assert.match(competitionActions, /launchWindow\.addEventListener\('load', finish, \{ once: true \}\)/);
    assert.match(competitionActions, /ADMIN_ENTRY_LOAD_FALLBACK_MS = 4000/);
    assert.match(competitionActions, /const loginResponseLoaded = waitForAdminLoginResponse\(launchWindow\)/);
    assert.match(competitionActions, /launchWindow\.location\.replace\(relayUrl\.toString\(\)\)/);
    assert.match(competitionActions, /await loginResponseLoaded/);
    assert.match(competitionActions, /launchWindow\.location = preparation\.redirectUrl/);
    assert.doesNotMatch(competitionActions, /form\.method = 'POST'/);
    assert.match(competitionActions, /if \(competitionEventId \|\| link\.ssoMethod \|\| link\.ssoConfigId\)[\s\S]*navigateLaunchWindow\(launchWindow, data\.redirectUrl\);[\s\S]*void markAsExecuted\(link\.id\);/);
    assert.match(competitionActions, /loginRole === 'expert'[\s\S]*navigateLaunchWindow\(launchWindow, data\.redirectUrl\);[\s\S]*void markAsExecuted\(link\.id\);/);
    assert.match(editModal, /管理员接口账户服务[\s\S]*Admin[\s\S]*Root/);
    assert.match(editModal, /showAdminEntryPassword \? 'text' : 'password'/);
});

test('card theme picker supports transparent and white surfaces', () => {
    assert.match(editModal, /卡片主题色[\s\S]*aria-label="无背景色"[\s\S]*color: 'transparent'/);
    assert.match(editModal, /卡片主题色[\s\S]*aria-label="白色"[\s\S]*color: 'white'/);
    assert.match(contestCard, /cardSurfaceMode = link\.color === 'transparent'[\s\S]*link\.color === 'white'/);
    assert.match(styles, /\.contest-card-glass\.contest-card-surface--transparent::before[\s\S]*background: transparent/);
    assert.match(styles, /\.contest-card-glass\.contest-card-surface--white::before[\s\S]*background: #fff/);
});

test('stale hashed chunks recover without leaving a permanently stuck tab', () => {
    assert.match(mainSource, /unhandledrejection/);
    assert.match(mainSource, /vite:preloadError/);
    assert.match(mainSource, /<AppErrorBoundary>/);
    assert.match(staleChunkSource, /__mc_chunk_reload/);
    assert.match(staleChunkSource, /attempts >= 2/);
    // A lazy chunk that fails while rendering (e.g. the dashboard after login) reloads too.
    assert.match(errorBoundarySource, /isStaleChunkError\(error\) && recoverFromStaleChunk\(\)/);
    assert.match(workerSource, /withEntryDocumentHeaders/);
    assert.match(workerSource, /Cache-Control', 'no-store, max-age=0, must-revalidate'/);
});
