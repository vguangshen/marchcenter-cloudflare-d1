import { parseAccessWindow } from '../utils/accessWindow.js';
import express from '../compat/express.js';
import pool from "../config/db.js";
import { authMiddleware, adminOnly, cardEditorOnly } from "../middleware/auth.js";
import { assertCompetitionAccess } from "../utils/accessControl.js";
import { decodeStoredConfig, decryptSecretValue, encryptSecretValue } from '../utils/configSecrets.js';
import { isSuperAdmin, normalizeRole, ROLES } from '../utils/roleAccess.js';
import { validateOfficialCardAddress } from '../utils/officialCompat/cardAddress.js';
import { PAAS_V2_ANSWER_TYPE } from '../utils/officialCompat/paasV2/paasV2Adapter.js';
import { isClassDeleteMappingReady, normalizeClassDeleteMapping } from '../utils/accountManagementApi.js';
import { attachAgentTaskModules, competitionDependentTables } from '../utils/paasV2Platforms.js';
import { describeWait, pickEstimate, scopesFromKey } from '../services/scoreWait.js';
import { attachCompetitionMaintenance } from '../utils/competitionMaintenance.js';

import { checkable, startCardCheck } from '../services/cardChecks.js';
import { assertOwnCard, createAdminCard, updateAdminCard } from '../services/adminCards.js';

const router = express.Router();
const busy = "sso_check_state IN ('new','testing','queued','checking','recovering','cleanup_retry','cleanup_only','retrying')";
// Repeated inside the write itself, so a check started after assertEditable cannot race an edit.
const editable = `NOT (COALESCE(${busy}, 0) OR COALESCE(sso_check_state, '') = 'cleanup')`;
async function assertEditable(ids) {
    const [[row]] = await pool.query(`SELECT id FROM competitions WHERE id IN (SELECT value FROM json_each(?))
        AND (${busy} OR sso_check_state='cleanup') LIMIT 1`, [JSON.stringify(ids.map(Number))]);
    if (row) throw Object.assign(new Error('卡片正在检测或临时班级尚未清理，请完成检测后再操作'), { status: 409 });
}

router.get('/:id/check-sso', authMiddleware, adminOnly, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const [[row]] = await pool.query(`SELECT sso_check_state AS ssoCheckState, sso_check_note AS ssoCheckNote,
        sso_check_at AS ssoCheckAt, restore_original_password_before_sso AS restoreOriginalPasswordBeforeSso
        FROM competitions WHERE id=?`, [req.params.id]);
    if (!row) return res.status(404).json({ error: '卡片不存在' });
    return res.json(row);
});

router.post('/:id/check-sso', authMiddleware, adminOnly, async (req, res) => {
    const id = Number(req.params.id);
    const [[card]] = await pool.query('SELECT sso_method AS ssoMethod, category, sso_check_state AS state FROM competitions WHERE id=?', [id]);
    if (!card || !checkable(card)) return res.status(409).json({ error: '该卡片不在检测范围' });
    const [result] = await pool.query(`UPDATE competitions SET sso_check_state=CASE WHEN sso_check_state='cleanup' THEN 'cleanup_retry' ELSE 'queued' END, sso_check_note=NULL,
        sso_check_at=CURRENT_TIMESTAMP WHERE id=? AND NOT COALESCE(${busy},0)`, [id]);
    if (!result.affectedRows) return res.status(409).json({ error: '正在检测，请等待完成' });
    startCardCheck(id, card.state === 'cleanup');
    return res.json({ success: true });
});

// Card-editing configuration that only the super administrator's editor uses.
// Other roles open cards through server-side lookups and never need it.
const EDITOR_ONLY_FIELDS = Object.freeze([
    'accountApiId', 'accountDbProvider', 'accountDbName', 'accountTableName',
    'accountUsernameColumn', 'accountPasswordColumn', 'accountPasswordAlgorithm',
    'classDeleteMapping', 'customPrompt', 'restoreOriginalPasswordCiphertext'
]);

function parseClassDeleteMapping(value, competitionId) {
    if (!value) return null;
    try { return JSON.parse(value); }
    catch {
        // One damaged row must not hide every card from every user.
        console.error('[competitions] invalid class_delete_mapping', { competitionId });
        return null;
    }
}

function classDeleteSelection(data) {
    const mapping = normalizeClassDeleteMapping(data.classDeleteMapping);
    if (mapping.enabled && !isClassDeleteMappingReady(mapping)) {
        throw Object.assign(new Error('请完整配置班级与关联账号删除映射'), { status: 400 });
    }
    const hasContent = mapping.apiId || mapping.databaseName || mapping.classTable || mapping.classNameColumn;
    return hasContent ? JSON.stringify(mapping) : null;
}

