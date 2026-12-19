import pool from '../config/db.js';
import { getRuntime, waitUntil } from '../config/runtime.js';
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

const labels = { blocked: '入口拒绝', empty: '空白响应', app: '页面需脚本验证', in: '已登录', login: '登录页', unknown: '未能确认', error: '请求异常' };
function failureReason(error) {
    if (error?.previewCounts) {
        const [members, teachers, students, classes] = error.previewCounts;
        return '已停止批量删除，匹配关联记录 ' + members + '、教师 ' + teachers + '、学生 ' + students + '、班级 ' + classes;
    }
    if (['无法确认测试班级与账号', '仍有测试记录', '检测班级回执无效', '未确认检测班级操作'].includes(error?.message)) return error.message;
    const status = Number(error?.upstreamStatus || error?.statusCode || error?.status);
    const reason = {
        account_api_timeout: '账号服务超时', account_api_unreachable: '账号服务连接失败',
        account_api_invalid_response: '账号服务回执无效', account_not_found: '未匹配账号',
        OFFICIAL_CLASS_DELETE_FAILED: '平台拒绝删班', OFFICIAL_JUMP_RESULT_FAILURE: '平台拒绝跳转',
        OFFICIAL_JUMP_TOKEN_EXHAUSTED: '平台令牌反复失效',
        OFFICIAL_TRANSPORT_REDIRECT_REJECTED: '平台重定向异常'
    }[error?.code] || '';
    const numeric = Number(error?.details?.resultCode);
    return [reason, status >= 400 && status <= 599 ? 'HTTP ' + status : '', numeric ? '平台代码 ' + numeric : '']
        .filter(Boolean).join(' ');
}
const select = `SELECT id, category, url, sso_method AS ssoMethod, sso_config_id AS configId, class_type AS classType,
    account_api_id AS accountApiId, account_db_name AS accountDbName, account_table_name AS accountTableName,
    account_username_column AS accountUsernameColumn, account_password_column AS passwordColumn,
    account_password_algorithm AS algorithm, manual_credential_enabled AS enabled, class_delete_mapping AS mapping,
    sso_check_key AS checkKey, sso_check_state AS state, sso_check_note AS previousNote FROM competitions`;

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
        // Without a cleanup path a retry can never succeed; end the cleanup state
        // (which blocks every edit and delete) and ask for a manual check instead.
        if (recovery) return ['uncertain', `缺少清理配置，无法自动清理；请人工确认平台上是否残留 ${name} / ${student}`];
        const signal = AbortSignal.timeout(6500);
        let url = new URL(card.url);
        let info = '';
        for (let i = 0; i < 4; i++) {
            const response = await request(url.href, { redirect: 'manual', signal });
            await response.body?.cancel();
            info = '入口 HTTP ' + response.status;
            if (response.status < 300 || response.status >= 400 || !response.headers.has('location')) break;
            url = new URL(response.headers.get('location'), url);
            if (/\/softRegister\b/i.test(url.pathname)) {
                info = '入口转到软件注册页';
                break;
            }
        }
        return ['partial', info + '，' + (reason || '未开启提取密码') + '，未创建测试账号'];
    }
    const api = java ? binding.accountApiConfig : await readAccountManagementConfig(card.accountApiId);
    if (!api?.databaseConnections || !api.deviceId || !api.publicKey || !api.enabled || !api.signingSecret || !card.accountApiId || !card.accountDbName
        || !card.accountTableName || !card.accountUsernameColumn || !card.passwordColumn || !card.algorithm) {
        if (recovery) return ['uncertain', `账号管理 API 绑定不完整，无法自动清理；请人工确认平台上是否残留 ${name} / ${student}`];
        throw new Error('incomplete binding');
    }
    let alternate = false;
    let target;
    const preview = async () => {
        try { return await testClassRows(api, target); }
        catch (error) {
            if (error.statusCode !== 502 || target.exactOnly) throw error;
            target.exactOnly = true;
            return testClassRows(api, target);
        }
    };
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
            const counts = await preview();
            if (counts.some(Boolean)) return ['uncertain', '检测名称存在冲突，未创建账号'];
        }
    }
    const clear = async () => {
        if (!java) {
            const remove = () => deletePlatformClass(config, context, {
                className: name, teacherUserName: name, studentAccountList: [student]
            }, deps);
            // The vendor checks the exact group before each deletion. A
            // timeout may mean it has already deleted this temporary group.
            try { return await remove(); } catch { return remove(); }
        }
        let counts;
        try {
            counts = await preview();
        } catch (error) {
            // An unexpected class size must never trigger a membership-wide
            // delete. Recover only the two random login names; retain the
            // class and a review marker if other members or classes exist.
            const observed = error.previewCounts;
            if (!observed || observed[1] > 1 || observed[2] > 1) throw error;
            const accounts = { ...target, accountsOnly: true };
            const matches = await testClassRows(api, accounts);
            if (matches.some(Boolean)) {
                await testClassRows(api, accounts, false);
                if ((await testClassRows(api, accounts)).some(Boolean)) throw new Error('仍有测试记录');
            }
            // After the two exact matches have gone, remove a uniquely
            // identified class only when the membership check is now empty.
            if (observed[3] !== 1 || target.exactOnly) throw error;
            counts = await testClassRows(api, target);
            if (counts[0] || counts[1] || counts[2]) throw Object.assign(new Error('仍有测试记录'), { previewCounts: counts });
        }
        if (!counts.some(Boolean)) return { deleted: false };
        if (counts[3] !== 1 || counts[1] !== 1) {
            // No broad join when a class or teacher is already absent.
            if (counts[0] > 0 && !counts[1] && !counts[2]) throw Object.assign(new Error('无法确认测试班级与账号'), { previewCounts: counts });
            target.exactOnly = true;
            await testClassRows(api, target);
        }
        await testClassRows(api, target, false);
        if ((await testClassRows(api, target)).some(Boolean)) throw new Error('仍有测试记录');
        return { deleted: counts[3] === 1, exact: target.exactOnly };
    };
    if (recovery) {
        const result = await clear();
        const previous = (card.previousNote || '').split(' · 删班失败')[0].split(' · 清理待核对')[0];
        const outcome = result.deleted ? '已补删测试班级' : '复核未匹配到测试班级';
        return ['uncertain', [previous, outcome].filter(Boolean).join(' · ')];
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
        let changed = await enter(true).catch(() => 'error');
        if (before === 'in' && !['in', 'login'].includes(changed)) {
            const retry = await enter(true).catch(() => 'error');
            if (['login', 'in'].includes(retry)) changed = retry;
        }
        notes.push('改密后' + labels[changed]);
        stage = '恢复原密码';
        await restoreOriginalPassword(...args, issued.originalPasswordCiphertext || '');
        issued = null;
        stage = '恢复后跳转';
        const restored = await enter(true);
        notes.push('恢复后' + labels[restored]);
        verdict = passwordVerdict(before, changed, restored);
    } catch (error) {
        notes.push(stage + '失败 ' + failureReason(error));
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
        } else notes.push(result.exact ? '已按临时名称清理，需核对关联映射' : '已删班');
    } catch (error) {
        notes.push('删班失败 ' + failureReason(error));
        verdict = 'cleanup';
    }
    return [verdict, notes.join(' · ')];
}

