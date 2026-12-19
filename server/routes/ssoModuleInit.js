import crypto from 'crypto';
import pool from '../config/db.js';
import { getEnv } from '../config/runtime.js';
import { authMiddleware } from '../middleware/auth.js';
import { assertCompetitionAccess } from '../utils/accessControl.js';
import { describePlatformFailure } from '../utils/officialCompat/failureCause.js';
import { initializePlatformModule } from '../utils/platformJumpDispatcher.js';
import { normalizeRole, ROLES } from '../utils/roleAccess.js';

const MODULE_INIT_TOKEN_TTL_MS = 15 * 60 * 1000;
const DEFAULT_MODULE_INIT_TIMEOUT_MS = 120_000;

function moduleInitTimeoutMs() {
    const configured = Number(getEnv('SSO_MODULE_INIT_TIMEOUT_MS'));
    return Number.isFinite(configured) && configured >= 30_000 && configured <= 300_000
        ? configured
        : DEFAULT_MODULE_INIT_TIMEOUT_MS;
}

// Upstream platform failures (OFFICIAL_* codes) are a bad gateway, not a McGo server error.
export function platformErrorStatus(error) {
    for (const value of [error?.status, error?.statusCode]) {
        if (Number(value) >= 400 && Number(value) < 600) return Number(value);
    }
    return String(error?.code || '').startsWith('OFFICIAL_') ? 502 : 500;
}

/**
 * The answer for a failed platform action outside the launch flow. A business
 * 4xx keeps its words; a classified platform failure names its cause and whose
 * side it is. Launch wording ("这次登录") does not fit these actions, so a
 * refusal keeps the action's own words plus the platform's reason.
 * The full description (with platformDetail) goes to the system log only.
 */
export function platformFailureReply(req, error, fallback) {
    const status = platformErrorStatus(error);
    const own = error?.message || fallback;
    const described = status >= 500 ? describePlatformFailure(error) : null;
    if (!described) return { status, body: { error: own } };
    if (described.cause === 'platform_unknown') {
        req.systemLog = { details: { failure: described } };
        return { status, body: { error: own } };
    }
    req.systemLog = { message: described.title, details: { failure: described } };
    const message = described.cause !== 'platform_rejected' ? described.message
        : `${own}${described.platformMessage ? `：${described.platformMessage}` : '，竞赛平台没有说明原因'}`;
    // A plain 500 is masked for non-administrators, which would hide the reason.
    return { status: Math.max(described.status, 502), body: { error: message, cause: described.cause, side: described.side } };
}

function moduleInitializerOnly(req, res, next) {
    const role = normalizeRole(req.user?.role);
    if (![ROLES.ADMIN, ROLES.SUPER_ADMIN].includes(role)) {
        return res.status(403).json({ error: '需要管理员或超级管理员权限' });
    }
    next();
}