function accountDatabaseSelection(data) {
    const enabled = data.manualCredentialEnabled === true
        || data.manualCredentialEnabled === 1
        || data.manualCredentialEnabled === '1'
        || data.manualCredentialEnabled === 'true';
    const apiId = String(data.accountApiId || '').trim();
    if (apiId.length > 80 || (apiId && !/^[A-Za-z0-9_-]+$/.test(apiId))) {
        const error = new Error('账号管理 API 编号无效');
        error.status = 400;
        throw error;
    }
    const provider = ['sqlserver', 'mysql'].includes(String(data.accountDbProvider || '').toLowerCase())
        ? String(data.accountDbProvider).toLowerCase() : null;
    const name = String(data.accountDbName || '').trim();
    const table = String(data.accountTableName || '').trim();
    const usernameColumn = String(data.accountUsernameColumn || '').trim();
    const passwordColumn = String(data.accountPasswordColumn || '').trim();
    const passwordAlgorithm = String(data.accountPasswordAlgorithm || '').trim().toLowerCase();
    const allowedPasswordAlgorithms = new Set([
        'itmc-java-long-md5', 'itmc-des', 'itmc-sandbox-des', 'plain',
        'md5-lower', 'md5-upper', 'double-md5-lower', 'sha1-lower', 'sha1-upper',
        'sha256-lower', 'sha256-upper'
    ]);
    if (passwordAlgorithm && !allowedPasswordAlgorithms.has(passwordAlgorithm)) {
        const error = new Error('密码加密算法无效');
        error.status = 400;
        throw error;
    }
    if (name.length > 128 || [...name].some(char => char.charCodeAt(0) < 32)) {
        const error = new Error('数据库名称无效');
        error.status = 400;
        throw error;
    }
    if (table && !/^[A-Za-z_][A-Za-z0-9_$]*(?:\.[A-Za-z_][A-Za-z0-9_$]*)?$/.test(table)) {
        const error = new Error('数据表名称无效');
        error.status = 400;
        throw error;
    }
    const validIdentifier = value => /^[A-Za-z_][A-Za-z0-9_$]*$/.test(value);
    if ((usernameColumn && !validIdentifier(usernameColumn)) || (passwordColumn && !validIdentifier(passwordColumn))) {
        const error = new Error('账号字段名称无效');
        error.status = 400;
        throw error;
    }
    if (enabled && (!apiId || !provider || !name || !table || !usernameColumn || !passwordColumn || !passwordAlgorithm)) {
        const error = new Error('请选择完整的 API、数据库、数据表、账号字段、密码字段和密码算法');
        error.status = 400;
        throw error;
    }
    const expectedProvider = data.ssoMethod === 'java' ? 'mysql'
        : ['net', 'marketing', 'commerce', 'managementAccounting',
            'crossBorderCommerce', 'enterpriseManagement'].includes(data.ssoMethod) ? 'sqlserver' : null;
    if (provider && expectedProvider && provider !== expectedProvider) {
        const error = new Error(data.ssoMethod === 'java' ? 'JAVA 接入方式应选择 MySQL' : '该接入方式应选择 SQL Server');
        error.status = 400;
        throw error;
    }
    return {
        manualCredentialEnabled: enabled ? 1 : 0,
        apiId: apiId || null,
        provider,
        name: name || null,
        table: table || null,
        usernameColumn: usernameColumn || null,
        passwordColumn: passwordColumn || null,
        passwordAlgorithm: passwordAlgorithm || null,
        restoreOriginalPasswordBeforeSso: enabled && provider && data.restoreOriginalPasswordBeforeSso ? 1 : 0
    };
}

function restorePasswordCiphertextInput(data) {
    const value = String(data.restoreOriginalPasswordCiphertext || '').trim();
    if (value.length > 4096 || [...value].some(char => char.charCodeAt(0) < 32)) {
        const error = new Error('原始密文格式无效');
        error.status = 400;
        throw error;
    }
    return value;
}

function decodeAdminEntryCredentials(value) {
    if (!value) return { username: '', password: '' };
    try {
        const parsed = JSON.parse(decryptSecretValue(value));
        return {
            username: String(parsed.username || ''),
            password: String(parsed.password || '')
        };
    } catch {
        throw Object.assign(new Error('管理员接口账户凭据无法解密'), { status: 500 });
    }
}

function adminEntrySelection(data, previousEncrypted = '') {
    const supported = ['java', 'net'].includes(String(data.ssoMethod || ''));
    const requested = data.adminEntryEnabled === true || data.adminEntryEnabled === 1
        || data.adminEntryEnabled === '1' || data.adminEntryEnabled === 'true';
    if (!supported || !requested) {
        return { enabled: 0, encrypted: null, username: '', hasPassword: false };
    }

    const previous = decodeAdminEntryCredentials(previousEncrypted);
    const username = String(data.adminEntryUsername ?? previous.username ?? '').trim();
    const passwordInput = typeof data.adminEntryPassword === 'string' ? data.adminEntryPassword : '';
    const password = passwordInput || previous.password;
    const hasControlCharacter = value => [...value].some(char => char.charCodeAt(0) < 32);
    if (!username || username.length > 128 || hasControlCharacter(username)) {
        throw Object.assign(new Error('请填写有效的 Admin/root 账号'), { status: 400 });
    }
    if (!password || password.length > 512 || hasControlCharacter(password)) {
        throw Object.assign(new Error('请填写有效的 Admin/root 密码'), { status: 400 });
    }
    return {
        enabled: 1,
        encrypted: encryptSecretValue(JSON.stringify({ username, password })),
        username,
        hasPassword: true
    };
}