export async function runCardCheck(id, recovery = false) {
    const key = crypto.randomUUID().replaceAll('-', '').slice(-16);
    const [claim] = await pool.query(recovery
        ? `UPDATE competitions SET sso_check_state=CASE WHEN sso_check_state='cleanup_retry' THEN 'retrying' ELSE 'recovering' END, sso_check_at=CURRENT_TIMESTAMP
           WHERE id=? AND (sso_check_state IN ('cleanup_retry','cleanup_only') OR (sso_check_state IN ('testing','checking','recovering','retrying') AND sso_check_at < datetime('now','-15 minutes')))`
        : `UPDATE competitions SET sso_check_state=CASE WHEN sso_check_state='new' THEN 'testing' ELSE 'checking' END,
           sso_check_key=?, sso_check_at=CURRENT_TIMESTAMP WHERE id=? AND sso_check_state IN ('queued','new')`,
    recovery ? [id] : [key, id]);
    if (!claim.affectedRows) return;
    const [[card]] = await pool.query(select + ' WHERE id=?', [id]);
    if (!card) return;
    const [state, note] = await inspect(card, recovery).catch(error => recovery
        ? ['cleanup', [card.previousNote?.split(' · 清理待核对')[0], '清理待核对 ' + failureReason(error)].filter(Boolean).join(' · ').slice(-350)] : ['uncertain', '入口或清理配置预检失败，未创建账号 ' + failureReason(error)]);
    // Never copy the test teacher's password into the real card. Existing
    // issued credentials keep their restore policy until they are consumed.
    const [saved] = await pool.query(`UPDATE competitions SET sso_check_state=?, sso_check_note=?, sso_check_at=CURRENT_TIMESTAMP,
        restore_original_password_before_sso=CASE
            WHEN ?='required' THEN 1
            WHEN ?='compatible' AND NOT EXISTS (SELECT 1 FROM user_manual_teacher_credentials WHERE competition_id=competitions.id) THEN 0
            ELSE restore_original_password_before_sso END
        WHERE id=? AND sso_check_key=? AND sso_check_state=?`,
    [state, note, state, state, id, card.checkKey, card.state]);
    if (saved.affectedRows && recovery && state === 'uncertain' && card.state === 'retrying') {
        await pool.query(`UPDATE competitions SET sso_check_state='queued', sso_check_note=NULL
            WHERE id=? AND sso_check_key=? AND sso_check_state='uncertain'`, [id, card.checkKey]);
        await dispatchCheck(id);
    }
}

// Keep each card in a separate Worker invocation with its own outbound
// request budget. D1 remains the source of truth for claiming each job.
async function dispatchCheck(id, recovery = false) {
    const queue = getRuntime().env.CARD_CHECKS;
    if (queue) return queue.send({ id, recovery });
    return runCardCheck(id, recovery);
}

export function startCardCheck(id, recovery = false) {
    waitUntil(dispatchCheck(id, recovery).catch(() => console.error('卡片检测中断', id)));
}

export async function drainCardChecks() {
    const [rows] = await pool.query(`SELECT id, sso_check_state AS state FROM competitions
        WHERE sso_check_state IN ('queued','new','cleanup_retry','cleanup_only') OR (sso_check_state IN ('testing','checking','recovering','retrying')
        AND sso_check_at < datetime('now','-15 minutes')) ORDER BY id DESC LIMIT 50`);
    const queue = getRuntime().env.CARD_CHECKS;
    const messages = rows.map(({ id, state }) => ({ body: { id, recovery: !['queued', 'new'].includes(state) } }));
    if (messages.length && queue) await queue.sendBatch(messages);
    else for (const { body } of messages) await runCardCheck(body.id, body.recovery);
    return {};
}
