import { parseAccessWindow } from '../utils/accessWindow.js';
import express from '../compat/express.js';
import pool from "../config/db.js";
import { adminOnly, authMiddleware, userManagerOnly } from "../middleware/auth.js";
import { getUserAccess, getUsersAccess } from "../utils/accessControl.js";
import {
    assignableRoles, canManageRole, canSeeUser, normalizeRole, ROLES
} from "../utils/roleAccess.js";
import { canSeeUserInClass, getActorWithClass, GROUP_OWNER_SQL, isClassInAdminGroup } from "../utils/classAccess.js";
import {
    ADMIN_RESET_DEFAULT_PASSWORD, PASSWORD_CHANGE_GRACE_DAYS, PASSWORD_ENFORCEMENT_CONFIG_KEY, PASSWORD_ENFORCEMENT_SQL,
    hashPassword, passwordChangeDeadline
} from "../utils/password.js";
import { CONTENT_TYPES } from '../utils/contentRevision.js';
import { extractGeoFromRequest } from '../utils/geolocation.js';
import { normalizeAvatarDataUrl, readUserProfile } from '../utils/userProfile.js';
import { queueDeletedUserAttachments } from '../utils/privateAttachments.js';
import { leaveClass, queueAccountClassDeletions, startAccountClassDeletions } from '../services/accountClassCleanup.js';
import { requestBindingCode, bindVerifiedEmail } from '../services/emailBinding.js';
import { isValidEmail } from '../services/emailService.js';
import { normalizeUsername, usernameSpellings } from '../utils/username.js';
import { accountStillHasRole, classesExist, classGuardError, runGuardedBatch, teacherClassesEmpty } from '../utils/classGuards.js';

const router = express.Router();
const RESET_REVOKE_DELAYS_MS = Object.freeze({ immediate: 0, '1d': 24 * 60 * 60 * 1000, '7d': 7 * 24 * 60 * 60 * 1000 });

router.patch('/me/profile', authMiddleware, async (req, res) => {
    if (!Object.hasOwn(req.body || {}, 'avatarDataUrl')) {
        return res.status(400).json({ error: '请选择需要保存的个人头像' });
    }
    let avatarDataUrl;
    try { avatarDataUrl = normalizeAvatarDataUrl(req.body.avatarDataUrl); }
    catch (error) { return res.status(400).json({ error: error.message }); }
    try {
        await pool.query('UPDATE users SET avatar_data_url = ? WHERE id = ?', [avatarDataUrl, req.user.id]);
        res.setHeader('Cache-Control', 'no-store');
        return res.json({ user: await readUserProfile(req.user.id) });
    } catch (error) {
        console.error('Profile update failed:', error.message);
        return res.status(500).json({ error: '个人资料保存失败，请稍后重试' });
    }
});

function emailEndpoint(handler) {
    return async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            return res.json(await handler(req));
        } catch (error) {
            if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: '该邮箱已被其他账号使用' });
            if (error.status) return res.status(error.status).json({ error: error.message });
            console.error('Account email update failed:', error.message);
            return res.status(500).json({ error: '邮箱操作失败，请稍后重试' });
        }
    };
}

router.post('/me/email/code', authMiddleware, emailEndpoint(req => requestBindingCode(req.user, req.body?.email)));
router.patch('/me/email', authMiddleware, emailEndpoint(async req => {
    await bindVerifiedEmail(req.user, req.body);
    return { user: await readUserProfile(req.user.id) };
}));

router.post('/:id/email-correction', authMiddleware, userManagerOnly, emailEndpoint(async req => {
    const admin = req.user;
    if (![ROLES.ADMIN, ROLES.SUPER_ADMIN].includes(admin.role)) throw httpError('需要管理员权限', 403);
    const target = await getManagedTarget(admin, req.params.id);
    const address = req.body?.expectedEmail;
    if (typeof address !== 'string' || !address.trim()) throw httpError('请确认当前绑定邮箱');
    const correctionId = crypto.randomUUID();
    const now = new Date();
    // Recheck the actor, target, group and address inside the same transaction
    // as the audit entry, code invalidation and address removal.
    const [audit] = await pool.batch([
        [`INSERT INTO account_email_corrections (id, actor_id, user_id, previous_email)
          SELECT ?, actor.id, u.id, u.email FROM users u JOIN users actor ON actor.id = ?
          WHERE u.id = ? AND u.email = ? AND actor.is_disabled = 0 AND actor.id <> u.id AND
          ((actor.role = 'super_admin' AND u.role <> 'super_admin') OR
           (actor.role = 'admin' AND u.role IN ('teacher','student','user') AND ${GROUP_OWNER_SQL} = actor.id))`,
        [correctionId, admin.id, target.id, address]],
        [`UPDATE users SET email = NULL, session_revoke_at = ?, session_revoke_before = ?
          WHERE id = ? AND EXISTS (SELECT 1 FROM account_email_corrections WHERE id = ?)`,
        [now, now, target.id, correctionId]],
        [`DELETE FROM login_verification_codes WHERE user_id = ?
          AND EXISTS (SELECT 1 FROM account_email_corrections WHERE id = ?)`, [target.id, correctionId]]
    ]);
    if (!audit.affectedRows) throw httpError('账号权限或邮箱已更改，请刷新后重试', 409);
    return { success: true, correctionId };
}));

// ==========================================
// 🟢 获取所有用户 (排序优化版)
// ==========================================
async function getManagedTarget(actor, targetId, { allowSelf = false } = {}) {
    const [rows] = await pool.query(`SELECT u.id, u.username, u.role, u.class_id, ${GROUP_OWNER_SQL} AS group_owner_id
        FROM users u WHERE u.id = ?`, [targetId]);
    if (!rows.length) {
        const error = new Error("用户不存在");
        error.status = 404;
        throw error;
    }
    const target = { ...rows[0], role: normalizeRole(rows[0].role) };
    if (allowSelf && Number(actor.id) === Number(target.id)) return target;
    assertManagedTarget(await getActorWithClass(actor), target);
    return target;
}

function assertManagedTarget(actor, target) {
    if (!actor) throw httpError('当前账号不存在', 403);
    if (Number(actor.id) === Number(target.id)) throw httpError('不能对自己的账号执行该操作');
    if (!canManageRole(actor.role, target.role)) throw httpError('不能管理同级或更高级别的账号', 403);
    if (!canSeeUserInClass(actor, target)) {
        throw httpError(actor.role === ROLES.ADMIN ? '只能管理你创建的教师及其学生' : '不能查看或管理其他班级的学生', 403);
    }
}

const MAX_USER_BATCH_SIZE = 200;
// Pass large lists as one JSON parameter so D1's 100 bound-parameter limit
// never depends on how many users or competitions an administrator selected.
const jsonList = values => JSON.stringify([...values]);
// D1 limits each individual prepared statement to 100 bound parameters.
const MAX_D1_BOUND_PARAMETERS = 100;
const USER_PAGE_SIZE_DEFAULT = 50;
const USER_PAGE_SIZE_MAX = 200;

function userPageParams(query) {
    const pageSize = Math.min(Math.max(Number(query?.pageSize) || USER_PAGE_SIZE_DEFAULT, 1), USER_PAGE_SIZE_MAX);
    const page = Math.max(Number(query?.page) || 1, 1);
    return { page, pageSize, offset: (page - 1) * pageSize };
}

// Teachers and students whose group belongs to administrator `?`.
const IN_ADMIN_GROUP_SQL = "(u.role IN ('teacher', 'student', 'user') AND u.class_id IN (SELECT id FROM classes WHERE created_by = ?))";
// Teachers and students not in any administrator's group.
const DIRECT_GROUP_SQL = `(u.role IN ('teacher', 'student', 'user') AND NOT EXISTS (
    SELECT 1 FROM classes owner_class JOIN users owner ON owner.id = owner_class.created_by
    WHERE owner_class.id = u.class_id AND owner.role = 'admin') AND NOT EXISTS (
    SELECT 1 FROM classes custom_class WHERE custom_class.id = u.class_id AND custom_class.group_id IS NOT NULL))`;
// Teachers and students in standalone group `?` (a group not tied to any administrator account).
const IN_CUSTOM_GROUP_SQL = "(u.role IN ('teacher', 'student', 'user') AND u.class_id IN (SELECT id FROM classes WHERE group_id = ?))";

/** Standalone group references look like "g12"; anything else is not one. */
function customGroupRef(value) {
    return typeof value === 'string' && /^g[1-9]\d{0,9}$/.test(value) ? Number(value.slice(1)) : null;
}

/**
 * Who `actor` sees in user management. A teacher sees its students, an
 * administrator its own group, and a super administrator everyone, or one
 * group when `group` is 'direct' or an administrator id.
 */
function userVisibility(actor, group) {
    if (actor.role === ROLES.TEACHER) {
        return { sql: "(u.id = ? OR (u.role IN ('student', 'user') AND u.class_id = ?))", params: [actor.id, actor.class_id] };
    }
    if (actor.role === ROLES.ADMIN) {
        return { sql: `(u.id = ? OR ${IN_ADMIN_GROUP_SQL})`, params: [actor.id, actor.id] };
    }
    if (group === 'direct') return { sql: DIRECT_GROUP_SQL, params: [] };
    if (typeof group === 'string' && group.startsWith('g')) {
        const customId = customGroupRef(group);
        if (!customId) throw httpError('用户组参数无效');
        return { sql: IN_CUSTOM_GROUP_SQL, params: [customId] };
    }
    const adminId = Number(group);
    if (group !== undefined && group !== '' && group !== 'all') {
        if (!Number.isSafeInteger(adminId) || adminId < 1) throw httpError('用户组参数无效');
        return { sql: `((u.id = ? AND u.role = 'admin') OR ${IN_ADMIN_GROUP_SQL})`, params: [adminId, adminId] };
    }
    return { sql: '(u.id = ? OR u.role NOT IN (?))', params: [actor.id, [ROLES.SUPER_ADMIN]] };
}