// Card styles the dashboard can draw (src/constants/cardStyles.js); anything else is glass.
const CARD_STYLES = new Set(['glass', 'cyber', 'aurora', 'holo', 'guochao', 'pixel', 'gradient', 'ticket', 'solid']);
// Styles that were offered before and now map to their closest successor.
const RETIRED_CARD_STYLES = new Map([['neon', 'cyber'], ['outline', 'solid']]);
const cardStyleOf = value => (CARD_STYLES.has(value) ? value : RETIRED_CARD_STYLES.get(value) || 'glass');

function publicCompetitionMutation(data, extra = {}) {
    const result = { ...data, ...extra, cardStyle: cardStyleOf(data.cardStyle) };
    delete result.adminEntryPassword;
    return result;
}

async function persistOfficialCardAddress(data) {
    const method = String(data.ssoMethod || '');
    if (!method) return null;
    const [rows] = await pool.query('SELECT id, config_data FROM sso_configs ORDER BY id DESC');
    const record = rows.find(row => {
        try {
            const candidate = decodeStoredConfig(row.config_data || {});
            // Archived test configs (canaryOnly) are never auto-bound.
            return candidate.method === method && candidate.canaryOnly !== true;
        } catch { return false; }
    }) || null;
    if (!record) {
        const error = new Error('请先在免密登录配置中保存该接入方式的凭据');
        error.status = 400;
        throw error;
    }
    const config = decodeStoredConfig(record.config_data || {});
    if (config.method !== method) {
        const error = new Error('竞赛卡片接入方式与所选 SSO 配置不一致');
        error.status = 400;
        throw error;
    }
    validateOfficialCardAddress(method, data.url);
    return record.id;
}