export function attachSsoModuleInitRoutes(router, { resolvePlatformConfig, officialDependencyOverrides }) {
    router.post('/module/init/confirm', authMiddleware, moduleInitializerOnly, async (req, res) => {
        try {
            const competitionId = Number(req.body?.competitionId);
            if (!Number.isInteger(competitionId) || competitionId < 1) {
                return res.status(400).json({ error: '竞赛卡片无效' });
            }
            const [cards] = await pool.query(
                'SELECT sso_method AS ssoMethod FROM competitions WHERE id = ?',
                [competitionId]
            );
            if (!cards.length) return res.status(404).json({ error: '竞赛卡片不存在' });
            // Issuing a token replaces any pending one, so it needs the same card access as the wipe itself.
            await assertCompetitionAccess(req.user, competitionId);
            if (cards[0].ssoMethod !== 'java') {
                return res.status(400).json({ error: '当前接入方式不支持模块初始化' });
            }

            const token = crypto.randomBytes(32).toString('hex');
            const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
            const expiresAt = new Date(Date.now() + MODULE_INIT_TOKEN_TTL_MS).toISOString();
            await pool.query(
                `INSERT INTO module_init_confirmations (competition_id, token_hash, expires_at)
                 VALUES (?, ?, ?)
                 ON CONFLICT(competition_id) DO UPDATE SET
                     token_hash = excluded.token_hash,
                     expires_at = excluded.expires_at,
                     created_at = CURRENT_TIMESTAMP`,
                [competitionId, tokenHash, expiresAt]
            );
            return res.json({ success: true, confirmToken: token, expiresAt });
        } catch (error) {
            const status = Number(error.status) >= 400 && Number(error.status) < 500 ? Number(error.status) : 500;
            if (status === 500) console.error('[SSO] 申请模块初始化令牌失败：', error.message);
            return res.status(status).json({ error: error.message || '申请模块初始化令牌失败' });
        }
    });

    router.post('/module/init', authMiddleware, moduleInitializerOnly, async (req, res) => {
        try {
            const competitionId = Number(req.body?.competitionId);
            if (!Number.isInteger(competitionId) || competitionId < 1) {
                return res.status(400).json({ error: '竞赛卡片无效' });
            }
            await assertCompetitionAccess(req.user, competitionId);
            const [cards] = await pool.query(
                `SELECT id, url, sso_method AS ssoMethod, sso_config_id AS ssoConfigId, class_type AS classType
                 FROM competitions WHERE id = ?`,
                [competitionId]
            );
            if (!cards.length) return res.status(404).json({ error: '竞赛卡片不存在' });
            const card = cards[0];
            if (card.ssoMethod !== 'java') {
                return res.status(400).json({ error: '当前接入方式不支持模块初始化' });
            }

            const providedToken = typeof req.body?.confirmToken === 'string' && req.body.confirmToken.trim() !== ''
                ? req.body.confirmToken.trim()
                : '';
            if (!providedToken) {
                return res.status(403).json({ error: '缺少模块初始化确认令牌，请先通过 /module/init/confirm 申请' });
            }
            const tokenHash = crypto.createHash('sha256').update(providedToken).digest('hex');
            const [consumed] = await pool.query(
                `DELETE FROM module_init_confirmations
                 WHERE competition_id = ? AND token_hash = ? AND expires_at > ?`,
                [competitionId, tokenHash, new Date().toISOString()]
            );
            if (consumed.affectedRows === 0) {
                return res.status(403).json({ error: '模块初始化确认令牌无效、已过期或已使用' });
            }

            const context = { user: req.user, cardUrl: card.url, loginRole: 'teacher', studentIndex: null };
            const { effectiveConfig } = await resolvePlatformConfig({
                configId: card.ssoConfigId,
                method: card.ssoMethod,
                classType: card.classType
            }, context);
            await initializePlatformModule(effectiveConfig, context, {
                ...officialDependencyOverrides(),
                moduleInitTimeoutMs: moduleInitTimeoutMs()
            });
            // Module init wipes every class, account and score on this platform
            // instance, so no user's "account ready" state for this card is true any more.
            await pool.batch([
                [`INSERT INTO user_class_removals (user_id, competition_id, removed_at)
                  VALUES (?, ?, CURRENT_TIMESTAMP)
                  ON CONFLICT(user_id, competition_id) DO UPDATE SET removed_at = CURRENT_TIMESTAMP`,
                [req.user.id, competitionId]],
                ['DELETE FROM user_platform_account_status WHERE competition_id = ?', [competitionId]],
                ['DELETE FROM user_competition_expert_student_bindings WHERE competition_id = ?', [competitionId]],
                ['DELETE FROM user_manual_teacher_credentials WHERE competition_id = ?', [competitionId]]
            ]);
            return res.json({ success: true, initialized: true });
        } catch (error) {
            console.error('[SSO] 模块初始化失败：', error.message);
            const { status, body } = platformFailureReply(req, error, '模块初始化失败');
            return res.status(status).json(body);
        }
    });
}
