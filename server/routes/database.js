import express from '../compat/express.js';
import pool, { getDatabaseConfig, testDatabaseConfig } from '../config/db.js';
import { authMiddleware, adminOnly } from '../middleware/auth.js';
import { BRAND_NAME } from '../../src/constants/brand.js';

const router = express.Router();

router.get('/status', authMiddleware, adminOnly, async (_req, res) => {
    const started = Date.now();
    try {
        const [[versionRows], [tableRows]] = await Promise.all([
            pool.query("SELECT 'D1 SQLite' AS version, 'marchcenter-db' AS databaseName"),
            pool.query("SELECT COUNT(*) AS tableCount FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        ]);
        res.json({
            connected: true,
            latencyMs: Date.now() - started,
            ...getDatabaseConfig(),
            ...versionRows[0],
            serverHost: 'Cloudflare D1',
            tableCount: Number(tableRows[0]?.tableCount || 0),
            sizeMb: null
        });
    } catch (error) {
        res.status(503).json({ connected: false, ...getDatabaseConfig(), error: error.message });
    }
});

router.post('/test', authMiddleware, adminOnly, async (_req, res) => {
    try {
        const result = await testDatabaseConfig();
        res.json({ success: true, latencyMs: result.latencyMs, version: result.version, databaseName: result.databaseName });
    } catch (error) {
        res.status(503).json({ success: false, error: error.message || 'D1 连接测试失败' });
    }
});

router.put('/config', authMiddleware, adminOnly, async (_req, res) => {
    res.status(400).json({
        success: false,
        error: 'D1 连接由 wrangler.jsonc 中的 DB binding 管理，网页端不能修改主机、端口或密码'
    });
});

function identifier(value) {
    return `"${String(value).replace(/"/g, '""')}"`;
}

function sqlValue(value) {
    if (value === null || value === undefined) return 'NULL';
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
        const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer);
        return `X'${[...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('')}'`;
    }
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
    if (typeof value === 'boolean') return value ? '1' : '0';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    // Wrangler refuses any file whose text contains "BEGIN TRANSACTION", even
    // inside a string literal, so split that word with SQL concatenation.
    return `'${text.replace(/'/g, "''").replace(/TRANSACTION/g, "TRANS' || 'ACTION")}'`;
}

// Application tables in parent-first order. Restore clears them in reverse order.
const BACKUP_TABLES = [
    'users', 'revoked_sessions', 'classes', 'sso_configs', 'competitions',
    'system_configs', 'system_initialization', 'login_attempts', 'd1_locks',
    'logo_library', 'user_manual_teacher_credentials', 'wallpaper_library',
    'login_verification_codes', 'registration_verification_codes',
    'content_revisions', 'user_workflow_status', 'user_access_policies',
    'user_permissions', 'user_competition_time_rules',
    'user_platform_account_status', 'user_competition_student_accounts',
    'user_competition_expert_accounts', 'user_competition_expert_student_bindings',
    'user_class_removals', 'user_login_locations',
    'paas_v2_platforms', 'paas_v2_catalogs', 'user_agent_task_results', 'user_agent_task_best_scores', 'agent_score_wait_stats',
    'announcements', 'user_gifts', 'ai_settings',
    'support_tickets', 'support_ticket_messages', 'support_ticket_attachments',
    'support_chat_conversations', 'support_chat_messages', 'support_chat_attachments', 'support_chat_options',
    'support_chat_knowledge', 'support_chat_knowledge_revision',
    'competition_events', 'competition_event_teachers',
    'simulation_races', 'simulation_modules', 'simulation_invites', 'simulation_entries', 'simulation_judges'
];

// D1 rejects any single SQL statement over 100,000 bytes; stay well below it.
const STATEMENT_BYTES = 90_000;
// 15,000 characters stay under the limit even when every one is 4 UTF-8 bytes.
const VALUE_PART_CHARS = 15_000;
const STAGING_TABLE = identifier('mc_backup_value_parts');
const encoder = new TextEncoder();
const byteSize = text => encoder.encode(text).byteLength;

/** Tables to back up: the known parent-first order, then any newer table. */
async function backupTableNames() {
    const [rows] = await pool.query(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT IN ('d1_migrations', 'mc_backup_value_parts')"
    );
    const present = new Set(rows.map(row => row.name));
    const known = BACKUP_TABLES.filter(name => present.has(name));
    return [...known, ...[...present].filter(name => !BACKUP_TABLES.includes(name)).sort()];
}

/**
 * Splits a text value too large for one statement into staged parts and
 * returns the expression that reassembles it inside the INSERT.
 */
function stagedValue(value, key, append) {
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    const characters = [...text];
    for (let part = 0, start = 0; start < characters.length; part += 1, start += VALUE_PART_CHARS) {
        append(`INSERT INTO ${STAGING_TABLE} (value_key, part, value) VALUES (${key}, ${part}, ${sqlValue(characters.slice(start, start + VALUE_PART_CHARS).join(''))});\n`);
    }
    return `(SELECT COALESCE(group_concat(value, ''), '') FROM (SELECT value FROM ${STAGING_TABLE} WHERE value_key = ${key} ORDER BY part))`;
}

router.post('/backup', authMiddleware, adminOnly, async (_req, res) => {
    try {
        const maxBytes = 20 * 1024 * 1024;
        const chunks = [];
        let byteLength = 0;
        const append = chunk => {
            byteLength += byteSize(chunk);
            if (byteLength > maxBytes) {
                throw new Error('在线数据备份超过 20MB，请使用 npm run db:export:remote 导出完整 D1 数据');
            }
            chunks.push(chunk);
        };
        const tables = await backupTableNames();
        // One batch runs as one D1 transaction, so every table comes from the
        // same moment and child rows never outlive the parents they reference.
        const snapshot = await pool.batch(tables.map(name => [`SELECT * FROM ${identifier(name)} ORDER BY rowid`]));
        append(`-- ${BRAND_NAME} Cloudflare D1 data backup\n`);
        append('-- Apply all D1 migrations before importing this file.\n');
        append('-- Import: npx wrangler d1 execute DB --remote --file <this file>\n');
        append('-- Wallpaper images, cover images and support attachment files live in R2 and are not included.\n');
        append(`-- Generated: ${new Date().toISOString()}\n`);
        // D1 rejects BEGIN/COMMIT/SAVEPOINT and ignores PRAGMA foreign_keys.
        // Wrangler applies the file as one unit; deferring foreign keys lets
        // the clear-then-insert order run inside that unit.
        append('PRAGMA defer_foreign_keys = true;\n\n');
        for (const tableName of [...tables].reverse()) {
            append(`DELETE FROM ${identifier(tableName)};\n`);
        }
        append('\n');
        const stagingAt = chunks.length;
        let stagedValues = 0;
        tables.forEach((tableName, tableIndex) => {
            const rows = snapshot[tableIndex]?.rows || [];
            if (!rows.length) return;
            const names = Object.keys(rows[0]);
            const head = `INSERT INTO ${identifier(tableName)} (${names.map(identifier).join(', ')}) VALUES\n`;
            const budget = STATEMENT_BYTES - byteSize(head) - 4;
            let tuples = [];
            let tupleBytes = 0;
            const flush = () => {
                if (tuples.length) append(`${head}${tuples.join(',\n')};\n\n`);
                tuples = [];
                tupleBytes = 0;
            };
            for (const row of rows) {
                const literals = names.map(name => sqlValue(row[name]));
                let tuple = `(${literals.join(', ')})`;
                if (byteSize(tuple) > budget) {
                    // Stage the largest text values until the row fits one statement.
                    const order = names.map((_, index) => index)
                        .sort((left, right) => literals[right].length - literals[left].length);
                    for (const index of order) {
                        if (byteSize(`(${literals.join(', ')})`) <= budget) break;
                        const value = row[names[index]];
                        if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
                            throw new Error(`${tableName}.${names[index]} 的二进制数据过大，请使用 npm run db:export:remote 导出`);
                        }
                        stagedValues += 1;
                        literals[index] = stagedValue(value, stagedValues, append);
                    }
                    tuple = `(${literals.join(', ')})`;
                }
                const size = byteSize(tuple) + 2;
                if (tuples.length && tupleBytes + size > budget) flush();
                tuples.push(tuple);
                tupleBytes += size;
            }
            flush();
        });
        if (stagedValues) {
            chunks.splice(stagingAt, 0, `CREATE TABLE IF NOT EXISTS ${STAGING_TABLE} (value_key INTEGER NOT NULL, part INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY (value_key, part));\nDELETE FROM ${STAGING_TABLE};\n\n`);
            append(`DROP TABLE ${STAGING_TABLE};\n`);
        }
        append('PRAGMA defer_foreign_keys = false;\n');
        const output = chunks.join('');
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        res.setHeader('Content-Type', 'application/sql; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${BRAND_NAME}-d1-data-${timestamp}.sql"`);
        res.setHeader('Cache-Control', 'no-store');
        res.send(output);
    } catch (error) {
        if (!res.headersSent) res.status(500).json({ error: error.message || 'D1 数据备份失败' });
    }
});

export default router;