// ==========================================
// 🟢 获取当前用户可见竞赛
// ==========================================
router.get("/", authMiddleware, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const userId = req.user.id;
        // Administrators see only the cards and agent tasks a super administrator granted them.
        const restricted = normalizeRole(req.user.role) !== ROLES.SUPER_ADMIN;
        const query = `
                SELECT
                    ${restricted ? 'COALESCE(c.created_by = ?, 0) AS ownCard,' : 'c.sso_check_state AS ssoCheckState, c.sso_check_note AS ssoCheckNote, c.sso_check_at AS ssoCheckAt,'}
                    c.source_competition_id IS NOT NULL AS reusesLogin,
                    c.id, c.title, c.subtitle, c.url, c.category, c.status_text AS statusText,
                    c.description, c.color, c.custom_icon AS customIcon, c.logo_background AS logoBackground, c.card_style AS cardStyle,
                    c.unlock_time AS unlockTime, c.lock_time AS lockTime, c.custom_prompt AS customPrompt,
                    c.sso_config_id AS ssoConfigId, c.sso_method AS ssoMethod, c.class_type AS classType,
                    c.account_api_id AS accountApiId, c.account_db_provider AS accountDbProvider, c.account_db_name AS accountDbName,
                    c.account_table_name AS accountTableName,
                    c.account_username_column AS accountUsernameColumn,
                    c.account_password_column AS accountPasswordColumn,
                    c.account_password_algorithm AS accountPasswordAlgorithm,
                    c.manual_credential_enabled AS manualCredentialEnabled,
                    c.restore_original_password_before_sso AS restoreOriginalPasswordBeforeSso,
                    c.restore_original_password_ciphertext AS restoreOriginalPasswordCiphertext,
                    CASE WHEN c.restore_original_password_ciphertext IS NOT NULL
                              AND c.restore_original_password_ciphertext != '' THEN 1 ELSE 0 END
                        AS hasRestoreOriginalPasswordCiphertext,
                    c.admin_entry_enabled AS adminEntryEnabled,
                    c.admin_entry_credentials AS adminEntryCredentials,
                    c.class_delete_mapping AS classDeleteMapping,
                    c.paas_v2_plug_flag AS paasV2PlugFlag,
                    c.paas_v2_answer_type AS paasV2AnswerType,
                    c.paas_v2_software_unique AS paasV2SoftwareUnique,
                    c.paas_v2_cover AS paasV2Cover,
                    c.agent_sort_order AS agentSortOrder,
                    (SELECT software_unique FROM paas_v2_platforms WHERE id = c.agent_display_platform_id) AS agentDisplayPlatform,
                    CASE WHEN c.agent_display_platform_id IS NULL THEN c.agent_group_id END AS agentGroupId,
                    CASE WHEN c.agent_display_platform_id IS NULL THEN (SELECT title FROM agent_display_groups WHERE id = c.agent_group_id)
                        ELSE (SELECT name FROM paas_v2_platforms WHERE id = c.agent_display_platform_id) END AS agentGroupTitle,
                    CASE WHEN c.agent_display_platform_id IS NULL THEN (SELECT theme FROM agent_display_groups WHERE id = c.agent_group_id) END AS agentGroupTheme,
                    CASE WHEN c.agent_display_platform_id IS NULL THEN (SELECT code FROM agent_display_groups WHERE id = c.agent_group_id) END AS agentGroupCode,
                    result.status AS agentResultStatus,
                    result.score AS agentResultScore,
                    best.best_score AS agentBestScore,
                    result.scoring_started_at AS agentScoringStartedAt,
                    result.next_check_at AS agentNextCheckAt,
                    result.wait_key AS agentWaitKey,
                    c.created_at,
                    CASE WHEN uws.id IS NOT NULL THEN 1 ELSE 0 END AS has_executed,
                    EXISTS(
                        SELECT 1 FROM user_platform_account_status pas
                        WHERE pas.user_id = ? AND pas.competition_id = c.id
                          AND pas.login_role = 'teacher' AND pas.student_index = 1
                    ) AS teacherReady,
                    EXISTS(
                        SELECT 1 FROM user_platform_account_status pas
                        WHERE pas.user_id = ? AND pas.competition_id = c.id
                          AND pas.login_role = 'student' AND pas.student_index = 1
                    ) AS studentReady,
                    EXISTS(
                        SELECT 1 FROM user_manual_teacher_credentials mtc
                        WHERE c.manual_credential_enabled = 1
                          AND mtc.user_id = ? AND mtc.competition_id = c.id
                    ) AS manualCredentialActive,
                    EXISTS(
                        SELECT 1 FROM user_competition_expert_accounts eca
                        WHERE eca.user_id = ? AND eca.competition_id = c.id
                          AND eca.status IN ('ready', 'entry_ready')
                    ) AS expertReady,
                    EXISTS(
                        SELECT 1 FROM user_class_removals ucr
                        WHERE ucr.user_id = ? AND ucr.competition_id = c.id
                    ) AS classRemoved
                    ${restricted ? ', rules.user_id AS ruleUserId, rules.unlock_time AS ruleUnlockTime, rules.lock_time AS ruleLockTime' : ''}
                FROM competitions c
                ${restricted ? `JOIN user_permissions allowed ON allowed.user_id = ? AND allowed.competition_id = c.id
                JOIN user_access_policies policy ON policy.user_id = allowed.user_id AND policy.configured <> 0
                LEFT JOIN user_competition_time_rules rules ON rules.user_id = allowed.user_id AND rules.competition_id = c.id` : ''}
                LEFT JOIN user_workflow_status uws
                       ON c.id = uws.competition_id AND uws.user_id = ?
                LEFT JOIN user_agent_task_results result
                       ON c.sso_method = 'paasV2' AND result.user_id = ? AND result.competition_id = c.id
                      AND result.sso_config_id = c.sso_config_id AND result.target_url = c.url
                      AND NULLIF(result.task_id, '') IS NULLIF(c.paas_v2_plug_flag, '')
                      AND result.answer_type = ?
                      AND NULLIF(result.software_unique, '') IS NULLIF(c.paas_v2_software_unique, '')
                LEFT JOIN user_agent_task_best_scores best
                       ON c.sso_method = 'paasV2' AND best.user_id = ? AND best.competition_id = c.id
                      AND best.sso_config_id = c.sso_config_id AND best.target_url = c.url
                      AND NULLIF(best.task_id, '') IS NULLIF(c.paas_v2_plug_flag, '')
                      AND NULLIF(best.software_unique, '') IS NULLIF(c.paas_v2_software_unique, '')
                ${restricted ? "WHERE COALESCE(c.sso_check_state,'') NOT IN ('new','testing')" : ''}
                ORDER BY c.id DESC
            `;
        const [rows] = await pool.query(query, [
            ...(restricted ? [userId] : []), userId, userId, userId, userId, userId,
            ...(restricted ? [userId] : []), userId, userId, PAAS_V2_ANSWER_TYPE, userId
        ]);
        const waitingCards = [];
        const visibleRows = rows.map(({ agentResultStatus, agentResultScore, agentBestScore, agentScoringStartedAt, agentNextCheckAt, agentWaitKey, ruleUserId, ruleUnlockTime, ruleLockTime, ...row }) => {
            const parsed = {
                ...row,
                classDeleteMapping: parseClassDeleteMapping(row.classDeleteMapping, row.id),
                hasAdminEntryPassword: Boolean(row.adminEntryCredentials)
            };
            if (row.ssoMethod === 'paasV2') {
                parsed.paasV2AnswerType = PAAS_V2_ANSWER_TYPE;
                parsed.agentResult = agentResultStatus ? { status: agentResultStatus, score: agentResultScore } : null;
                parsed.agentBestScore = agentBestScore ?? null;
                if (parsed.agentResult?.status === 'scoring' && agentScoringStartedAt != null) {
                    waitingCards.push({ card: parsed, startedAt: Number(agentScoringStartedAt), nextCheckAt: Number(agentNextCheckAt) || null, scopes: scopesFromKey(agentWaitKey) });
                }
            }
            if (restricted) parsed._overrideTime = ruleUserId == null ? null : { unlockTime: ruleUnlockTime, lockTime: ruleLockTime };
            if (isSuperAdmin(req.user) && row.adminEntryCredentials) {
                parsed.adminEntryUsername = decodeAdminEntryCredentials(row.adminEntryCredentials).username;
            }
            delete parsed.adminEntryCredentials;
            return parsed;
        });
        await attachScoreWaits(waitingCards);
        await Promise.all([
            attachAgentTaskModules(visibleRows),
            attachCompetitionMaintenance(visibleRows, req.user)
        ]);
        // Maintenance checks above still read these fields; strip them last.
        if (!isSuperAdmin(req.user)) {
            for (const row of visibleRows) for (const field of EDITOR_ONLY_FIELDS) delete row[field];
        }
        res.json(visibleRows);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: err.message });
    }
});