function userSearch(search) {
    const keyword = String(search || '').trim();
    if (!keyword) return { sql: '1', params: [] };
    const pattern = `%${keyword.toLowerCase()}%`;
    return {
        sql: '(lower(u.username) LIKE ? OR lower(u.email) LIKE ? OR lower(u.last_ip) LIKE ?)',
        params: [pattern, pattern, pattern]
    };
}

function httpError(message, status = 400) {
    const error = new Error(message);
    error.status = status;
    return error;
}

// Every role below super administrator uses a competition whitelist.
const WHITELISTED_ROLES = [ROLES.ADMIN, ROLES.TEACHER, ROLES.STUDENT];

/**
 * A super administrator grants from the whole catalog. Anyone else (an
 * administrator granting teachers, a teacher granting students) can only pass
 * on cards they hold, within their own open window.
 */
function isLimitedGrantor(actor) {
    return normalizeRole(actor.role) !== ROLES.SUPER_ADMIN;
}

function grantorLabel(actor) {
    return normalizeRole(actor.role) === ROLES.TEACHER ? '教师' : '管理员';
}

function assertWithinGrantorWindow(actor, grantorAccess, competitionId, unlockTime, lockTime) {
    const parent = grantorAccess.timeRules[String(competitionId)] || {};
    const parentStart = parent.unlockTime ? new Date(parent.unlockTime).getTime() : null;
    const parentEnd = parent.lockTime ? new Date(parent.lockTime).getTime() : null;
    if ((parentStart && (!unlockTime || unlockTime.getTime() < parentStart))
        || (parentEnd && (!lockTime || lockTime.getTime() > parentEnd))) {
        throw httpError(`开放时间不能超出${grantorLabel(actor)}本人可用时间`, 403);
    }
}

function userIdChunks(ids) {
    const chunks = [];
    for (let index = 0; index < ids.length; index += MAX_D1_BOUND_PARAMETERS) {
        chunks.push(ids.slice(index, index + MAX_D1_BOUND_PARAMETERS));
    }
    return chunks;
}

// teacherIds: deleted teachers whose classes go with them; the batch aborts if
// a student joined one of those classes after the check before it.
async function deleteUsersAtomically(statements, teacherIds = []) {
    const results = await runGuardedBatch(pool, [
        ...(teacherIds.length ? [teacherClassesEmpty(teacherIds)] : []),
        ...statements,
        [`INSERT INTO content_revisions (content_type, revision, updated_at)
          VALUES (?, 1, CURRENT_TIMESTAMP)
          ON CONFLICT(content_type) DO UPDATE SET revision = revision + 1, updated_at = CURRENT_TIMESTAMP`,
        [CONTENT_TYPES.gifts]],
        ['SELECT revision FROM content_revisions WHERE content_type = ?', [CONTENT_TYPES.gifts]]
    ]);
    return Number(results.at(-1)?.rows?.[0]?.revision || 0);
}

async function createUsersBatch(actorUser, inputUsers) {
    if (!Array.isArray(inputUsers) || !inputUsers.length) throw httpError('用户数据不能为空');
    if (inputUsers.length > MAX_USER_BATCH_SIZE) throw httpError(`一次最多创建 ${MAX_USER_BATCH_SIZE} 个账号`);

    const actor = await getActorWithClass(actorUser);
    const allowedRoles = new Set(assignableRoles(actor.role));
    const names = new Set();
    const identifiers = new Set();
    const normalizedUsers = inputUsers.map((item, index) => {
        const normalizedUsername = normalizeUsername(item?.username);
        const role = normalizeRole(item?.role);
        if (!normalizedUsername || normalizedUsername.length > 64 || typeof item?.password !== 'string' || item.password.length < 6 || item.password.length > 128) {
            throw httpError(`第 ${index + 1} 个账号的用户名或密码无效`);
        }
        if (!allowedRoles.has(role)) throw httpError(`不能创建第 ${index + 1} 个账号的角色`, 403);
        const email = String(item?.email || '').trim().toLowerCase() || null;
        if (email && (!isValidEmail(email) || email.length > 254)) throw httpError(`第 ${index + 1} 个账号的邮箱无效`);
        // Use SQLite NOCASE semantics, preserving non-ASCII usernames.
        const loginKeys = new Set([normalizedUsername, ...(email ? [email] : [])]
            .map(value => value.replace(/[A-Z]/g, char => char.toLowerCase())));
        for (const key of loginKeys) {
            if (identifiers.has(key)) throw httpError(`第 ${index + 1} 个账号的用户名或邮箱与本批其他账号重复`, 409);
            identifiers.add(key);
        }
        const hasPermissions = Object.hasOwn(item, 'permissions');
        const hasTimeRules = Object.hasOwn(item, 'timeRules');
        if ((hasPermissions || hasTimeRules) && !WHITELISTED_ROLES.includes(role)) {
            throw httpError('超级管理员账号拥有全部竞赛访问权限');
        }
        let permissions = null;
        if (hasPermissions) {
            if (!Array.isArray(item.permissions)) throw httpError(`第 ${index + 1} 个账号的权限列表格式无效`);
            permissions = item.permissions.map(Number);
            if (permissions.some(id => !Number.isInteger(id) || id < 1)) {
                throw httpError(`第 ${index + 1} 个账号的权限列表格式无效`);
            }
            permissions = [...new Set(permissions)];
        }
        if (hasTimeRules && (!item.timeRules || typeof item.timeRules !== 'object' || Array.isArray(item.timeRules))) {
            throw httpError(`第 ${index + 1} 个账号的时间规则格式无效`);
        }
        // The super administrator may place new teachers straight into an administrator's group.
        let groupOwnerId = null;
        let customGroupId = null;
        if (Object.hasOwn(item, 'groupOwnerId') && item.groupOwnerId !== null && item.groupOwnerId !== 'direct') {
            if (actor.role !== ROLES.SUPER_ADMIN) throw httpError('只有超级管理员可以指定用户组', 403);
            if (role !== ROLES.TEACHER) throw httpError(`第 ${index + 1} 个账号不是教师，不能指定用户组`);
            customGroupId = customGroupRef(item.groupOwnerId);
            if (!customGroupId) {
                groupOwnerId = Number(item.groupOwnerId);
                if (!Number.isSafeInteger(groupOwnerId) || groupOwnerId < 1) throw httpError(`第 ${index + 1} 个账号的用户组无效`);
            }
        }
        names.add(normalizedUsername);
        return {
            groupOwnerId,
            customGroupId,
            username: normalizedUsername,
            email,
            password: item.password,
            role,
            permissions,
            timeRules: hasTimeRules ? item.timeRules : null,
            hasAccessInput: hasPermissions || hasTimeRules,
            classId: role === ROLES.STUDENT
                ? actor.role === ROLES.TEACHER ? Number(actor.class_id) : Number(item.classId)
                : null
        };
    });

    const [existing] = await pool.query(`WITH ids AS (SELECT value FROM json_each(?))
        SELECT username FROM users WHERE username COLLATE NOCASE IN ids OR email COLLATE NOCASE IN ids`,
    // Also an older account stored under the full-width spelling of a new name.
    [jsonList([...identifiers, ...normalizedUsers.flatMap(item => usernameSpellings(item.username))])]);
    if (existing.length) throw httpError(`用户已存在：${existing.map(item => item.username).join('、')}`, 409);
    const groupOwnerIds = [...new Set(normalizedUsers.map(item => item.groupOwnerId).filter(Boolean))];
    if (groupOwnerIds.length) {
        const [owners] = await pool.query("SELECT id FROM users WHERE role = 'admin' AND id IN (SELECT value FROM json_each(?))", [jsonList(groupOwnerIds)]);
        if (owners.length !== groupOwnerIds.length) throw httpError('所选用户组的管理员不存在', 404);
    }

    const customGroupIds = [...new Set(normalizedUsers.map(item => item.customGroupId).filter(Boolean))];
    if (customGroupIds.length) {
        const [groups] = await pool.query('SELECT id FROM user_groups WHERE id IN (SELECT value FROM json_each(?))', [jsonList(customGroupIds)]);
        if (groups.length !== customGroupIds.length) throw httpError('所选用户组不存在', 404);
    }

    const studentClassIds = [...new Set(normalizedUsers.map(item => item.classId).filter(id => Number.isInteger(id) && id > 0))];
    if (normalizedUsers.some(item => item.role === ROLES.STUDENT && (!Number.isInteger(item.classId) || item.classId < 1))) {
        throw httpError('创建学生账号时必须选择所属班级');
    }
    const [classRows] = studentClassIds.length
        ? await pool.query('SELECT id, created_by FROM classes WHERE id IN (SELECT value FROM json_each(?))', [jsonList(studentClassIds)])
        : [[]];
    const validClassIds = new Set(classRows.map(item => Number(item.id)));
    const missingClassId = normalizedUsers.find(item => item.role === ROLES.STUDENT && !validClassIds.has(item.classId));
    if (missingClassId) throw httpError('所选班级不存在');
    if (actor.role === ROLES.ADMIN && classRows.some(item => Number(item.created_by) !== Number(actor.id))) {
        throw httpError('只能把学生放进你创建的教师班级', 403);
    }

    const [inheritedAccess, [competitionRows]] = await Promise.all([
        getUserAccess(actor.id), pool.query('SELECT id FROM competitions')
    ]);
    const availableIds = new Set(competitionRows.map(item => Number(item.id)));
    const limitedGrantor = isLimitedGrantor(actor);
    const grantorPermissions = inheritedAccess.configured ? inheritedAccess.permissions : [];
    const defaultTimeRules = limitedGrantor ? inheritedAccess.timeRules || {} : {};
    for (const item of normalizedUsers) {
        if (!WHITELISTED_ROLES.includes(item.role)) continue;
        // Omission retains the legacy inheritance contract: a limited grantor
        // passes on what it holds, and a super administrator's new teachers and
        // students see every card. New administrators start with no cards. An
        // explicit empty list is a configured empty whitelist, never inheritance.
        const defaultPermissions = limitedGrantor ? grantorPermissions
            : item.role === ROLES.ADMIN ? [] : [...availableIds];
        item.permissions = item.permissions ?? defaultPermissions;
        if (item.permissions.some(id => !availableIds.has(id))) throw httpError('权限列表包含不存在的竞赛');
        if (limitedGrantor && item.hasAccessInput && !inheritedAccess.configured) {
            throw httpError(`${grantorLabel(actor)}账号尚未配置竞赛权限，不能向下授权`, 403);
        }
        if (limitedGrantor && item.permissions.some(id => !grantorPermissions.includes(id))) {
            throw httpError(`不能授予${grantorLabel(actor)}本人没有的竞赛权限`, 403);
        }
        const inputRules = item.timeRules ?? defaultTimeRules;
        const normalizedRules = {};
        for (const competitionId of item.permissions) {
            const rule = inputRules[String(competitionId)] || {};
            if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
                throw httpError(`竞赛 ${competitionId} 的时间规则格式无效`);
            }
            const { unlockTime, lockTime } = parseAccessWindow(rule, { stored: item.timeRules == null });
            if (limitedGrantor) assertWithinGrantorWindow(actor, inheritedAccess, competitionId, unlockTime, lockTime);
            if (unlockTime || lockTime) normalizedRules[String(competitionId)] = { unlockTime, lockTime };
        }
        item.timeRules = normalizedRules;
    }
    const passwordHashes = await Promise.all(normalizedUsers.map(item => hashPassword(item.password)));
    const changeDeadline = passwordChangeDeadline();
    // The classes checked above must still exist when the accounts are written.
    const statements = studentClassIds.length ? [classesExist(studentClassIds)] : [];
    normalizedUsers.forEach((item, index) => {
        // The creator knows the initial password, so the new owner is reminded
        // to replace it and is locked once the grace period ends, like a reset.
        statements.push([
            `INSERT INTO users (username, email, password_hash, role, class_id,
                                password_change_recommended, password_change_deadline, created_at)
             VALUES (?, ?, ?, ?, ?, 1, ?, CURRENT_TIMESTAMP)`,
            [item.username, item.email, passwordHashes[index], item.role, item.classId, changeDeadline]
        ]);
        if (item.role === ROLES.TEACHER) {
            statements.push([
                `INSERT INTO classes (name, teacher_user_id, created_by, group_id)
                 VALUES (?, (SELECT id FROM users WHERE username = ?), ?, ?)`,
                [item.username, item.username, item.groupOwnerId ?? actor.id, item.customGroupId]
            ]);
            statements.push([
                `UPDATE users SET class_id = (
                    SELECT id FROM classes WHERE teacher_user_id = (SELECT id FROM users WHERE username = ?)
                 ) WHERE username = ?`,
                [item.username, item.username]
            ]);
        }
        if (WHITELISTED_ROLES.includes(item.role)) {
            statements.push([
                `INSERT INTO user_access_policies (user_id, configured, updated_at)
                 VALUES ((SELECT id FROM users WHERE username = ?), 1, CURRENT_TIMESTAMP)
                 ON CONFLICT(user_id) DO UPDATE SET configured = 1, updated_at = CURRENT_TIMESTAMP`,
                [item.username]
            ]);
            for (const competitionId of item.permissions) {
                statements.push([
                    `INSERT OR IGNORE INTO user_permissions (user_id, competition_id)
                     VALUES ((SELECT id FROM users WHERE username = ?), ?)`,
                    [item.username, competitionId]
                ]);
                const rule = item.timeRules[String(competitionId)] || {};
                if (rule.unlockTime || rule.lockTime) {
                    statements.push([
                        `INSERT INTO user_competition_time_rules
                            (user_id, competition_id, unlock_time, lock_time)
                          VALUES ((SELECT id FROM users WHERE username = ?), ?, ?, ?)`,
                        [item.username, competitionId, rule.unlockTime || null, rule.lockTime || null]
                    ]);
                }
            }
        }
    });
    // D1 batch is transactional. Keep account, class and selected access rules
    // in one transaction so a later failure cannot leave over-permitted users.
    await runGuardedBatch(pool, statements);
    const [createdRows] = await pool.query(
        `SELECT u.id, u.username, u.email, u.role, u.class_id AS classId, c.name AS className
         FROM users u LEFT JOIN classes c ON c.id = u.class_id WHERE u.username IN (SELECT value FROM json_each(?))`,
        [jsonList(names)]
    );
    const createdByName = new Map(createdRows.map(item => [item.username, item]));
    return normalizedUsers.map(item => ({
        ...(createdByName.get(item.username) || {}),
        username: item.username,
        email: item.email,
        role: item.role
    }));
}

