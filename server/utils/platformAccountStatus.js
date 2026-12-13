import pool from '../config/db.js';

export async function isPlatformAccountReady(userId, competitionId, loginRole, studentIndex = 1) {
    const [rows] = await pool.query(
        `SELECT 1 FROM user_platform_account_status
         WHERE user_id = ? AND competition_id = ? AND login_role = ? AND student_index = ? LIMIT 1`,
        [userId, competitionId, loginRole === 'teacher' ? 'teacher' : 'student', Number(studentIndex) || 1]
    );
    return rows.length > 0;
}

/** The owner whose platform class a user's accounts are made in: their teacher, or themselves. */
export function classOwnerOf(user) {
    return user?.classTeacherUsername || user?.username || null;
}

/**
 * Record that a user's platform account on a card is ready. `classOwner` is
 * the owner of the platform class it was made in; it is kept from the first
 * time, because a student moved to another class keeps the same account.
 */
export async function markPlatformAccountReady(userId, competitionId, loginRole, studentIndex = 1, binding, classOwner = null, batchStudents = null) {
    const values = [userId, competitionId];
    const agentBound = binding?.ssoMethod === 'paasV2';
    // One statement publishes the entire verified batch. Abort if an account
    // was removed/replaced during the remote check, or the card was rebound.
    let selection = 'SELECT ?, ?, ?, ?, ?';
    let batchJson;
    if (batchStudents) {
        if (!binding || agentBound || loginRole !== 'teacher') throw new TypeError('批量检查需要教师卡片绑定');
        const rows = [{ loginRole: 'teacher', studentIndex: 1 },
            ...batchStudents.map(student => ({ ...student, loginRole: 'student' }))];
        batchJson = JSON.stringify(rows);
        values.push(classOwner, batchJson);
        selection = `SELECT ?, ?, json_extract(value, '$.loginRole'), json_extract(value, '$.studentIndex'), ?
                     FROM json_each(?)`;
    } else {
        values.push(loginRole === 'teacher' ? 'teacher' : 'student', Number(studentIndex) || 1, classOwner);
    }
    const source = binding ? `${selection} WHERE EXISTS (
        SELECT 1 FROM competitions WHERE id = ? AND url IS ? AND sso_config_id IS ? AND sso_method IS ? AND class_type IS ?
        ${agentBound ? "AND NULLIF(paas_v2_plug_flag, '') IS ? AND NULLIF(paas_v2_software_unique, '') IS ?" : ''}
    )${batchStudents ? ` AND NOT EXISTS (
        SELECT 1 FROM json_each(?) j
        WHERE json_extract(j.value, '$.studentIndex') > 1 AND NOT EXISTS (
            SELECT 1 FROM user_competition_student_accounts a WHERE a.user_id = ? AND a.competition_id = ?
            AND a.status = 'ready' AND a.student_index = json_extract(j.value, '$.studentIndex')
            AND a.account_name = json_extract(j.value, '$.accountName')
        )
    )` : ''}` : 'VALUES (?, ?, ?, ?, ?)';
    if (binding) {
        values.push(competitionId, binding.url, binding.ssoConfigId, binding.ssoMethod, binding.classType);
        if (batchStudents) values.push(batchJson, userId, competitionId);
        if (agentBound) values.push(binding.paasV2PlugFlag || null, binding.paasV2SoftwareUnique || null);
    }
    const [result] = await pool.query(
        `INSERT INTO user_platform_account_status
            (user_id, competition_id, login_role, student_index, class_owner_username)
         ${source}
         ON CONFLICT(user_id, competition_id, login_role, student_index) DO UPDATE SET
            ready_at = CURRENT_TIMESTAMP,
            class_owner_username = COALESCE(user_platform_account_status.class_owner_username, excluded.class_owner_username)`,
        values
    );
    return result.affectedRows > 0;
}

export async function clearPlatformAccountStatusForUser(userId) {
    await pool.query('DELETE FROM user_platform_account_status WHERE user_id = ?', [userId]);
}