// ==========================================
// 🟢 新增：标记工作流为已执行 (持久化到数据库)
// ==========================================
router.post("/:id/complete", authMiddleware, async (req, res) => {
    try {
        await assertCompetitionAccess(req.user, req.params.id);
        const userId = req.user.id;
        const competitionId = req.params.id;

        const binding = [userId, competitionId];
        await pool.batch([
            [`DELETE FROM user_agent_task_results
                WHERE user_id = ? AND competition_id = ? AND status = 'in_progress'
                  AND NOT EXISTS (SELECT 1 FROM user_workflow_status WHERE user_id = ? AND competition_id = ?)`, [...binding, ...binding]],
            ['INSERT OR IGNORE INTO user_workflow_status (user_id, competition_id) VALUES (?, ?)', binding]
        ]);

        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(err.status || 500).json({ error: err.message || "状态记录失败" });
    }
});

// ==========================================
// 🔐 新增竞赛 (Admin)
// ==========================================
// Cards still being graded carry their estimated score time, so a reloaded page
// shows the countdown and follows the same check schedule.
async function attachScoreWaits(waiting) {
    if (!waiting.length) return;
    const names = [...new Set(waiting.flatMap(item => [item.scopes.task, item.scopes.platform, item.scopes.global]))];
    const [stats] = await pool.query(
        `SELECT scope, srtt_ms, rttvar_ms, samples FROM agent_score_wait_stats WHERE scope IN (SELECT value FROM json_each(?))`,
        [JSON.stringify(names)]);
    for (const item of waiting) {
        item.card.agentResult.wait = describeWait(item.startedAt, pickEstimate(stats, item.scopes), item.nextCheckAt);
    }
}

async function importGroupSelection(value) {
    if (value == null) return null;
    const invalid = () => Object.assign(new Error('请选择已有分组，或填写 1–50 字的新分组名称'), { status: 400 });
    if (typeof value !== 'object' || Array.isArray(value)) throw invalid();
    if (value.id !== undefined) {
        if (!Number.isSafeInteger(value.id) || value.id < 1) throw invalid();
        const [[row]] = await pool.query('SELECT id, title FROM agent_display_groups WHERE id = ? LIMIT 1', [value.id]);
        if (!row) throw Object.assign(new Error('目标分组不存在，请刷新后重试'), { status: 404 });
        return { id: row.id, title: row.title, create: false };
    }
    const title = typeof value.title === 'string' ? value.title.trim() : '';
    if (!title || title.length > 50) throw invalid();
    return { title, create: true };
}

