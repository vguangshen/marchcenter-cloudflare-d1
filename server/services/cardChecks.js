import pool from '../config/db.js';
import { waitUntil } from '../config/runtime.js';
import { isItmcOfficial } from '../../src/utils/cardPreparation.js';
import { createOfficialSafeFetch } from '../utils/officialCompat/safeTransport.js';
import { checkLanding, passwordVerdict } from '../utils/cardLanding.js';
import { ACCOUNT_CAPABLE_METHODS, readJavaClassDeleteBinding, teacherDeleteReason } from '../utils/competitionMaintenance.js';
import { readAccountManagementConfig } from '../utils/accountManagementStore.js';
import { createOfficialTokenStore } from '../utils/officialCompat/tokenStore.js';
import { resolvePlatformConfig, officialDependencyOverrides } from '../utils/ssoPlatformConfig.js';
import { executePlatformJump, preflightPlatformJump, deletePlatformClass } from '../utils/platformJumpDispatcher.js';
import { testClassRows, listAccountColumns, issueManualCredential, restoreOriginalPassword } from '../utils/accountManagementApi.js';

export function checkable(card) {
    return ACCOUNT_CAPABLE_METHODS.has(card.ssoMethod) && !isItmcOfficial(card);
}

const labels = { in: '已登录', login: '登录页', unknown: '未能确认', error: '请求异常' };
const select = `SELECT id, category, url, sso_method AS ssoMethod, sso_config_id AS configId, class_type AS classType,
    account_api_id AS accountApiId, account_db_name AS accountDbName, account_table_name AS accountTableName,
    account_username_column AS accountUsernameColumn, account_password_column AS passwordColumn,
    account_password_algorithm AS algorithm, manual_credential_enabled AS enabled, class_delete_mapping AS mapping,
    sso_check_key AS checkKey, sso_check_state AS state FROM competitions`;

// Keys are generated at claim time only. Never accept an identity, URL,
// password or deletion filter from an administrator's test request.
async function inspect(card, recovery) {
    if (!checkable(card)) return ['skipped', '不在检测范围'];
    if (!/^[a-f0-9]{16}$/.test(card.checkKey)) throw new Error('invalid check key');
    const name = 'mct' + card.checkKey;
    const student = 'mcs' + card.checkKey;
    const context = {
        user: { username: name, id: 1000000000 + parseInt(card.checkKey.slice(0, 7), 16) },
        userName: name, loginRole: 'teacher', loginName: name, teacherUserName: name,
        className: name, studentList: [student], cardUrl: card.url
    };
    const { effectiveConfig: config } = await resolvePlatformConfig({
        configId: card.configId, method: card.ssoMethod, classType: card.classType
    }, context);
    const deps = officialDependencyOverrides();
    deps.officialTokenStore ||= createOfficialTokenStore();
    if (!recovery) await preflightPlatformJump(config, context, deps);
    const request = createOfficialSafeFetch({ baseUrl: card.url, allowHttp: config.allowHttp, allowRedirectResponse: true });
    const java = card.ssoMethod === 'java';
    const binding = java ? await readJavaClassDeleteBinding(JSON.parse(card.mapping || 'null')) : null;
    const reason = java && (binding.reason || teacherDeleteReason(card, binding.mapping));
    if (reason || !card.enabled) {
        if (recovery) throw new Error('missing cleanup configuration');
        const response = await request(card.url, { redirect: 'manual', signal: AbortSignal.timeout(6000) });
        await response.body?.cancel();
        return ['partial', '入口 HTTP ' + response.status + '，' + (reason || '未开启提取密码') + '，未创建测试账号'];
    }
    const api = java ? binding.accountApiConfig : await readAccountManagementConfig(card.accountApiId);
    if (!api?.databaseConnections || !api.deviceId || !api.publicKey || !api.enabled || !api.signingSecret || !card.accountApiId || !card.accountDbName
        || !card.accountTableName || !card.accountUsernameColumn || !card.passwordColumn || !card.algorithm) {
        throw new Error('incomplete binding');
    }
    let alternate = false;
    let target;
    if (java) {
        let mapping = binding.mapping;
        // Some live-training cards point to an import table or compare a
        // numeric foreign key with the class name. Do not run those filters.
        if (mapping.classNameColumn === mapping.classIdColumn || mapping.classTable === 'system_class_user_import') {
            const columns = await listAccountColumns(api, 'mysql', card.accountDbName, 'system_class');
            if (card.accountTableName !== 'user' || !columns.includes('id') || !columns.includes('class_name')) {
                throw new Error('unverified class mapping');
            }
            alternate = true;
            mapping = { ...mapping, classTable: 'system_class', classNameColumn: 'class_name', classIdColumn: 'id',
                userTable: 'user', userClassColumn: 'class_id' };
        }
        target = {
            system: 'java', platformUrl: card.url, databaseName: card.accountDbName, mapping, student, className: name,
            teacher: { table: card.accountTableName, column: card.accountUsernameColumn, username: name }
        };
        if (!recovery) {
            const counts = await testClassRows(api, target);
            if (counts.some(Boolean)) return ['uncertain', '检测名称存在冲突，未创建账号'];
        }
    }
    const clear = async () => {
        if (!java) return deletePlatformClass(config, context, {
            className: name, teacherUserName: name, studentAccountList: [student]
        }, deps);
        const counts = await testClassRows(api, target);
        if (!counts.some(Boolean)) return { deleted: false };
        if (counts[3] !== 1 || counts[1] !== 1) throw new Error('无法确认测试班级与账号');
        await testClassRows(api, target, false);
        if ((await testClassRows(api, target)).some(Boolean)) throw new Error('仍有测试记录');
        return { deleted: true };
    };
    if (recovery) {
        const result = await clear();
        return ['uncertain', result.deleted ? '检测中断，已补删测试班级' : '检测中断，未匹配到测试班级，请核对'];
    }
    const args = [api, card.ssoMethod, name, card.url, card.accountDbName, card.accountTableName,
        card.accountUsernameColumn, card.passwordColumn, card.algorithm];
    const enter = async ready => {
        const url = await executePlatformJump(config, { ...context, accountWasReady: ready, justPrepared: ready }, deps);
        return checkLanding(card.url, url, name, request);
    };
    let stage = '初次跳转';
    let verdict = 'uncertain';
    const notes = alternate ? ['原删班映射异常，临时使用 system_class 清理'] : [];
    let issued;
    try {
        const before = await enter(false);
        notes.push('教师首次' + labels[before]);
        const studentStatus = await executePlatformJump(config, {
            ...context, loginRole: 'student', loginName: student, accountWasReady: true, justPrepared: true
        }, deps).then(url => checkLanding(card.url, url, student, request)).catch(() => 'error');
        notes.push('学生' + labels[studentStatus]);
        stage = '提取密码';
        issued = await issueManualCredential(...args);
        if (issued.username !== name) throw new Error('identity mismatch');
        notes.push('已提密');
        stage = '改密跳转';
        const changed = await enter(true).catch(() => 'error');
        notes.push('改密后' + labels[changed]);
        stage = '恢复原密码';
        await restoreOriginalPassword(...args, issued.originalPasswordCiphertext || '');
        issued = null;
        stage = '恢复后跳转';
        const restored = await enter(true);
        notes.push('恢复后' + labels[restored]);
        verdict = passwordVerdict(before, changed, restored);
    } catch (error) {
        const code = Number(error?.statusCode || error?.status);
        notes.push(stage + '失败' + (code >= 400 && code <= 599 ? ' HTTP ' + code : ''));
    } finally {
        if (issued?.originalPasswordCiphertext && issued.username === name) {
            await restoreOriginalPassword(...args, issued.originalPasswordCiphertext).catch(() => notes.push('恢复重试失败'));
        }
    }
    try {
        const result = await clear();
        if (!result.deleted) {
            notes.push('未匹配到测试班级');
            verdict = 'uncertain';
        } else notes.push('已删班');
    } catch {
        notes.push('删班失败');
        verdict = 'cleanup';
    }
    return [verdict, notes.join(' · ')];
}

