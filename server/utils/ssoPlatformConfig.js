import pool from '../config/db.js';
import { getRuntime } from '../config/runtime.js';
import { mapCardAddressToOfficialConfig } from './officialCompat/cardAddress.js';
import { defaultSsoAllowsHttp, parseSsoConfig, readDefaultSsoConfigs } from './ssoConfigurations.js';

export const ALLOWED_METHODS = new Set([
    'java', 'net', 'marketing', 'commerce',
    'managementAccounting', 'crossBorderCommerce', 'enterpriseManagement', 'direct', 'paasV2'
]);

// The Worker composition root may provide isolate-scoped token stores for
// all requests.  Route/unit tests that do not run inside the Worker runtime
// intentionally receive no override and therefore keep request-local state.
export function officialDependencyOverrides() {
    try {
        const { officialTokenStore, paasV2TokenStore } = getRuntime();
        return { officialTokenStore, paasV2TokenStore };
    } catch {
        return {};
    }
}

function withMethodDefaults(method, stored, classType) {
    return {
        className: '默认班级',
        teacherUserName: 'teacher',
        roleName: 'student',
        loginRole: 'student',
        flag: '1',
        trainOrExam: 'train',
        classPrefix: 'mc',
        teacherPrefix: 'mc',
        studentPrefix: 'mcs',
        studentSuffix: '1',
        expertPrefix: 'mcpw',
        ...stored,
        method,
        ...(classType ? { classType: Number(classType) } : {}),
        allowHttp: defaultSsoAllowsHttp(stored)
    };
}

export async function resolvePlatformConfig({ configId, method, classType }, context = {}, { preferBoundConfig = false } = {}) {
    let record = null;
    let config = null;
    const exactBinding = preferBoundConfig && configId;

    if (method && !exactBinding && (method !== 'paasV2' || !configId)) {
        if (!ALLOWED_METHODS.has(method)) {
            const error = new Error('不支持的免密登录方式');
            error.status = 400;
            throw error;
        }
        const resolved = (await readDefaultSsoConfigs()).get(method);
        record = resolved?.record || null;
        config = withMethodDefaults(method, resolved?.config, classType);
    } else if (configId) {
        const [rows] = await pool.query('SELECT * FROM sso_configs WHERE id = ?', [configId]);
        if (!rows.length) {
            const error = new Error('免密登录配置不存在');
            error.status = 404;
            throw error;
        }
        record = rows[0];
        config = { ...parseSsoConfig(record), ...(classType ? { classType: Number(classType) } : {}) };
        if (exactBinding && (!ALLOWED_METHODS.has(config.method) || (method && method !== config.method))) {
            throw Object.assign(new Error('系统免密配置已变更，请重新选择'), { status: 409 });
        }
        if (method === 'paasV2' && config.method !== 'paasV2') {
            throw Object.assign(new Error('该智能体任务绑定了无效的免密配置'), { status: 409 });
        }
        // Archived test configs (canaryOnly) are never used for launches.
        if (config.canaryOnly === true) {
            const error = new Error('该免密配置为已归档的测试配置，不能用于启动');
            error.status = 403;
            throw error;
        }
        if (exactBinding) config = withMethodDefaults(config.method, config, classType);
    } else {
        const error = new Error('请选择一种免密登录方式');
        error.status = 400;
        throw error;
    }

    const storedEffectiveConfig = { ...config, baseUrl: config.baseUrl || record?.base_url || '' };
    const effectiveConfig = context && Object.prototype.hasOwnProperty.call(context, 'cardUrl')
        ? mapCardAddressToOfficialConfig(storedEffectiveConfig, context.cardUrl)
        : storedEffectiveConfig;
    return { record, config, effectiveConfig };
}