const USER_LIST_FIELDS = `u.id, u.username, u.email, u.role, u.is_disabled, u.created_at,
    strftime('%Y-%m-%dT%H:%M:%fZ', u.last_login_at) AS last_login_time,
    strftime('%Y-%m-%dT%H:%M:%fZ', COALESCE(u.last_seen_at, u.last_login_at)) AS last_active_time,
    u.last_ip AS last_login_ip, u.last_latitude, u.last_longitude, u.last_city, u.last_country_code,
    u.last_region, u.last_timezone, u.last_organization, u.user_agent, u.screen_resolution,
    u.device_info, u.class_id, c.name AS class_name, c.teacher_user_id AS class_teacher_id,
    c.created_by AS group_owner_id, c.group_id AS custom_group_id,
    (SELECT g.name FROM user_groups g WHERE g.id = c.group_id) AS custom_group_name,
    (SELECT owner.username FROM users owner WHERE owner.id = c.created_by AND owner.role = 'admin') AS group_owner_name,
    (SELECT owner.group_name FROM users owner WHERE owner.id = c.created_by AND owner.role = 'admin') AS admin_group_name`;
const USER_LIST_FROM = 'FROM users u LEFT JOIN classes c ON c.id = u.class_id';
const USER_ACTIVITY_ORDER = 'COALESCE(u.last_seen_at, u.last_login_at) DESC, u.id DESC';

// Resolve class ownership over the entire visible directory before paging the roots.
// A missing class or inaccessible owner leaves the student visible as an independent row.
async function readUserGroups(visibility, search, { pageSize, offset }, actor) {
    const groups = `WITH visible AS (
            SELECT u.id, u.role, u.class_id, CASE WHEN ${search.sql} THEN 1 ELSE 0 END AS matched,
                   CASE WHEN u.is_disabled THEN 1 ELSE 0 END AS disabled,
                   -- Same rule as the row's status dot: active in the last 5 minutes and not disabled.
                   CASE WHEN NOT u.is_disabled AND julianday(COALESCE(u.last_seen_at, u.last_login_at)) >= julianday('now') - 5.0 / 1440 THEN 1 ELSE 0 END AS online
            FROM users u WHERE ${visibility.sql}
        ), members AS (
            SELECT account.id, COALESCE(teacher.id, account.id) AS rootId, account.matched, account.disabled, account.online
            FROM visible account
            LEFT JOIN classes owned ON owned.id = account.class_id AND account.role IN ('student', 'user')
            LEFT JOIN visible teacher ON teacher.id = owned.teacher_user_id AND teacher.role = 'teacher'
        ), groups AS (
            SELECT rootId, COUNT(*) - 1 AS studentCount, SUM(matched) AS matches,
                   SUM(CASE WHEN id <> rootId THEN matched ELSE 0 END) AS matchingStudentCount,
                   SUM(CASE WHEN id <> rootId THEN online ELSE 0 END) AS onlineStudentCount,
                   SUM(CASE WHEN id <> rootId THEN disabled ELSE 0 END) AS disabledStudentCount
            FROM members GROUP BY rootId HAVING SUM(matched) > 0
        )`;
    const params = [...search.params, ...visibility.params];
    // The actor is a root. Their matching students remain selectable even when
    // the actor's own account also matches the search.
    const [counts, rows] = await pool.batch([
        [`${groups} SELECT COUNT(*) AS rootCount, COALESCE(SUM(matches), 0) AS total,
                   COALESCE(SUM(CASE WHEN rootId = ? THEN matchingStudentCount ELSE matches END), 0) AS selectableTotal
         FROM groups`, [...params, actor.id]],
        [`${groups} SELECT ${USER_LIST_FIELDS}, g.studentCount, g.matchingStudentCount,
                   g.onlineStudentCount, g.disabledStudentCount,
                   g.matches - g.matchingStudentCount AS selfMatched
         ${USER_LIST_FROM} JOIN groups g ON g.rootId = u.id
         ORDER BY CASE u.role WHEN 'super_admin' THEN 0 WHEN 'admin' THEN 1 WHEN 'teacher' THEN 2 ELSE 3 END,
                  ${USER_ACTIVITY_ORDER} LIMIT ? OFFSET ?`, [...params, pageSize, offset]]
    ]);
    return { users: rows.rows, ...counts.rows[0] };
}