export async function runCardCheck(id, recovery = false) {
    const key = crypto.randomUUID().replaceAll('-', '').slice(-16);
    const [claim] = await pool.query(recovery
        ? `UPDATE competitions SET sso_check_state='recovering', sso_check_at=CURRENT_TIMESTAMP
           WHERE id=? AND sso_check_state IN ('testing','checking','recovering') AND sso_check_at < datetime('now','-15 minutes')`
        : `UPDATE competitions SET sso_check_state=CASE WHEN sso_check_state='new' THEN 'testing' ELSE 'checking' END,
           sso_check_key=?, sso_check_at=CURRENT_TIMESTAMP WHERE id=? AND sso_check_state IN ('queued','new')`,
    recovery ? [id] : [key, id]);
    if (!claim.affectedRows) return;
    const [[card]] = await pool.query(select + ' WHERE id=?', [id]);
    if (!card) return;
    const [state, note] = await inspect(card, recovery).catch(error => recovery
        ? ['cleanup', '检测中断，需核对测试班级'] : ['uncertain', '入口或清理配置预检失败，未创建账号' + (Number(error?.statusCode) ? ' HTTP ' + Number(error.statusCode) : '')]);
    // Never copy the test teacher's password into the real card. Existing
    // issued credentials keep their restore policy until they are consumed.
    await pool.query(`UPDATE competitions SET sso_check_state=?, sso_check_note=?, sso_check_at=CURRENT_TIMESTAMP,
        restore_original_password_before_sso=CASE
            WHEN ?='required' THEN 1
            WHEN ?='compatible' AND NOT EXISTS (SELECT 1 FROM user_manual_teacher_credentials WHERE competition_id=competitions.id) THEN 0
            ELSE restore_original_password_before_sso END
        WHERE id=? AND sso_check_key=? AND sso_check_state=?`,
    [state, note, state, state, id, card.checkKey, card.state]);
}

export function startCardCheck(id) {
    waitUntil(runCardCheck(id).catch(() => console.error('卡片检测中断', id)));
}

export async function drainCardChecks() {
    const [rows] = await pool.query(`SELECT id, sso_check_state AS state FROM competitions
        WHERE sso_check_state IN ('queued','new') OR (sso_check_state IN ('testing','checking','recovering')
        AND sso_check_at < datetime('now','-15 minutes')) ORDER BY id DESC LIMIT 50`);
    async function consume() {
        while (rows.length) {
            const { id, state } = rows.shift();
            await runCardCheck(id, !['queued','new'].includes(state)).catch(() => console.error('卡片检测中断', id));
        }
    }
    await Promise.all([consume(), consume()]);
    return {};
}
