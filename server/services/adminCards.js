import pool from '../config/db.js';
import { parseAccessWindow } from '../utils/accessWindow.js';
import { assertCompetitionAccess } from '../utils/accessControl.js';

const invalid = message => Object.assign(new Error(message), { status: 400 });

function text(value, label, max, fallback = '') {
    const result = String(value ?? '').trim() || fallback;
    if (result.length > max) throw invalid(`${label}不能超过 ${max} 个字`);
    return result;
}

function linkOf(value) {
    let url;
    try { url = new URL(String(value || '').trim()); } catch { throw invalid('请填写完整的 http:// 或 https:// 跳转链接'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href.length > 2000) {
        throw invalid('跳转链接只支持不含账号密码的 http:// 或 https:// 地址');
    }
    return url.href;
}

function iconOf(value) {
    const icon = String(value || '').trim();
    if (!icon || /^sys:[\w-]{1,40}$/.test(icon)) return icon;
    if (/^https:\/\/\S{1,2000}$/.test(icon)) return icon;
    if (icon.length <= 140_000 && /^data:image\/(?:png|jpeg|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/.test(icon)) return icon;
    throw invalid('图标只支持系统图标、https 图片地址或 100KB 以内的图片');
}

const colorOf = (value, fallback) => (/^[\w-]{1,30}$/.test(String(value || '')) ? String(value) : fallback);

function displayFields(data, cardStyle, stored = {}) {
    // Text or an icon a super administrator saved may be left as it is.
    const description = String(data.description ?? '') === stored.description ? stored.description : text(data.description, '简短描述', 500);
    const icon = data.customIcon && data.customIcon === stored.icon ? stored.icon : iconOf(data.customIcon);
    const title = text(data.title, '竞赛名称', 100);
    if (!title) throw invalid('请填写竞赛名称');
    const { unlockTime, lockTime } = parseAccessWindow(data);
    return [
        title, text(data.category, '分类', 50, '默认'), text(data.statusText, '状态文字', 30, '长期开放'),
        description, colorOf(data.color, 'blue'), icon,
        colorOf(data.logoBackground, 'transparent'), cardStyle, unlockTime, lockTime
    ];
}

/**
 * An administrator's own card: a plain link, or another entry to a free-login card
 * they were granted. They cannot point platform credentials at a new address, so the
 * address and login method always come from that card. Its class deletion stays with it:
 * this card's end time must not remove a class both cards share.
 */
export async function createAdminCard(user, data, cardStyle) {
    const fields = displayFields(data, cardStyle);
    let login = [null, null, null, null];
    let url;
    if (data.sourceId) {
        const sourceId = Number(data.sourceId);
        await assertCompetitionAccess(user, sourceId);
        const [[source]] = await pool.query(`SELECT url, sso_method AS method, sso_config_id AS configId, class_type AS classType,
            source_competition_id AS sourceId FROM competitions WHERE id = ?`, [sourceId]);
        if (!source?.method || source.method === 'paasV2' || source.sourceId) throw invalid('请选择可免密登录的竞赛卡片');
        url = source.url;
        login = [source.method, source.configId, source.classType, sourceId];
    } else url = linkOf(data.url);
    // Ids only grow, so the administrator's newest card is the one inserted here.
    const newest = '(SELECT MAX(id) FROM competitions WHERE created_by = ?)';
    const results = await pool.batch([
        [`INSERT INTO competitions (title, category, status_text, description, color, custom_icon, logo_background, card_style,
            unlock_time, lock_time, url, sso_method, sso_config_id, class_type, source_competition_id,
            restore_original_password_before_sso, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, CURRENT_TIMESTAMP)`, [...fields, url, ...login, user.id]],
        [`INSERT INTO user_permissions (user_id, competition_id) VALUES (?, ${newest})`, [user.id, user.id]],
        [`INSERT INTO user_access_policies (user_id, configured, updated_at) VALUES (?, 1, CURRENT_TIMESTAMP)
          ON CONFLICT(user_id) DO UPDATE SET configured = 1, updated_at = CURRENT_TIMESTAMP`, [user.id]],
        [`SELECT ${newest} AS id`, [user.id]]
    ]);
    return results.at(-1).rows[0].id;
}

/** The address of a free-login card stays as it is; a plain link can be changed. */
export async function updateAdminCard(user, id, data, cardStyle) {
    const card = await assertOwnCard(user, id);
    const fields = displayFields(data, cardStyle, card);
    const url = card.method ? null : linkOf(data.url);
    const [result] = await pool.query(`UPDATE competitions SET title = ?, category = ?, status_text = ?, description = ?, color = ?,
        custom_icon = ?, logo_background = ?, card_style = ?, unlock_time = ?, lock_time = ?,
        url = CASE WHEN sso_method IS NULL THEN COALESCE(?, url) ELSE url END WHERE id = ? AND created_by = ?`,
    [...fields, url, id, user.id]);
    if (!result.affectedRows) throw Object.assign(new Error('竞赛不存在'), { status: 404 });
}

export async function assertOwnCard(user, id) {
    const [[card]] = await pool.query(`SELECT id, sso_method AS method, description, custom_icon AS icon
        FROM competitions WHERE id = ? AND created_by = ?`, [id, user.id]);
    if (!card) throw Object.assign(new Error('只能管理自己创建的竞赛卡片'), { status: 403 });
    return card;
}