async function readUserPage(visibility, search, { pageSize, offset }, query, actor) {
    const conditions = [visibility.sql, search.sql];
    const params = [...visibility.params, ...search.params];
    if (query.teacherId !== undefined) {
        const teacherId = Number(query.teacherId);
        if (!Number.isSafeInteger(teacherId) || teacherId <= 0) throw httpError('无效的教师账号');
        if (actor.role === ROLES.TEACHER && teacherId !== Number(actor.id)) throw httpError('不能查看其他教师的学生', 403);
        conditions.push("u.role IN ('student', 'user') AND c.teacher_user_id = ?");
        params.push(teacherId);
    }
    // The filtered directory and the lightweight select-all request must page
    // through exactly the same manageable accounts in the same order.
    const selecting = query.view === 'selection' || query.view === 'filtered';
    const lightweight = query.view === 'selection' || query.view === 'candidates';
    if (selecting || lightweight) {
        conditions.push('u.id <> ?');
        params.push(actor.id);
    }
    if (selecting && query.status) {
        if (!['enabled', 'disabled'].includes(query.status)) throw httpError('无效的账号状态筛选');
        conditions.push('u.is_disabled = ?');
        params.push(query.status === 'disabled' ? 1 : 0);
    }
    if (query.role !== undefined && query.role !== '') {
        // A comma-separated list of roles; legacy 'user' accounts count as students.
        const requested = String(query.role).split(',');
        if (!requested.every(role => role === 'user' || Object.values(ROLES).includes(role))) throw httpError('无效的身份筛选');
        const roles = requested.map(normalizeRole);
        const stored = [...new Set(roles.flatMap(role => role === ROLES.STUDENT ? [role, 'user'] : [role]))];
        conditions.push(`u.role IN (SELECT value FROM json_each(?))`);
        params.push(jsonList(stored));
    }
    const from = `${USER_LIST_FROM} WHERE ${conditions.join(' AND ')}`;
    const fields = lightweight
        ? 'u.id, u.username, u.email, u.role, u.is_disabled, u.class_id, c.name AS class_name, c.created_by AS group_owner_id, c.group_id AS custom_group_id' +
            (selecting ? ', c.teacher_user_id AS teacherId' : '')
        : USER_LIST_FIELDS;
    // Activity can change between pages while an operator selects a large group.
    const order = selecting ? 'u.id DESC' : USER_ACTIVITY_ORDER;
    const [counts, rows] = await pool.batch([
        [`SELECT COUNT(*) AS total ${from}`, params],
        [`SELECT ${fields} ${from} ORDER BY ${order} LIMIT ? OFFSET ?`, [...params, pageSize, offset]]
    ]);
    return { users: rows.rows, total: counts.rows[0].total, rootCount: counts.rows[0].total };
}

router.get("/", authMiddleware, userManagerOnly, async (req, res) => {
    try {
        const actor = await getActorWithClass(req.user);
        const pagination = userPageParams(req.query);
        const visibility = userVisibility(actor, req.query.group);
        const search = userSearch(req.query.search);
        const { users, total, rootCount, selectableTotal } = req.query.view === 'hierarchy'
            ? await readUserGroups(visibility, search, pagination, actor)
            : await readUserPage(visibility, search, pagination, req.query, actor);

        const visibleUsers = users
            .map(user => ({ ...user, role: normalizeRole(user.role) }))
            .filter(user => canSeeUser(actor, user) && canSeeUserInClass(actor, user));

        if (!['candidates', 'selection'].includes(req.query.view)) {
            await attachUserListDetails(visibleUsers);
        }

        res.json({
            users: visibleUsers,
            total,
            selectableTotal,
            page: pagination.page,
            pageSize: pagination.pageSize,
            totalPages: Math.max(1, Math.ceil(rootCount / pagination.pageSize))
        });
    } catch (err) {
        if (!err.status) console.error(err);
        res.status(err.status || 500).json({ error: err.message });
    }
});

async function attachUserListDetails(visibleUsers) {
    const accessByUser = await getUsersAccess(visibleUsers.map(user => user.id));
    for (const user of visibleUsers) {
        if (typeof user.device_info === 'string') {
            try { user.device_info = JSON.parse(user.device_info); } catch { user.device_info = null; }
        }
        if (!user.device_info && user.user_agent) {
            user.device_info = {
                userAgent: user.user_agent,
                screenResolution: user.screen_resolution
            };
        }

        const access = accessByUser.get(Number(user.id)) || { configured: false, permissions: [], timeRules: {} };
        user.permissions = access.permissions;
        user.timeRules = access.timeRules;
        user.permissionsConfigured = access.configured;
    }
}