router.post('/batch-paas-v2', authMiddleware, adminOnly, async (req, res) => {
    try {
        const input = req.body?.tasks;
        if (!Array.isArray(input) || !input.length || input.length > 500) {
            return res.status(400).json({ error: '请提供 1–500 个智能体任务' });
        }
        const seen = new Set();
        const tasks = input.map(item => {
            if (!item || typeof item !== 'object') throw Object.assign(new Error('任务数据格式无效'), { status: 400 });
            const task = {};
            for (const field of ['title', 'subtitle', 'url', 'category', 'statusText', 'description', 'color', 'paasV2PlugFlag', 'paasV2SoftwareUnique', 'paasV2Cover']) {
                task[field] = String(item[field] ?? '').trim();
            }
            task.ssoMethod = 'paasV2';
            if (!task.title || task.title.length > 500 || !task.url || task.url.length > 2048
                || !task.paasV2PlugFlag || task.paasV2PlugFlag.length > 160
                || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(task.paasV2SoftwareUnique)
                || task.description.length > 30000 || task.paasV2Cover.length > 4096) {
                throw Object.assign(new Error('任务名称、地址、任务编码、软件标识或答题类型无效'), { status: 400 });
            }
            validateOfficialCardAddress('paasV2', task.url);
            return task;
        }).filter(task => {
            const key = `${task.paasV2SoftwareUnique.toLowerCase()}\u0000${task.paasV2PlugFlag.toLowerCase()}`;
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
        // Optional display group: an existing one ({ id }) or one created in the
        // same batch ({ title }), so a failed import never leaves an empty group.
        const group = await importGroupSelection(req.body?.group);
        const configId = await persistOfficialCardAddress(tasks[0]);
        const statements = tasks.map(task => [
            `INSERT INTO competitions (title, subtitle, url, category, status_text, description, color,
             sso_config_id, sso_method, paas_v2_plug_flag, paas_v2_answer_type, paas_v2_software_unique, paas_v2_cover,
             agent_group_id, created_at)
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'paasV2', ?, ?, ?, ?,
                    ${!group ? 'NULL' : group.create ? '(SELECT id FROM agent_display_groups WHERE title = ?)' : '?'}, CURRENT_TIMESTAMP
             WHERE NOT EXISTS (SELECT 1 FROM competitions WHERE sso_method = 'paasV2'
                AND paas_v2_software_unique = ? COLLATE NOCASE AND paas_v2_plug_flag = ? COLLATE NOCASE)`,
            [task.title, task.subtitle, task.url, task.category, task.statusText, task.description, task.color || 'violet',
                configId, task.paasV2PlugFlag, PAAS_V2_ANSWER_TYPE, task.paasV2SoftwareUnique, task.paasV2Cover || null,
                ...(group ? [group.create ? group.title : group.id] : []), task.paasV2SoftwareUnique, task.paasV2PlugFlag]
        ]);
        if (group?.create) statements.unshift(['INSERT INTO agent_display_groups (title) VALUES (?)', [group.title]]);
        const results = await pool.batch(statements);
        const taskResults = group?.create ? results.slice(1) : results;
        const created = taskResults.reduce((total, result) => total + result.affectedRows, 0);
        let groupBody = group ? { id: group.create ? results[0].insertId : group.id, title: group.title } : null;
        // Every task was already imported: do not leave the new group behind empty.
        if (group?.create && !created) {
            await pool.query(
                `DELETE FROM agent_display_groups WHERE id = ? AND NOT EXISTS (SELECT 1 FROM competitions WHERE agent_group_id = ?)
                 AND NOT EXISTS (SELECT 1 FROM agent_directory WHERE group_id = ?)`,
                [groupBody.id, groupBody.id, groupBody.id]
            );
            groupBody = null;
        }
        return res.json({ success: true, created, skipped: input.length - created, group: groupBody });
    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY' && /agent_display_groups/i.test(error.message)) {
            return res.status(409).json({ error: '分组名称已存在，请换一个名称或直接选择该分组' });
        }
        return res.status(error.status || 500).json({ error: error.message || '智能体任务导入失败' });
    }
});

router.post("/", authMiddleware, cardEditorOnly, async (req, res) => {
    if (!isSuperAdmin(req.user)) {
        try { return res.json({ id: await createAdminCard(req.user, req.body || {}, cardStyleOf(req.body?.cardStyle)) }); }
        catch (err) { return res.status(err.status || 500).json({ error: err.message }); }
    }
    const d = { restoreOriginalPasswordBeforeSso: true, ...req.body };
    const stage = checkable(d) ? 'new' : null;
    try {
        const times = parseAccessWindow(d);
        const accountDb = accountDatabaseSelection(d);
        const restoreCiphertextInput = restorePasswordCiphertextInput(d);
        const storedRestoreCiphertext = accountDb.restoreOriginalPasswordBeforeSso && restoreCiphertextInput
            ? restoreCiphertextInput : null;
        const adminEntry = adminEntrySelection(d);
        const effectiveSsoConfigId = await persistOfficialCardAddress(d);
        const classType = ['java', 'net', 'marketing', 'commerce', 'managementAccounting',
            'crossBorderCommerce', 'enterpriseManagement'].includes(d.ssoMethod)
            && [1, 2, 3].includes(Number(d.classType)) ? Number(d.classType) : null;
        const [result] = await pool.query(
            `INSERT INTO competitions (title, subtitle, url, category, status_text, description, color, custom_icon, logo_background, card_style, unlock_time, lock_time, custom_prompt, sso_config_id, sso_method, class_type, account_api_id, account_db_provider, account_db_name, account_table_name, account_username_column, account_password_column, account_password_algorithm, manual_credential_enabled, restore_original_password_before_sso, restore_original_password_ciphertext, admin_entry_enabled, admin_entry_credentials, class_delete_mapping, paas_v2_plug_flag, paas_v2_answer_type, paas_v2_software_unique, paas_v2_cover, sso_check_state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
            [
                d.title, d.subtitle, d.url, d.category, d.statusText, d.description, d.color, d.customIcon,
                d.logoBackground || 'transparent',
                cardStyleOf(d.cardStyle),
                times.unlockTime,
                times.lockTime,
                d.customPrompt, effectiveSsoConfigId, d.ssoMethod || null, classType, accountDb.apiId, accountDb.provider, accountDb.name, accountDb.table, accountDb.usernameColumn, accountDb.passwordColumn, accountDb.passwordAlgorithm, accountDb.manualCredentialEnabled, accountDb.restoreOriginalPasswordBeforeSso, storedRestoreCiphertext, adminEntry.enabled, adminEntry.encrypted, classDeleteSelection(d), d.paasV2PlugFlag || null, d.ssoMethod === 'paasV2' ? PAAS_V2_ANSWER_TYPE : d.paasV2AnswerType || null, d.paasV2SoftwareUnique || null, d.paasV2Cover || null, stage
            ]
        );
        if (stage) startCardCheck(result.insertId);
        res.json(publicCompetitionMutation(d, {
            ssoCheckState: stage, restoreOriginalPasswordBeforeSso: accountDb.restoreOriginalPasswordBeforeSso,
            id: result.insertId,
            hasRestoreOriginalPasswordCiphertext: Boolean(storedRestoreCiphertext),
            hasAdminEntryPassword: adminEntry.hasPassword
        }));
    } catch (err) {
        console.error('[competitions-create]', err, err?.cause);
        res.status(err.status || 500).json({ error: err?.message || '创建竞赛失败', cause: err?.cause?.message || '' });
    }
});

// ==========================================
// 🔐 更新竞赛 (Admin)
// ==========================================
router.put("/:id", authMiddleware, cardEditorOnly, async (req, res) => {
    const d = req.body;
    try {
        if (!isSuperAdmin(req.user)) {
            await updateAdminCard(req.user, req.params.id, d || {}, cardStyleOf(d?.cardStyle));
            return res.json({ id: Number(req.params.id) });
        }
        await assertEditable([req.params.id]);
        const times = parseAccessWindow(d);
        const accountDb = accountDatabaseSelection(d);
        const restoreCiphertextInput = restorePasswordCiphertextInput(d);
        const [storedRows] = await pool.query(
            'SELECT restore_original_password_ciphertext AS restoreOriginalPasswordCiphertext, admin_entry_credentials AS adminEntryCredentials FROM competitions WHERE id = ? LIMIT 1',
            [req.params.id]
        );
        if (!storedRows.length) return res.status(404).json({ error: '竞赛不存在' });
        const storedRestoreCiphertext = accountDb.restoreOriginalPasswordBeforeSso
            ? (restoreCiphertextInput
                ? restoreCiphertextInput
                : storedRows[0].restoreOriginalPasswordCiphertext || null)
            : null;
        const adminEntry = adminEntrySelection(d, storedRows[0].adminEntryCredentials || '');
        const effectiveSsoConfigId = await persistOfficialCardAddress(d);
        const classType = ['java', 'net', 'marketing', 'commerce', 'managementAccounting',
            'crossBorderCommerce', 'enterpriseManagement'].includes(d.ssoMethod)
            && [1, 2, 3].includes(Number(d.classType)) ? Number(d.classType) : null;
        const id = req.params.id;
        const ssoMethod = d.ssoMethod || null;
        const plugFlag = d.paasV2PlugFlag || null;
        const answerType = ssoMethod === 'paasV2' ? PAAS_V2_ANSWER_TYPE : d.paasV2AnswerType || null;
        const softwareUnique = d.paasV2SoftwareUnique || null;
        // Evaluate against the current binding inside the same batch as the edit.
        const changedPlatform = 'url IS NOT ? OR sso_config_id IS NOT ? OR sso_method IS NOT ? OR class_type IS NOT ?';
        const platformBinding = [d.url, effectiveSsoConfigId, ssoMethod, classType];
        // All agent requests use the same answer mode, including cards saved with an older value.
        const changedTask = `${changedPlatform} OR (sso_method = 'paasV2' AND (
            NULLIF(paas_v2_plug_flag, '') IS NOT ? OR NULLIF(paas_v2_software_unique, '') IS NOT ?))`;
        const taskBinding = [...platformBinding, plugFlag, softwareUnique];
        const clearTaskState = ['user_workflow_status', 'user_agent_task_results', 'user_agent_task_best_scores'].map(table => [
            `DELETE FROM ${table} WHERE competition_id = ? AND EXISTS (SELECT 1 FROM competitions WHERE id = ? AND ${editable} AND (${changedTask}))`,
            [id, id, ...taskBinding]
        ]);
        // Cards that reuse this login follow it to its new platform.
        const followsLogin = `source_competition_id = ? AND (${changedPlatform}) AND EXISTS (SELECT 1 FROM competitions WHERE id = ? AND ${editable})`;
        const following = [id, ...platformBinding, id];
        const follow = ssoMethod && ssoMethod !== 'paasV2' ? [
            ...['user_workflow_status', 'user_platform_account_status'].map(table => [
                `DELETE FROM ${table} WHERE competition_id IN (SELECT id FROM competitions WHERE ${followsLogin})`, following]),
            [`UPDATE competitions SET url = ?, sso_config_id = ?, sso_method = ?, class_type = ? WHERE ${followsLogin}`, [...platformBinding, ...following]]
        ] : [];
        const [updated, status] = (await pool.batch([
            ...follow,
            ...clearTaskState,
            [`DELETE FROM user_platform_account_status WHERE competition_id = ? AND EXISTS (
                SELECT 1 FROM competitions WHERE id = ? AND ${editable} AND (${changedPlatform}))`, [id, id, ...platformBinding]],
            [`UPDATE competitions SET title=?, subtitle=?, url=?, category=?, status_text=?, description=?, color=?, custom_icon=?, logo_background=?, card_style=?, unlock_time=?, lock_time=?, custom_prompt=?, sso_config_id=?, sso_method=?, class_type=?, account_api_id=?, account_db_provider=?, account_db_name=?, account_table_name=?, account_username_column=?, account_password_column=?, account_password_algorithm=?, manual_credential_enabled=?, restore_original_password_before_sso=?, restore_original_password_ciphertext=?, admin_entry_enabled=?, admin_entry_credentials=?, class_delete_mapping=?, paas_v2_plug_flag=?, paas_v2_answer_type=?, paas_v2_software_unique=?, paas_v2_cover=?,
                source_competition_id = CASE WHEN url IS NOT ? OR sso_method IS NOT ? THEN NULL ELSE source_competition_id END WHERE id=? AND ${editable}`, [
                d.title, d.subtitle, d.url, d.category, d.statusText, d.description, d.color, d.customIcon,
                d.logoBackground || 'transparent',
                cardStyleOf(d.cardStyle),
                times.unlockTime,
                times.lockTime,
                d.customPrompt, effectiveSsoConfigId, ssoMethod, classType, accountDb.apiId, accountDb.provider, accountDb.name, accountDb.table, accountDb.usernameColumn, accountDb.passwordColumn, accountDb.passwordAlgorithm, accountDb.manualCredentialEnabled, accountDb.restoreOriginalPasswordBeforeSso, storedRestoreCiphertext, adminEntry.enabled, adminEntry.encrypted, classDeleteSelection(d), plugFlag, answerType, softwareUnique, d.paasV2Cover || null,
                // Another system chosen by a super administrator no longer depends on the reused card.
                d.url, ssoMethod, id
            ]],
            ['SELECT EXISTS (SELECT 1 FROM user_workflow_status WHERE competition_id = ? AND user_id = ?) AS has_executed', [id, req.user.id]]
        ])).slice(-2);
        if (!updated.affectedRows) {
            const [[exists]] = await pool.query('SELECT id FROM competitions WHERE id = ? LIMIT 1', [id]);
            return exists
                ? res.status(409).json({ error: '卡片正在检测或临时班级尚未清理，请完成检测后再操作' })
                : res.status(404).json({ error: '竞赛不存在' });
        }
        res.json(publicCompetitionMutation(d, {
            id,
            has_executed: status.rows[0].has_executed,
            hasRestoreOriginalPasswordCiphertext: Boolean(storedRestoreCiphertext),
            hasAdminEntryPassword: adminEntry.hasPassword
        }));
    } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

// ==========================================
// 🔐 删除竞赛 (Admin)
// ==========================================
router.delete("/:id", authMiddleware, cardEditorOnly, async (req, res) => {
    try {
        if (!isSuperAdmin(req.user)) await assertOwnCard(req.user, req.params.id);
        await assertEditable([req.params.id]);
        const [[competition]] = await pool.query('SELECT id FROM competitions WHERE id = ? LIMIT 1', [req.params.id]);
        if (!competition) return res.status(404).json({ error: '竞赛不存在' });
        const statements = [
            "DELETE FROM user_competition_student_accounts WHERE competition_id = ?",
            "DELETE FROM user_manual_teacher_credentials WHERE competition_id = ?",
            "DELETE FROM user_competition_expert_student_bindings WHERE competition_id = ?",
            "DELETE FROM user_competition_expert_accounts WHERE competition_id = ?",
            "DELETE FROM user_class_removals WHERE competition_id = ?",
            "DELETE FROM competition_expiry_cleanups WHERE competition_id = ?",
            "DELETE FROM platform_class_usage WHERE competition_id = ?",
            "DELETE FROM user_workflow_status WHERE competition_id = ?",
            "DELETE FROM user_platform_account_status WHERE competition_id = ?",
            "DELETE FROM user_permissions WHERE competition_id = ?",
            "DELETE FROM user_competition_time_rules WHERE competition_id = ?",
            "DELETE FROM competitions WHERE id = ?"
        ].map(sql => [sql, [req.params.id]]);
        await pool.batch(statements);
        res.json({ success: true });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

router.post("/batch-delete", authMiddleware, adminOnly, async (req, res) => {
    try {
        const ids = Array.isArray(req.body?.ids)
            ? [...new Set(req.body.ids.map(Number).filter(value => Number.isSafeInteger(value) && value > 0))]
            : [];
        if (!ids.length) return res.status(400).json({ error: '请提供需要删除的卡片编号' });
        await assertEditable(ids);
        const params = [JSON.stringify(ids)];
        const selected = 'IN (SELECT value FROM json_each(?))';
        const results = await pool.batch([
            ...competitionDependentTables.map(table => [`DELETE FROM ${table} WHERE competition_id ${selected}`, params]),
            [`DELETE FROM competitions WHERE id ${selected}`, params],
            ['SELECT changes() AS deleted']
        ]);
        res.json({ success: true, deleted: results.at(-1).rows[0].deleted });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

router.patch("/:id/paas-v2-cover", authMiddleware, adminOnly, async (req, res) => {
    try {
        const cover = typeof req.body?.cover === 'string' ? req.body.cover.trim() : '';
        const [result] = await pool.query('UPDATE competitions SET paas_v2_cover = ? WHERE id = ?', [cover || null, req.params.id]);
        if (!result.affectedRows) return res.status(404).json({ error: '竞赛不存在' });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

export default router;