router.get("/classes", authMiddleware, userManagerOnly, async (req, res) => {
    try {
        const actor = await getActorWithClass(req.user);
        const params = [];
        let where = '';
        if (actor.role === ROLES.TEACHER) {
            where = 'WHERE c.teacher_user_id = ?';
            params.push(actor.id);
        } else if (actor.role === ROLES.ADMIN) {
            // An administrator only places students into its own group's classes.
            where = 'WHERE c.created_by = ?';
            params.push(actor.id);
        }
        const [classes] = await pool.query(
            `SELECT c.id, c.name, c.teacher_user_id AS teacherUserId, c.created_by AS groupOwnerId, c.group_id AS groupId,
                    u.username AS teacherUsername, COUNT(s.id) AS studentCount
             FROM classes c
             JOIN users u ON u.id = c.teacher_user_id
             LEFT JOIN users s ON s.class_id = c.id AND s.role IN ('student', 'user')
             ${where}
             GROUP BY c.id, c.name, c.teacher_user_id, c.created_by, c.group_id, u.username
             ORDER BY c.name`,
            params
        );
        res.json(classes.map(item => ({ ...item, studentCount: Number(item.studentCount) })));
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Groups shown in user management: one per administrator plus accounts
// directly under the super administrator. An administrator only gets its own.
router.get('/groups', authMiddleware, userManagerOnly, async (req, res) => {
    try {
        const actor = await getActorWithClass(req.user);
        if (actor.role === ROLES.TEACHER) throw httpError('教师账号没有用户组', 403);
        const superAdmin = actor.role === ROLES.SUPER_ADMIN;
        const counts = `SUM(CASE WHEN u.role = 'teacher' THEN 1 ELSE 0 END) AS teacherCount,
                        SUM(CASE WHEN u.role IN ('student', 'user') THEN 1 ELSE 0 END) AS studentCount`;
        const [[admins], [owned], [direct], [customGroups], [customCounts]] = await Promise.all([
            pool.query(`SELECT id, username, email, is_disabled, group_name FROM users WHERE role = 'admin' ${superAdmin ? '' : 'AND id = ?'}
                        ORDER BY username COLLATE NOCASE, id`, superAdmin ? [] : [actor.id]),
            pool.query(`SELECT owner_class.created_by AS ownerId, ${counts}
                        FROM users u JOIN classes owner_class ON owner_class.id = u.class_id
                        WHERE u.role IN ('teacher', 'student', 'user') GROUP BY owner_class.created_by`),
            superAdmin ? pool.query(`SELECT ${counts} FROM users u WHERE ${DIRECT_GROUP_SQL}`) : Promise.resolve([[]]),
            superAdmin ? pool.query('SELECT id, name FROM user_groups ORDER BY name COLLATE NOCASE, id') : Promise.resolve([[]]),
            superAdmin ? pool.query(`SELECT owner_class.group_id AS groupId, ${counts}
                        FROM users u JOIN classes owner_class ON owner_class.id = u.class_id
                        WHERE u.role IN ('teacher', 'student', 'user') AND owner_class.group_id IS NOT NULL
                        GROUP BY owner_class.group_id`) : Promise.resolve([[]])
        ]);
        const byCustom = new Map(customCounts.map(row => [Number(row.groupId), row]));
        const byOwner = new Map(owned.map(row => [Number(row.ownerId), row]));
        const groups = admins.map(admin => ({
            id: Number(admin.id), username: admin.username, name: admin.group_name || null, email: admin.email, isDisabled: Boolean(admin.is_disabled),
            teacherCount: Number(byOwner.get(Number(admin.id))?.teacherCount || 0),
            studentCount: Number(byOwner.get(Number(admin.id))?.studentCount || 0)
        }));
        if (superAdmin) {
            groups.unshift({
                id: 'direct', username: null,
                teacherCount: Number(direct[0]?.teacherCount || 0), studentCount: Number(direct[0]?.studentCount || 0)
            });
            for (const group of customGroups) {
                groups.push({
                    id: `g${group.id}`, kind: 'custom', name: group.name, username: null,
                    teacherCount: Number(byCustom.get(Number(group.id))?.teacherCount || 0),
                    studentCount: Number(byCustom.get(Number(group.id))?.studentCount || 0)
                });
            }
        }
        res.setHeader('Cache-Control', 'no-store');
        res.json({ groups });
    } catch (err) {
        if (!err.status) console.error(err);
        res.status(err.status || 500).json({ error: err.message || '读取用户组失败' });
    }
});

// Create a standalone group (super administrator only). It needs no administrator account.
router.post('/groups', authMiddleware, adminOnly, async (req, res) => {
    try {
        const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        if (!name) throw httpError('请输入用户组名称');
        if (name.length > 30) throw httpError('用户组名称不能超过 30 个字符');
        if (await groupNameTaken(name)) throw httpError('已存在同名用户组', 409);
        let insertedId;
        try {
            await pool.query('INSERT INTO user_groups (name, created_by) VALUES (?, ?)', [name, req.user.id]);
            [[{ id: insertedId }]] = await pool.query('SELECT id FROM user_groups WHERE name = ? LIMIT 1', [name]);
        } catch (error) {
            if (/UNIQUE/i.test(error.message || '')) throw httpError('已存在同名用户组', 409);
            throw error;
        }
        res.status(201).json({ success: true, group: { id: `g${insertedId}`, kind: 'custom', name, teacherCount: 0, studentCount: 0 } });
    } catch (err) {
        if (!err.status) console.error(err);
        res.status(err.status || 500).json({ error: err.message || '创建用户组失败' });
    }
});

/** Whether another standalone group or administrator group already uses this name. */
async function groupNameTaken(name, { customId = null, adminId = null } = {}) {
    const [[taken]] = await pool.query(
        `SELECT 1 AS taken FROM user_groups WHERE name = ? COLLATE NOCASE AND id IS NOT ?
         UNION ALL SELECT 1 FROM users WHERE role = 'admin' AND group_name = ? COLLATE NOCASE AND id IS NOT ? LIMIT 1`,
        [name, customId, name, adminId]);
    return Boolean(taken);
}

/**
 * Rename a group (super administrator only). "g12" renames a standalone
 * group; an administrator's id renames that administrator's group, and an
 * empty name restores its default "<username> 的组". Members stay in place.
 */
router.patch('/groups/:id', authMiddleware, adminOnly, async (req, res) => {
    try {
        const groupId = customGroupRef(req.params.id);
        const adminId = groupId ? null : Number(req.params.id);
        if (!groupId && !isPositiveId(adminId)) throw httpError('用户组参数无效');
        const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        if (!name && groupId) throw httpError('请输入用户组名称');
        if (name.length > 30) throw httpError('用户组名称不能超过 30 个字符');
        if (name && await groupNameTaken(name, { customId: groupId, adminId })) throw httpError('已存在同名用户组', 409);
        let result;
        try {
            result = groupId
                ? await pool.query('UPDATE user_groups SET name = ? WHERE id = ?', [name, groupId])
                : await pool.query("UPDATE users SET group_name = ? WHERE id = ? AND role = 'admin'", [name || null, adminId]);
        } catch (error) {
            if (/UNIQUE/i.test(error.message || '')) throw httpError('已存在同名用户组', 409);
            throw error;
        }
        if (!result[0]?.affectedRows) throw httpError('用户组不存在', 404);
        res.json({ success: true, group: groupId ? { id: `g${groupId}`, kind: 'custom', name } : { id: adminId, name: name || null } });
    } catch (err) {
        if (!err.status) console.error(err);
        res.status(err.status || 500).json({ error: err.message || '重命名用户组失败' });
    }
});

// Delete an empty standalone group (super administrator only).
router.delete('/groups/:id', authMiddleware, adminOnly, async (req, res) => {
    try {
        const groupId = customGroupRef(req.params.id);
        if (!groupId) throw httpError('用户组参数无效');
        const [[group]] = await pool.query('SELECT id FROM user_groups WHERE id = ? LIMIT 1', [groupId]);
        if (!group) throw httpError('用户组不存在', 404);
        const [[used]] = await pool.query('SELECT 1 AS used FROM classes WHERE group_id = ? LIMIT 1', [groupId]);
        if (used) throw httpError('该用户组下仍有教师，请先把他们调到其他用户组', 409);
        await pool.query('DELETE FROM user_groups WHERE id = ?', [groupId]);
        res.json({ success: true });
    } catch (err) {
        if (!err.status) console.error(err);
        res.status(err.status || 500).json({ error: err.message || '删除用户组失败' });
    }
});

/**
 * Switch an account's role (super administrator only). A teacher keeps a class
 * of its own, owned by a group; students need a class; administrators have
 * none. Card permissions are kept. A teacher whose class still has students
 * cannot leave the teacher role until they are moved.
 */
router.patch('/:id/role', authMiddleware, adminOnly, async (req, res) => {
    try {
        const actor = await getActorWithClass(req.user);
        const target = await getManagedTarget(actor, Number(req.params.id));
        const nextRole = normalizeRole(req.body?.role);
        if (!WHITELISTED_ROLES.includes(nextRole) || req.body?.role !== nextRole) throw httpError('请选择学生、教师或管理员身份');
        const hasGroupInput = Object.hasOwn(req.body || {}, 'groupOwnerId');
        if (nextRole === target.role && !(nextRole === ROLES.TEACHER && hasGroupInput)) throw httpError('该账号已经是这个身份');

        let groupOwnerId = actor.id;
        let customGroupId = null;
        if (nextRole === ROLES.TEACHER && hasGroupInput && req.body.groupOwnerId !== null && req.body.groupOwnerId !== 'direct') {
            customGroupId = customGroupRef(req.body.groupOwnerId);
            if (customGroupId) {
                const [[custom]] = await pool.query('SELECT id FROM user_groups WHERE id = ? LIMIT 1', [customGroupId]);
                if (!custom) throw httpError('所选用户组不存在');
            } else {
                groupOwnerId = Number(req.body.groupOwnerId);
                const [[owner]] = await pool.query("SELECT id FROM users WHERE id = ? AND role = 'admin' LIMIT 1", [groupOwnerId]);
                if (!owner || groupOwnerId === target.id) throw httpError('所选管理员组不存在');
            }
        }
        let classId = null;
        if (nextRole === ROLES.STUDENT) {
            classId = Number(req.body?.classId);
            if (!Number.isSafeInteger(classId) || classId < 1) throw httpError('切换为学生时必须选择所属班级');
            const [[classRow]] = await pool.query('SELECT id, teacher_user_id FROM classes WHERE id = ? LIMIT 1', [classId]);
            if (!classRow) throw httpError('所选班级不存在', 404);
            if (Number(classRow.teacher_user_id) === Number(target.id)) throw httpError('不能加入自己即将解散的班级');
        }
        const leavesTeacher = target.role === ROLES.TEACHER && nextRole !== ROLES.TEACHER;
        if (leavesTeacher && await findOccupiedTeacher([target.id])) {
            throw httpError('该教师班级仍有学生，请先把学生调到其他班级再切换身份', 409);
        }

        // The platform classes it used so far are named after its current
        // class's owner; a new role puts it in another class from its next entry.
        const roleMovesClass = !(nextRole === ROLES.TEACHER && target.role === ROLES.TEACHER);
        // Rechecked inside the batch: the class being joined still exists, and
        // the class being dissolved still has no students.
        const statements = [
            accountStillHasRole(target.id, target.role),
            ...(nextRole === ROLES.STUDENT ? [classesExist([classId])] : []),
            ...(leavesTeacher ? [teacherClassesEmpty([target.id])] : []),
            ...(roleMovesClass ? leaveClass(target.id) : [])
        ];
        if (nextRole === ROLES.TEACHER && target.role === ROLES.TEACHER) {
            statements.push(['UPDATE classes SET created_by = ?, group_id = ?, updated_at = CURRENT_TIMESTAMP WHERE teacher_user_id = ?', [groupOwnerId, customGroupId, target.id]]);
        } else if (nextRole === ROLES.TEACHER) {
            statements.push(['INSERT INTO classes (name, teacher_user_id, created_by, group_id) VALUES (?, ?, ?, ?)', [target.username, target.id, groupOwnerId, customGroupId]]);
            statements.push(['UPDATE users SET role = ?, class_id = (SELECT id FROM classes WHERE teacher_user_id = ?) WHERE id = ?', [nextRole, target.id, target.id]]);
        } else {
            statements.push(['UPDATE users SET role = ?, class_id = ? WHERE id = ?', [nextRole, classId, target.id]]);
        }
        if (leavesTeacher) statements.push(['DELETE FROM classes WHERE teacher_user_id = ?', [target.id]]);
        // Teachers this administrator created move directly under the super administrator.
        if (target.role === ROLES.ADMIN && nextRole !== ROLES.ADMIN) {
            statements.push(['UPDATE classes SET created_by = ?, updated_at = CURRENT_TIMESTAMP WHERE created_by = ?', [actor.id, target.id]]);
        }
        try {
            await pool.batch(statements);
        } catch (error) {
            const guarded = classGuardError(error);
            if (guarded) throw guarded;
            if (/UNIQUE/i.test(error.message || '')) throw httpError('已存在同名班级，无法为该账号创建教师班级', 409);
            throw error;
        }
        const [[updated]] = await pool.query(`SELECT u.id, u.username, u.role, u.class_id AS classId, c.name AS className,
                c.created_by AS groupOwnerId, c.group_id AS groupId FROM users u LEFT JOIN classes c ON c.id = u.class_id WHERE u.id = ?`, [target.id]);
        res.json({ success: true, user: { ...updated, role: normalizeRole(updated.role) } });
    } catch (err) {
        if (!err.status) console.error(err);
        res.status(err.status || 500).json({ error: err.message || '切换身份失败' });
    }
});

router.post("/", authMiddleware, userManagerOnly, async (req, res) => {
    try {
        const [created] = await createUsersBatch(req.user, [req.body]);
        return res.json(created);
    } catch (err) {
        return res.status(err.status || (err.code === 'ER_DUP_ENTRY' ? 409 : 500)).json({ error: err.message });
    }
});

router.post('/batch', authMiddleware, userManagerOnly, async (req, res) => {
    try {
        const created = await createUsersBatch(req.user, req.body?.users);
        return res.status(201).json({ success: true, count: created.length, users: created });
    } catch (err) {
        return res.status(err.status || (err.code === 'ER_DUP_ENTRY' ? 409 : 500)).json({ error: err.message });
    }
});

// ==========================================
// 🎨 主题设置
// ==========================================
router.get("/me/theme", authMiddleware, async (req, res) => {
    try {
        const [rows] = await pool.query("SELECT theme_settings FROM users WHERE id = ?", [req.user.id]);
        if (rows.length > 0 && rows[0].theme_settings) {
            const settings = typeof rows[0].theme_settings === 'string' ? JSON.parse(rows[0].theme_settings) : rows[0].theme_settings;
            res.json(settings);
        } else {
            res.json({
                effectMode: 'default',
                manualColor: 'blue',
                lightDark: 'light',
                immersive: null,
                backgroundMode: 'default',
                wallpaperId: null
            });
        }
    } catch (err) { res.status(500).json({ error: err.message }); }
});

const MAX_THEME_SETTINGS_BYTES = 16 * 1024;

router.patch("/me/theme", authMiddleware, async (req, res) => {
    const settings = req.body;
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
        return res.status(400).json({ error: '主题设置格式无效' });
    }
    const serialized = JSON.stringify(settings);
    if (new TextEncoder().encode(serialized).byteLength > MAX_THEME_SETTINGS_BYTES) {
        return res.status(413).json({ error: '主题设置内容过大' });
    }
    try {
        await pool.query("UPDATE users SET theme_settings = ? WHERE id = ?", [serialized, req.user.id]);
        res.json({ success: true });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

// 当前管理账号的密码重置会话策略。该偏好跟随账号保存，重新打开后台仍会回显。
router.get("/me/reset-session-policy", authMiddleware, userManagerOnly, async (req, res) => {
    try {
        const [[user]] = await pool.query(
            "SELECT reset_session_revoke_mode AS revokeMode FROM users WHERE id = ? LIMIT 1",
            [req.user.id]
        );
        const revokeMode = ['immediate', '1d', '7d'].includes(user?.revokeMode)
            ? user.revokeMode
            : 'immediate';
        res.json({ revokeMode });
    } catch (err) {
        res.status(500).json({ error: "读取会话策略失败: " + err.message });
    }
});

router.patch("/me/reset-session-policy", authMiddleware, userManagerOnly, async (req, res) => {
    try {
        const revokeMode = req.body?.revokeMode;
        if (!['immediate', '1d', '7d'].includes(revokeMode)) {
            return res.status(400).json({ error: '无效的旧会话撤销策略' });
        }
        await pool.query(
            "UPDATE users SET reset_session_revoke_mode = ? WHERE id = ?",
            [revokeMode, req.user.id]
        );
        res.json({ success: true, revokeMode });
    } catch (err) {
        res.status(500).json({ error: "保存会话策略失败: " + err.message });
    }
});

// 管理员设置的密码（新建账号或重置）到期后是否锁定账号、要求先修改密码。
// 默认关闭：只提醒，不锁定。所有用户管理者可读取（用于提示文案），仅超级管理员可修改。
async function readPasswordChangeLock() {
    const [[row]] = await pool.query(`SELECT ${PASSWORD_ENFORCEMENT_SQL} AS enabled`);
    return Boolean(Number(row?.enabled));
}

function passwordPolicyBody(lockEnabled) {
    return { lockEnabled, graceDays: PASSWORD_CHANGE_GRACE_DAYS };
}

router.get("/password-policy", authMiddleware, userManagerOnly, async (req, res) => {
    try {
        res.setHeader('Cache-Control', 'no-store');
        res.json(passwordPolicyBody(await readPasswordChangeLock()));
    } catch (err) {
        res.status(500).json({ error: "读取密码策略失败: " + err.message });
    }
});

router.patch("/password-policy", authMiddleware, adminOnly, async (req, res) => {
    const lockEnabled = req.body?.lockEnabled;
    if (typeof lockEnabled !== 'boolean') return res.status(400).json({ error: '请选择开启或关闭' });
    try {
        const now = Date.now();
        // Switching the lock on starts a fresh grace period for accounts whose
        // reminder already ran out while it was off, instead of locking them at once.
        // Runs before the config write, so it only applies to an off → on change.
        const [extended] = await pool.batch([
            ...(lockEnabled ? [[
                `UPDATE users SET password_change_deadline = ?
                 WHERE password_change_recommended = 1
                   AND (password_change_deadline IS NULL OR password_change_deadline < ?)
                   AND NOT ${PASSWORD_ENFORCEMENT_SQL}`,
                [passwordChangeDeadline(now), new Date(now).toISOString()]
            ]] : []),
            [`INSERT INTO system_configs (config_key, config_value, updated_at)
              VALUES (?, ?, CURRENT_TIMESTAMP)
              ON CONFLICT(config_key) DO UPDATE SET config_value = excluded.config_value, updated_at = CURRENT_TIMESTAMP`,
            [PASSWORD_ENFORCEMENT_CONFIG_KEY, lockEnabled ? '1' : '0']]
        ]);
        res.setHeader('Cache-Control', 'no-store');
        res.json({ success: true, ...passwordPolicyBody(lockEnabled), extendedAccounts: lockEnabled ? extended.affectedRows : 0 });
    } catch (err) {
        res.status(500).json({ error: "保存密码策略失败: " + err.message });
    }
});

// ==========================================
// 🛠 用户管理操作
// ==========================================

async function findOccupiedTeacher(teacherIds) {
    if (!teacherIds.length) return null;
    const [[teacher]] = await pool.query(
        `SELECT t.username FROM users t JOIN classes c ON c.teacher_user_id = t.id
         WHERE t.id IN (SELECT value FROM json_each(?))
           AND EXISTS (SELECT 1 FROM users s WHERE s.class_id = c.id AND s.role IN ('student', 'user'))
         ORDER BY t.id LIMIT 1`,
        [jsonList(teacherIds)]
    );
    return teacher;
}

async function getManagedTargets(actorUser, ids) {
    const [actor, [targets]] = await Promise.all([
        getActorWithClass(actorUser),
        pool.query(`SELECT u.id, u.role, u.class_id, ${GROUP_OWNER_SQL} AS group_owner_id
                    FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`, [jsonList(ids)])
    ]);
    if (targets.length !== ids.length) {
        const existingIds = new Set(targets.map(item => Number(item.id)));
        const missing = ids.find(id => !existingIds.has(id));
        throw httpError(`用户 ${missing} 不存在`, 404);
    }
    for (const target of targets) assertManagedTarget(actor, target);
    return { actor, targets };
}

async function deleteUsersBatch(actorUser, inputIds) {
    if (!Array.isArray(inputIds) || !inputIds.length) throw httpError('请选择要删除的用户');
    const normalizedIds = inputIds.map(value => Number(value));
    if (normalizedIds.some(id => !Number.isInteger(id) || id < 1)) throw httpError('批量删除的用户 ID 无效');
    const ids = [...new Set(normalizedIds)];
    if (ids.length > MAX_USER_BATCH_SIZE) throw httpError(`一次最多删除 ${MAX_USER_BATCH_SIZE} 个账号`);

    const { actor, targets } = await getManagedTargets(actorUser, ids);
    const teacherIds = targets.filter(target => target.role === ROLES.TEACHER).map(target => target.id);
    const blocked = await findOccupiedTeacher(teacherIds);
    if (blocked) throw httpError(`教师 ${blocked.username} 班级仍有学生，请先删除或转移班级学生`, 409);

    const statements = [...queueAccountClassDeletions(ids, actor), ...queueDeletedUserAttachments(ids)];
    const dependentQueries = [
        'DELETE FROM user_permissions WHERE user_id IN (?)',
        'DELETE FROM user_competition_time_rules WHERE user_id IN (?)',
        'DELETE FROM user_access_policies WHERE user_id IN (?)',
        'DELETE FROM user_workflow_status WHERE user_id IN (?)',
        'DELETE FROM user_platform_account_status WHERE user_id IN (?)',
        'DELETE FROM user_competition_student_accounts WHERE user_id IN (?)',
        'DELETE FROM user_competition_expert_student_bindings WHERE user_id IN (?)',
        'DELETE FROM user_competition_expert_accounts WHERE user_id IN (?)',
        'DELETE FROM user_manual_teacher_credentials WHERE user_id IN (?)',
        'DELETE FROM user_class_removals WHERE user_id IN (?)',
        'DELETE FROM competition_expiry_cleanups WHERE user_id IN (?)',
        'DELETE FROM login_verification_codes WHERE user_id IN (?)',
        'DELETE FROM user_gifts WHERE target_user_id IN (?)',
        'UPDATE logo_library SET created_by = NULL WHERE created_by IN (?)',
        'UPDATE wallpaper_library SET created_by = NULL WHERE created_by IN (?)'
    ];
    const chunks = userIdChunks(ids);
    for (const sql of dependentQueries) {
        for (const chunk of chunks) statements.push([sql, [chunk]]);
    }
    for (const chunk of userIdChunks(teacherIds)) {
        statements.push(['DELETE FROM classes WHERE teacher_user_id IN (?)', [chunk]]);
    }
    for (const chunk of chunks) statements.push(['DELETE FROM users WHERE id IN (?)', [chunk]]);
    const giftsRevision = await deleteUsersAtomically(statements, teacherIds);
    return { ids, giftsRevision };
}

router.delete('/batch', authMiddleware, userManagerOnly, async (req, res) => {
    try {
        const { ids, giftsRevision } = await deleteUsersBatch(req.user, req.body?.userIds || req.body?.ids);
        startAccountClassDeletions();
        return res.json({ success: true, count: ids.length, userIds: ids, giftsRevision });
    } catch (err) {
        return res.status(err.status || 500).json({ error: err.message });
    }
});

// 删除用户
router.delete("/:id", authMiddleware, userManagerOnly, async (req, res) => {
    try {
        const target = await getManagedTarget(req.user, req.params.id);
        if (target.role === ROLES.TEACHER && await findOccupiedTeacher([target.id])) {
            throw httpError('该教师班级仍有学生，请先删除或转移班级学生', 409);
        }
        const statements = [
            ...queueAccountClassDeletions([target.id], req.user),
            ...[
            "DELETE FROM user_permissions WHERE user_id = ?",
            "DELETE FROM user_competition_time_rules WHERE user_id = ?",
            "DELETE FROM user_access_policies WHERE user_id = ?",
            "DELETE FROM user_workflow_status WHERE user_id = ?",
            "DELETE FROM user_platform_account_status WHERE user_id = ?",
            "DELETE FROM user_competition_student_accounts WHERE user_id = ?",
            "DELETE FROM user_competition_expert_student_bindings WHERE user_id = ?",
            "DELETE FROM user_competition_expert_accounts WHERE user_id = ?",
            "DELETE FROM user_manual_teacher_credentials WHERE user_id = ?",
            "DELETE FROM user_class_removals WHERE user_id = ?",
            "DELETE FROM competition_expiry_cleanups WHERE user_id = ?",
            "DELETE FROM login_verification_codes WHERE user_id = ?",
            "DELETE FROM user_gifts WHERE target_user_id = ?",
            "UPDATE logo_library SET created_by = NULL WHERE created_by = ?",
            "UPDATE wallpaper_library SET created_by = NULL WHERE created_by = ?"
            ].map(sql => [sql, [req.params.id]])
        ];
        if (target.role === ROLES.TEACHER) {
            statements.push(['DELETE FROM classes WHERE teacher_user_id = ?', [target.id]]);
        }
        statements.push(...queueDeletedUserAttachments([target.id]));
        statements.push(['DELETE FROM users WHERE id = ?', [req.params.id]]);
        const giftsRevision = await deleteUsersAtomically(statements, target.role === ROLES.TEACHER ? [target.id] : []);
        startAccountClassDeletions();
        res.json({ success: true, giftsRevision });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

// Recheck the preflight snapshot inside the D1 transaction. Every statement
// sees either the entire selection or an empty set if an account moved, the
// operator lost access, or a grant window changed while preparing the batch.
async function writeManagedBatch({ actor, targets }, statements, { grantor, permissions } = {}) {
    const guard = [
        `EXISTS (SELECT 1 FROM users WHERE id = ? AND role = ? AND class_id IS ? AND is_disabled = 0)`,
        `(SELECT COUNT(*) FROM selected s JOIN users u ON u.id = s.id
          WHERE u.role = s.role AND u.class_id IS s.class_id AND ${GROUP_OWNER_SQL} IS s.owner) = ?`
    ];
    const params = [JSON.stringify(targets), actor.id, actor.role, actor.class_id, targets.length];
    if (permissions) {
        guard.push('(SELECT COUNT(*) FROM competitions WHERE id IN (SELECT value FROM json_each(?))) = ?');
        params.push(jsonList(permissions), permissions.length);
    }
    if (grantor) {
        const granted = grantor.permissions.map(id => [id, grantor.timeRules[id]?.unlockTime, grantor.timeRules[id]?.lockTime]);
        guard.push('EXISTS (SELECT 1 FROM user_access_policies WHERE user_id = ? AND configured = 1)',
            `NOT EXISTS (SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(?)
                EXCEPT SELECT p.competition_id, t.unlock_time, t.lock_time FROM user_permissions p
                LEFT JOIN user_competition_time_rules t USING (user_id, competition_id) WHERE p.user_id = ?)`);
        params.push(actor.id, JSON.stringify(granted), actor.id);
    }
    const prefix = `WITH selected AS (
        SELECT json_extract(value, '$.id') AS id, json_extract(value, '$.role') AS role,
            json_extract(value, '$.class_id') AS class_id, json_extract(value, '$.group_owner_id') AS owner
        FROM json_each(?)
    ), targets AS (SELECT id FROM selected WHERE ${guard.join(' AND ')})`;
    const results = await pool.batch(statements.map(([sql, args = []]) => [`${prefix} ${sql}`, [...params, ...args]]));
    // The last statement always updates one policy or user per selected account.
    if (results.at(-1).affectedRows !== targets.length) throw httpError('账号或授权范围已变化，请刷新后重试', 409);
}

const isPositiveId = id => Number.isSafeInteger(id) && id > 0;

function batchAction(action) {
    return async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const rawIds = req.body?.userIds;
            if (!Array.isArray(rawIds) || !rawIds.length || !rawIds.every(isPositiveId)) throw httpError('请选择有效的账号');
            if (rawIds.length > MAX_USER_BATCH_SIZE) throw httpError(`一次最多操作 ${MAX_USER_BATCH_SIZE} 个账号`);
            const userIds = [...new Set(rawIds)];
            const batch = await getManagedTargets(req.user, userIds);
            const details = await action(batch, req.body);
            return res.json({ success: true, count: userIds.length, userIds, ...details });
        } catch (error) {
            return res.status(error.status || 500).json({ error: error.message });
        }
    };
}

router.patch('/batch/status', authMiddleware, userManagerOnly, batchAction(async (batch, body) => {
    if (typeof body.is_disabled !== 'boolean') throw httpError('请选择启用或禁用');
    await writeManagedBatch(batch, [
        ['UPDATE users SET is_disabled = ? WHERE id IN (SELECT id FROM targets)', [body.is_disabled]]
    ]);
}));

// Session tokens live 7 days (signToken). A delayed reset must not loosen an
// immediate cutoff already in force (password change, email correction, an
// earlier immediate reset) while tokens it rejects could still be alive: there
// is only one revoke pair, so such accounts are revoked immediately instead.
const SESSION_TOKEN_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const RESET_REVOKE_AT_SQL = `CASE WHEN session_revoke_at <= ? AND session_revoke_before > ? THEN ? ELSE ? END`;
function resetRevokeAtParams({ revokeBefore, revokeAt }) {
    const now = revokeBefore.getTime();
    return [revokeBefore.toISOString(), new Date(now - SESSION_TOKEN_LIFETIME_MS).toISOString(), revokeBefore, revokeAt];
}

async function resetSchedule(actorId) {
    const [[policy]] = await pool.query(
        'SELECT reset_session_revoke_mode AS revokeMode FROM users WHERE id = ? LIMIT 1', [actorId]
    );
    const revokeMode = Object.hasOwn(RESET_REVOKE_DELAYS_MS, policy?.revokeMode) ? policy.revokeMode : 'immediate';
    const revokeBefore = new Date();
    const revokeAt = new Date(revokeBefore.getTime() + RESET_REVOKE_DELAYS_MS[revokeMode]);
    return { revokeMode, revokeBefore, revokeAt, changeDeadline: passwordChangeDeadline(revokeBefore.getTime()) };
}

router.patch('/batch/reset-password', authMiddleware, userManagerOnly, batchAction(async batch => {
    const hashes = await Promise.all(batch.targets.map(async target => ({
        id: target.id, hash: await hashPassword(ADMIN_RESET_DEFAULT_PASSWORD)
    })));
    const schedule = await resetSchedule(batch.actor.id);
    const { revokeMode, revokeBefore, revokeAt, changeDeadline } = schedule;
    await writeManagedBatch(batch, [
        [`UPDATE users SET password_hash = json_extract(h.value, '$.hash'),
            session_revoke_at = ${RESET_REVOKE_AT_SQL}, session_revoke_before = ?,
            password_change_recommended = 1, password_change_deadline = ?
          FROM json_each(?) h WHERE users.id = json_extract(h.value, '$.id') AND users.id IN (SELECT id FROM targets)`,
        [...resetRevokeAtParams(schedule), revokeBefore, changeDeadline, JSON.stringify(hashes)]]
    ]);
    return { revokeMode, revokeAt: revokeAt.toISOString(), passwordChangeDeadline: changeDeadline };
}));

router.patch('/batch/permissions', authMiddleware, userManagerOnly, batchAction(async (batch, body) => {
    const { actor } = batch;
    const { mode, timeRules = {} } = body;
    if (!['add', 'remove', 'replace'].includes(mode)) throw httpError('请选择权限操作');
    if (!Array.isArray(body.permissions) || !body.permissions.length || !body.permissions.every(isPositiveId)) {
        throw httpError('请至少选择一个有效模块');
    }
    if (!timeRules || typeof timeRules !== 'object' || Array.isArray(timeRules)) throw httpError('时间规则格式无效');
    const permissions = [...new Set(body.permissions)];
    const grantor = isLimitedGrantor(actor) ? await getUserAccess(actor.id) : null;
    if (grantor) {
        if (!grantor.configured) throw httpError(`${grantorLabel(actor)}账号尚未配置竞赛权限，不能向下授权`, 403);
        const allowed = new Set(grantor.permissions);
        if (permissions.some(id => !allowed.has(id))) throw httpError(`不能操作${grantorLabel(actor)}本人没有的竞赛权限`, 403);
    }
    const [[{ total }]] = await pool.query(
        'SELECT COUNT(*) AS total FROM competitions WHERE id IN (SELECT value FROM json_each(?))', [jsonList(permissions)]
    );
    if (total !== permissions.length) throw httpError('权限列表包含不存在的竞赛');

    const statements = [];
    if (mode !== 'add') {
        // A limited grantor may only replace cards it can grant. Other cards
        // and their windows must survive untouched for each recipient.
        const scope = mode === 'remove' ? permissions : grantor?.permissions;
        const filter = scope ? 'AND competition_id IN (SELECT value FROM json_each(?))' : '';
        const params = scope ? [jsonList(scope)] : [];
        statements.push(
            [`DELETE FROM user_competition_time_rules WHERE user_id IN (SELECT id FROM targets) ${filter}`, params],
            [`DELETE FROM user_permissions WHERE user_id IN (SELECT id FROM targets) ${filter}`, params]
        );
    }
    if (mode !== 'remove') {
        const windows = [];
        for (const id of permissions) {
            const rule = timeRules[id] === undefined ? {} : timeRules[id];
            if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw httpError(`竞赛 ${id} 的时间规则格式无效`);
            const { unlockTime, lockTime } = parseAccessWindow(rule);
            if (grantor) assertWithinGrantorWindow(actor, grantor, id, unlockTime, lockTime);
            if (unlockTime || lockTime) windows.push({ id, unlockTime, lockTime });
        }
        // Insert windows before grants so add can distinguish a new grant
        // from an existing unrestricted card (no time-rule row).
        if (windows.length) statements.push([
            `INSERT INTO user_competition_time_rules (user_id, competition_id, unlock_time, lock_time)
             SELECT u.id, json_extract(w.value, '$.id'), json_extract(w.value, '$.unlockTime'), json_extract(w.value, '$.lockTime')
             FROM targets u CROSS JOIN json_each(?) w
             WHERE NOT EXISTS (SELECT 1 FROM user_permissions p WHERE p.user_id = u.id AND p.competition_id = json_extract(w.value, '$.id'))
             ON CONFLICT(user_id, competition_id) DO UPDATE SET unlock_time = excluded.unlock_time, lock_time = excluded.lock_time`,
            [JSON.stringify(windows)]
        ]);
        statements.push([
            `INSERT INTO user_permissions (user_id, competition_id)
             SELECT u.id, c.value FROM targets u CROSS JOIN json_each(?) c WHERE 1
             ON CONFLICT(user_id, competition_id) DO NOTHING`, [jsonList(permissions)]
        ]);
    }
    statements.push([
        `INSERT INTO user_access_policies (user_id, configured, updated_at)
         SELECT id, 1, CURRENT_TIMESTAMP FROM targets WHERE 1
         ON CONFLICT(user_id) DO UPDATE SET configured = 1, updated_at = CURRENT_TIMESTAMP`
    ]);
    await writeManagedBatch(batch, statements, { grantor, permissions });
}));

// 禁用/启用
router.patch("/:id/status", authMiddleware, userManagerOnly, async (req, res) => {
    try {
        await getManagedTarget(req.user, req.params.id);
        await pool.query("UPDATE users SET is_disabled = ? WHERE id = ?", [req.body.is_disabled ? 1 : 0, req.params.id]);
        res.json({ success: true });
    } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

router.patch("/:id/class", authMiddleware, userManagerOnly, async (req, res) => {
    try {
        const actor = await getActorWithClass(req.user);
        if (![ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(actor.role)) {
            return res.status(403).json({ error: "只有超级管理员或管理员可以调整学生班级" });
        }
        const target = await getManagedTarget(actor, req.params.id);
        if (target.role !== ROLES.STUDENT) return res.status(400).json({ error: "只能调整学生账号的班级" });
        const classId = Number(req.body?.classId);
        if (!Number.isInteger(classId) || classId < 1) return res.status(400).json({ error: "请选择有效班级" });
        const [[classRow]] = await pool.query('SELECT id, name FROM classes WHERE id = ? LIMIT 1', [classId]);
        if (!classRow) return res.status(404).json({ error: "班级不存在" });
        if (actor.role === ROLES.ADMIN && !await isClassInAdminGroup(actor.id, classId)) {
            return res.status(403).json({ error: "只能把学生调到你创建的教师班级" });
        }
        // The platform classes it used so far stay with its old teacher; its
        // next entry syncs its account into the new class.
        const statements = [accountStillHasRole(target.id, target.role), classesExist([classId]), ...(Number(target.class_id) === classId ? [] : leaveClass(target.id))];
        statements.push(['UPDATE users SET class_id = ? WHERE id = ?', [classId, target.id]]);
        await runGuardedBatch(pool, statements);
        res.json({ success: true, classId, className: classRow.name });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

// 保存用户的竞赛访问权限（管理员、教师、学生）。保存后按白名单执行。
router.patch("/:id/permissions", authMiddleware, userManagerOnly, async (req, res) => {
    const targetId = Number(req.params.id);
    let permissionIds = Array.isArray(req.body.permissions)
        ? [...new Set(req.body.permissions.map(Number).filter(id => Number.isInteger(id) && id > 0))]
        : [];
    const timeRules = req.body.timeRules && typeof req.body.timeRules === 'object' && !Array.isArray(req.body.timeRules)
        ? { ...req.body.timeRules } : {};
    if (!Number.isInteger(targetId) || targetId < 1) return res.status(400).json({ error: "用户参数无效" });

    try {
        // getManagedTarget only lets a super administrator reach administrators.
        const target = await getManagedTarget(req.user, targetId);
        if (!WHITELISTED_ROLES.includes(target.role)) {
            throw httpError('超级管理员账号拥有全部竞赛访问权限');
        }
        const actor = await getActorWithClass(req.user);
        const preservedRules = new Set();
        let grantorAccess = null;
        if (isLimitedGrantor(actor)) {
            const [actorAccess, targetAccess] = await Promise.all([getUserAccess(actor.id), getUserAccess(targetId)]);
            if (!actorAccess.configured) {
                throw httpError(`${grantorLabel(actor)}账号尚未配置竞赛权限，不能向下授权`, 403);
            }
            const inScope = id => actorAccess.permissions.includes(id);
            // The grantor cannot see cards outside its scope, so leaving them out
            // of the request is not a revocation; they are kept unchanged.
            const preserved = targetAccess.permissions.filter(id => !inScope(id));
            if (permissionIds.some(id => !inScope(id) && !preserved.includes(id))) {
                throw httpError(`不能授予${grantorLabel(actor)}本人没有的竞赛权限`, 403);
            }
            grantorAccess = actorAccess;
            permissionIds = [...permissionIds.filter(inScope), ...preserved];
            for (const competitionId of preserved) {
                preservedRules.add(competitionId);
                timeRules[String(competitionId)] = targetAccess.timeRules[String(competitionId)] || {};
            }
        }
        if (permissionIds.length) {
            const [cards] = await pool.query('SELECT id FROM competitions WHERE id IN (SELECT value FROM json_each(?))', [jsonList(permissionIds)]);
            if (cards.length !== permissionIds.length) return res.status(400).json({ error: '权限列表包含不存在的竞赛' });
        }
        const statements = [
            ["DELETE FROM user_permissions WHERE user_id = ?", [targetId]],
            ["DELETE FROM user_competition_time_rules WHERE user_id = ?", [targetId]]
        ];
        for (const competitionId of permissionIds) {
            statements.push([
                "INSERT INTO user_permissions (user_id, competition_id) VALUES (?, ?)",
                [targetId, competitionId]
            ]);
            const rule = timeRules[String(competitionId)] || timeRules[competitionId] || {};
            const stored = preservedRules.has(competitionId);
            const { unlockTime, lockTime } = parseAccessWindow(rule, { stored });
            if (grantorAccess && !stored) assertWithinGrantorWindow(actor, grantorAccess, competitionId, unlockTime, lockTime);
            if (unlockTime || lockTime) {
                statements.push([
                    "INSERT INTO user_competition_time_rules (user_id, competition_id, unlock_time, lock_time) VALUES (?, ?, ?, ?)",
                    [targetId, competitionId, unlockTime, lockTime]
                ]);
            }
        }
        statements.push([
            `INSERT INTO user_access_policies (user_id, configured, updated_at) VALUES (?, 1, CURRENT_TIMESTAMP)
             ON CONFLICT(user_id) DO UPDATE SET configured = 1, updated_at = CURRENT_TIMESTAMP`,
            [targetId]
        ]);
        await pool.batch(statements);
        const saved = await getUserAccess(targetId);
        res.json({ success: true, permissions: saved.permissions, timeRules: saved.timeRules, permissionsConfigured: true });
    } catch (err) {
        res.status(err.status || 500).json({ error: "权限保存失败: " + err.message });
    }
});

// 更新设备信息（登录后客户端上报；顺带按 request.cf 刷新来源地理位置）
router.patch("/:id/device", authMiddleware, async (req, res) => {
    const targetId = Number(req.params.id);
    const { userAgent, screenResolution } = req.body;
    try {
        if (req.user.id !== targetId) await getManagedTarget(req.user, targetId);
        // While impersonating, the device and location are the administrator's.
        if (req.impersonation) return res.json({ success: true });
        const safeUserAgent = String(userAgent || '').slice(0, 1000);
        const safeResolution = String(screenResolution || '').slice(0, 64);
        const geo = extractGeoFromRequest(req);
        await pool.query(
            `UPDATE users SET user_agent = ?, screen_resolution = ?,
             last_latitude = ?, last_longitude = ?,
             last_city = ?, last_country_code = ?, last_region = ?, last_timezone = ?, last_organization = ?
             WHERE id = ?`,
            [safeUserAgent, safeResolution, geo.latitude, geo.longitude, geo.city, geo.countryCode, geo.region, geo.timezone, geo.organization, targetId]
        );
        try { await pool.query("UPDATE users SET device_info = JSON_SET(COALESCE(device_info, '{}'), '$.userAgent', ?, '$.screenResolution', ?) WHERE id = ?", [safeUserAgent, safeResolution, targetId]); } catch (e) {}
        res.json({ success: true });
    } catch (err) { res.status(err.status || 500).json({ error: err.message }); }
});

// 登录位置历史：管理员查看某账号最近从哪些地点登录
router.get("/:id/locations", authMiddleware, userManagerOnly, async (req, res) => {
    try {
        await getManagedTarget(req.user, req.params.id, { allowSelf: true });
        const [rows] = await pool.query(
            `SELECT id, latitude, longitude, city, country_code, region, timezone, organization, ip,
                    strftime('%Y-%m-%dT%H:%M:%fZ', created_at) AS created_at
             FROM user_login_locations
             WHERE user_id = ?
             ORDER BY created_at DESC, id DESC
             LIMIT 50`,
            [Number(req.params.id)]
        );
        res.json({ locations: rows });
    } catch (err) {
        res.status(err.status || 500).json({ error: err.message });
    }
});

// ==========================================
// 🔑 重置密码
// ==========================================
router.patch("/:id/reset-password", authMiddleware, userManagerOnly, async (req, res) => {
    try {
        await getManagedTarget(req.user, req.params.id);
        const schedule = await resetSchedule(req.user.id);
        const { revokeMode, revokeBefore, revokeAt, changeDeadline } = schedule;
        const resetPassword = ADMIN_RESET_DEFAULT_PASSWORD;
        const hashedPassword = await hashPassword(resetPassword);
        await pool.query(
            `UPDATE users
             SET password_hash = ?, session_revoke_at = ${RESET_REVOKE_AT_SQL}, session_revoke_before = ?,
                 password_change_recommended = 1, password_change_deadline = ?
             WHERE id = ?`,
            [hashedPassword, ...resetRevokeAtParams(schedule), revokeBefore, changeDeadline, req.params.id]
        );
        const changeNotice = await readPasswordChangeLock()
            ? `用户需在 ${PASSWORD_CHANGE_GRACE_DAYS} 天内修改密码，逾期后必须修改才能继续使用`
            : '用户登录后会收到修改密码的提醒';
        res.setHeader('Cache-Control', 'no-store');
        res.json({
            success: true,
            message: revokeMode === 'immediate'
                ? `密码已重置为 123456，旧登录已立即撤销；${changeNotice}`
                : `密码已重置为 123456，旧登录将在 ${revokeMode === '1d' ? '1 天' : '7 天'}后撤销；${changeNotice}`,
            resetPassword,
            revokeMode,
            revokeAt: revokeAt.toISOString(),
            passwordChangeRecommended: true,
            passwordChangeDeadline: changeDeadline
        });
    } catch (err) {
        console.error(err);
        res.status(err.status || 500).json({ error: "重置失败: " + err.message });
    }
});

export default router;
