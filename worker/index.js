import { AGENT_SWEEP_CRON, runAgentSweep, sweepAgentScores, syncDueScores } from '../server/services/simulationScores.js';
import express from '../server/compat/express.js';
import { allowedOrigins } from '../server/config/allowedOrigins.js';
import { getEnv, runWithRuntime } from '../server/config/runtime.js';
import pool from '../server/config/db.js';
import { createOfficialTokenStore, PAAS_V2_TOKEN_TTL_MS } from '../server/utils/officialCompat/tokenStore.js';
import { BRAND_NAME } from '../src/constants/brand.js';
import { legacyRaceUrl } from '../src/utils/raceRoute.js';

import authRoutes from '../server/routes/auth.js';
import competitionRoutes from '../server/routes/competitions.js';
import competitionEventsRoutes from '../server/routes/competitionEvents.js';
import userRoutes from '../server/routes/users.js';
import ssoRoutes from '../server/routes/sso.js';
import ssoConfigRoutes from '../server/routes/ssoConfig.js';
import siteConfigRoutes from '../server/routes/siteConfig.js';
import contentRoutes from '../server/routes/content.js';
import aiRoutes from '../server/routes/ai.js';
import databaseRoutes from '../server/routes/database.js';
import accountManagementRoutes from '../server/routes/accountManagement.js';
import logoLibraryRoutes from '../server/routes/logoLibrary.js';
import wallpaperRoutes from '../server/routes/wallpapers.js';
import emailSettingsRoutes from '../server/routes/emailSettings.js';
import paasV2Routes from '../server/routes/paasV2.js';
import mapRoutes from '../server/routes/map.js';
import ticketRoutes from '../server/routes/tickets.js';
import supportChatRoutes from '../server/routes/supportChat.js';
import { cleanDeletedUserAttachments, isAttachmentForm, MAX_ATTACHMENT_REQUEST_BYTES } from '../server/utils/privateAttachments.js';
import { syncLatestBingWallpaper } from '../server/services/wallpaperService.js';
import { drainCardChecks, runCardCheck } from '../server/services/cardChecks.js';
import { EXPIRY_CLEANUP_CRON, runCompetitionExpiryCleanup } from '../server/services/competitionExpiryCleanup.js';
import { pruneAccountClassDeletions, runAccountClassDeletions } from '../server/services/accountClassCleanup.js';
import systemLogRoutes from '../server/routes/systemLogs.js';
import { pruneSystemLogs, recordServerError, writeSystemLog } from '../server/services/systemLogs.js';

const app = express();
// This is a request-independent, best-effort optimization cache.  It is
// passed explicitly through the runtime context; correctness never depends
// on its survival because an evicted isolate simply fetches a new token.
const workerOfficialTokenStore = createOfficialTokenStore();
const workerPaasV2TokenStore = createOfficialTokenStore({
    ttlMs: PAAS_V2_TOKEN_TTL_MS,
    maxEntries: 1024
});
app.use('/api/auth', authRoutes);
app.use('/api/competitions', competitionRoutes);
app.use('/api/competition-events', competitionEventsRoutes);
app.use('/api/users', userRoutes);
app.use('/api/sso', ssoRoutes);
app.use('/api/sso-config', ssoConfigRoutes);
app.use('/api/config/site', siteConfigRoutes);
app.use('/api/content', contentRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/database', databaseRoutes);
app.use('/api/account-management', accountManagementRoutes);
app.use('/api/logo-library', logoLibraryRoutes);
app.use('/api/wallpapers', wallpaperRoutes);
app.use('/api/email-settings', emailSettingsRoutes);
app.use('/api/paas-v2', paasV2Routes);
app.use('/api/map', mapRoutes);
app.use('/api/tickets', ticketRoutes);
app.use('/api/support-chat', supportChatRoutes);
app.use('/api/system-logs', systemLogRoutes);
app.get('/api/health', (_req, res) => res.json({ ok: true, runtime: 'cloudflare-workers', database: 'd1' }));
app.get('/api/ready', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('CDN-Cache-Control', 'no-store');
    try {
        await pool.query(`SELECT EXISTS (SELECT 1 FROM users),
            EXISTS (SELECT sso_check_state FROM competitions), EXISTS (SELECT saved_original FROM user_manual_teacher_credentials),
            EXISTS (SELECT 1 FROM user_agent_task_results),
            EXISTS (SELECT catalog_generation FROM paas_v2_platforms),
            EXISTS (SELECT 1 FROM revoked_sessions), EXISTS (SELECT 1 FROM support_tickets),
            EXISTS (SELECT 1 FROM support_ticket_messages), EXISTS (SELECT 1 FROM support_ticket_attachments),
            EXISTS (SELECT generation, due_at FROM private_attachment_cleanup),
            EXISTS (SELECT 1 FROM support_chat_conversations), EXISTS (SELECT 1 FROM support_chat_messages),
            EXISTS (SELECT 1 FROM support_chat_attachments), EXISTS (SELECT 1 FROM support_chat_options),
            EXISTS (SELECT 1 FROM support_chat_knowledge), EXISTS (SELECT revision FROM support_chat_knowledge_revision WHERE id = 1),
            EXISTS (SELECT opened_at, scheduled_start_at, class_name, platform_sso_method, platform_sso_config_id, platform_identity_at, student_account_scope FROM competition_events),
            EXISTS (SELECT platform_student_name, platform_student_key FROM competition_event_teachers),
            EXISTS (SELECT marks FROM simulation_judges), EXISTS (SELECT published_at, scores_hidden FROM simulation_races), EXISTS (SELECT ready_at, look, notes FROM simulation_modules),
            EXISTS (SELECT accepted_at FROM simulation_invites), EXISTS (SELECT entered_at, score_milli, score_status, checked_at FROM simulation_entries)`);
        return res.json({ ready: true });
    } catch {
        return res.status(503).json({ ready: false });
    }
});
app.get('/api/version', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('CDN-Cache-Control', 'no-store');
    return res.json({ commit: getEnv('APP_COMMIT_SHA') || null });
});

/**
 * A plain-HTTP request to a host the site is served on over HTTPS (one of the
 * allowed https:// origins). Such a page would call the API from an http://
 * origin, which the API refuses, so nobody could log in from it.
 */
function isInsecureSiteRequest(url, env) {
    return url.protocol === 'http:' && allowedOrigins(env).has(`https://${url.host}`);
}

/**
 * Where a page opened on the Worker's workers.dev address is sent: the site's
 * own https origin (the first in CORS_ORIGINS). The page would work there but
 * every login from it would be refused, as its origin is not allowed.
 */
function canonicalSiteUrl(url, env) {
    if (!url.hostname.endsWith('.workers.dev') || url.pathname.startsWith('/api/')) return null;
    const allowed = allowedOrigins(env);
    // A workers.dev address that is itself allowed (a deployment without its own domain) is the site.
    if (allowed.has(url.origin)) return null;
    const site = [...allowed].find(origin => origin.startsWith('https://'));
    return site && site !== url.origin ? new URL(`${url.pathname}${url.search}${url.hash}`, site).toString() : null;
}

function withSecurityHeaders(response, request, env) {
    const headers = new Headers(response.headers);
    const url = new URL(request.url);
    // Browsers keep to HTTPS for a year once they have seen the site over it.
    if (url.protocol === 'https:' && allowedOrigins(env).has(url.origin)) {
        headers.set('Strict-Transport-Security', 'max-age=31536000');
    }
    if (!headers.has('Content-Security-Policy')) headers.set(
        'Content-Security-Policy',
        [
            "default-src 'self'",
            "base-uri 'self'",
            "object-src 'none'",
            "frame-ancestors 'self'",
            "form-action 'self' https: http:",
            "frame-src https://*.amap.com https://www.openstreetmap.org",
            "script-src 'self' https://static.cloudflareinsights.com https://webapi.amap.com https://*.amap.com",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob: https:",
            "font-src 'self' data:",
            "connect-src 'self' https:",
            "media-src 'self' blob: https:",
            "worker-src 'self' blob:",
            "manifest-src 'self'"
        ].join('; ')
    );
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('X-Frame-Options', 'SAMEORIGIN');
    if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    const origin = request.headers.get('Origin');
    if (origin && allowedOrigins(env).has(origin)) {
        headers.set('Access-Control-Allow-Origin', origin);
        headers.set('Vary', 'Origin');
        headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS');
        headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function withEntryDocumentHeaders(response) {
    const headers = new Headers(response.headers);
    // 入口 HTML 必须重新校验，否则边缘节点可能继续提供引用旧
    // hash chunk 的页面；带 hash 的 JS/CSS 则可以长期 immutable 缓存。
    headers.set('Cache-Control', 'no-store, max-age=0, must-revalidate');
    headers.set('CDN-Cache-Control', 'no-store');
    headers.set('Pragma', 'no-cache');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function wallpaperCacheDebugEnabled(env) {
    // 调试头只应在开发/调试环境输出：wrangler dev（NODE_ENV 未设）默认开启，
    // 生产默认关闭，可通过 WALLPAPER_CACHE_DEBUG=1 临时开启做节点实测。
    return env.WALLPAPER_CACHE_DEBUG === '1' || (env.NODE_ENV || 'development') !== 'production';
}

async function serveWallpaper(request, env, id, ctx) {
    if (!env.WALLPAPERS) {
        const response = Response.json({ error: '壁纸存储尚未配置' }, { status: 503 });
        if (wallpaperCacheDebugEnabled(env)) response.headers.set('X-MarchCenter-Cache', 'R2');
        return response;
    }
    // 严格规范化：只有查询参数恰好等于唯一的 v=<content_hash> 才视为规范
    // URL。无版本、错误版本、正确版本 + 附加参数、重复 v 参数一律 307 到
    // 规范 URL，防止随机查询参数制造无限缓存条目（Worker Cache API 与
    // CDN 默认缓存键都包含完整查询串）。307 显式 no-store，避免未来
    // “Cache Everything”类规则把重定向也缓存下来。先查 D1 取得
    // content_hash（命中路径也仅多一次 ~0.3ms 的 D1 查询，不读 R2）。
    const row = await env.DB.prepare(
        `SELECT object_key, content_type, byte_size, content_hash
         FROM wallpaper_library WHERE id = ?`
    ).bind(id).first();
    if (!row) {
        const response = Response.json({ error: '壁纸不存在' }, { status: 404 });
        if (wallpaperCacheDebugEnabled(env)) response.headers.set('X-MarchCenter-Cache', 'MISS');
        return response;
    }

    const url = new URL(request.url);
    const canonical = new URL(`/api/wallpapers/${id}/content?v=${row.content_hash}`, url.origin);
    if (
        url.searchParams.get('v') !== row.content_hash
        || url.searchParams.size !== 1
    ) {
        return new Response(null, {
            status: 307,
            headers: {
                Location: canonical.toString(),
                'Cache-Control': 'no-store'
            }
        });
    }

    // 边缘缓存：只有严格规范 URL（唯一 v=正确哈希）才允许进入 Cache API，
    // 缓存键即规范 URL，CDN 层缓存键与之完全一致，全链路收敛无碎片。
    const cacheKey = new Request(canonical);
    const cachedResponse = await caches.default.match(cacheKey);
    if (cachedResponse) {
        // Cache API 返回的响应 headers 是 immutable 守卫，不能原地修改；
        // 调试模式下克隆一份再注入 HIT 标记。
        if (!wallpaperCacheDebugEnabled(env)) return cachedResponse;
        const debugResponse = new Response(cachedResponse.body, cachedResponse);
        debugResponse.headers.set('X-MarchCenter-Cache', 'HIT');
        return debugResponse;
    }

    const object = request.method === 'HEAD'
        ? await env.WALLPAPERS.head(row.object_key)
        : await env.WALLPAPERS.get(row.object_key);
    if (!object) {
        const response = Response.json({ error: '壁纸文件不存在' }, { status: 404 });
        if (wallpaperCacheDebugEnabled(env)) response.headers.set('X-MarchCenter-Cache', 'R2');
        return response;
    }

    const headers = new Headers();
    object.writeHttpMetadata(headers);
    headers.set('Content-Type', row.content_type);
    headers.set('Content-Length', String(row.byte_size));
    // s-maxage 让 Cloudflare 边缘缓存该 Worker 响应，避免每个边缘节点
    // 首次访问都回源 R2；max-age 供浏览器本地缓存（URL 含版本参数，内容
    // 变化即 URL 变化，immutable 一年缓存是安全的）。
    headers.set('Cache-Control', 'public, max-age=31536000, s-maxage=31536000, immutable');
    headers.set('Content-Disposition', 'inline');
    headers.set('ETag', object.httpEtag);
    if (wallpaperCacheDebugEnabled(env)) headers.set('X-MarchCenter-Cache', 'MISS');
    if (request.headers.get('If-None-Match') === object.httpEtag) {
        return new Response(null, { status: 304, headers });
    }
    if (request.method === 'HEAD' || !object.body) {
        return new Response(null, { status: 200, headers });
    }
    const [clientBody, cacheBody] = object.body.tee();
    const clientResponse = new Response(clientBody, { status: 200, headers });
    const cacheResponse = new Response(cacheBody, { status: 200, headers });
    // 缓存填充必须在后台执行，不能阻塞当前客户端接收图片流：
    // 立即返回客户端响应，缓存在 waitUntil 中继续，失败也不影响当前请求。
    ctx.waitUntil(
        caches.default.put(cacheKey, cacheResponse).catch(() => {})
    );
    return clientResponse;
}

export default {
    async fetch(request, env, ctx) {
        const services = env.OFFICIAL_TOKEN_CACHE_SCOPE === 'request'
            ? {}
            : {
                officialTokenStore: workerOfficialTokenStore,
                paasV2TokenStore: workerPaasV2TokenStore
            };
        return runWithRuntime(env, ctx, async () => {
            const url = new URL(request.url);
            const origin = request.headers.get('Origin');
            if (isInsecureSiteRequest(url, env)) {
                url.protocol = 'https:';
                // 308 keeps the method and body of an API call.
                return Response.redirect(url.toString(), ['GET', 'HEAD'].includes(request.method) ? 301 : 308);
            }
            const siteUrl = ['GET', 'HEAD'].includes(request.method) ? canonicalSiteUrl(url, env) : null;
            if (siteUrl) return Response.redirect(siteUrl, 302);

            if (request.method === 'OPTIONS') {
                if (origin && !allowedOrigins(env).has(origin)) {
                    return new Response('Origin not allowed', { status: 403 });
                }
                return withSecurityHeaders(new Response(null, { status: 204 }), request, env);
            }

            if (url.pathname.startsWith('/api/')) {
                const wallpaperMatch = url.pathname.match(/^\/api\/wallpapers\/(\d+)\/content$/);
                const contentLength = Number(request.headers.get('Content-Length') || 0);
                // 上传与替换都允许 13MB（路由内部再按 12MB 图面上限校验）；其余 API 1MB。
                const isWallpaperUploadOrReplace = url.pathname === '/api/wallpapers/upload'
                    || /^\/api\/wallpapers\/\d+\/replace$/.test(url.pathname);
                // 工单和客服附件合计 20MB，在路由中也按实际读取量限制。
                const isAttachmentUpload = request.method === 'POST' && (
                    /^\/api\/tickets(?:\/\d+\/messages)?\/?$/.test(url.pathname)
                    || (isAttachmentForm(request) && /^\/api\/support-chat(?:\/conversations\/\d+)?\/messages\/?$/.test(url.pathname))
                );
                const bodyLimit = isAttachmentUpload
                    ? MAX_ATTACHMENT_REQUEST_BYTES
                    : isWallpaperUploadOrReplace
                        ? 13 * 1024 * 1024
                        : 1024 * 1024;
                if (contentLength > bodyLimit) {
                    const limitText = isAttachmentUpload ? '20MB' : bodyLimit > 1024 * 1024 ? '12MB' : '1MB';
                    return withSecurityHeaders(Response.json({ error: `请求内容不能超过 ${limitText}` }, { status: 413 }), request, env);
                }
                if (origin && !allowedOrigins(env).has(origin)) {
                    return withSecurityHeaders(Response.json({ error: 'Origin not allowed by CORS' }, { status: 403 }), request, env);
                }
                if (wallpaperMatch && ['GET', 'HEAD'].includes(request.method)) {
                    const response = await serveWallpaper(request, env, Number(wallpaperMatch[1]), ctx);
                    return withSecurityHeaders(response, request, env);
                }
                // Every 5xx answer goes to the super administrator's log.
                const response = await app.handle(request, { bodyLimitBytes: bodyLimit, onServerError: recordServerError })
                    || Response.json({ error: '接口不存在' }, { status: 404 });
                return withSecurityHeaders(response, request, env);
            }

            // Some browsers and extensions still probe the legacy ICO path even
            // though the document declares an SVG icon. Keep that probe quiet and
            // reuse the canonical brand asset instead of maintaining two icons.
            if (url.pathname === '/favicon.ico' && ['GET', 'HEAD'].includes(request.method)) {
                return withSecurityHeaders(Response.redirect(`${url.origin}/favicon.svg`, 308), request, env);
            }

            // A product opened before the race arena had its own page returns to
            // /?simulation=<raceId>; the arena now lives at /race/<raceId>.
            const legacyRace = ['GET', 'HEAD'].includes(request.method) ? legacyRaceUrl(url) : null;
            if (legacyRace) {
                return withSecurityHeaders(new Response(null, {
                    status: 302, headers: { Location: new URL(legacyRace, url.origin).toString(), 'Cache-Control': 'no-store' }
                }), request, env);
            }

            if (!env.ASSETS) return new Response(`${BRAND_NAME} Worker is running`, { status: 200 });
            const assetResponse = await env.ASSETS.fetch(request);
            if (assetResponse.status !== 404) {
                const entryResponse = url.pathname === '/' || url.pathname === '/index.html'
                    ? withEntryDocumentHeaders(assetResponse)
                    : assetResponse;
                return withSecurityHeaders(entryResponse, request, env);
            }
            // not_found_handling 为 none：只有无文件扩展名的 GET 导航请求才
            // 回退到 SPA 的 index.html；带 hash 的静态资源（/assets/*.js|css）
            // 一律返回真实 404，绝不把 HTML 当脚本/样式交给浏览器。
            if (
                request.method === 'GET'
                && !/\.[A-Za-z0-9_-]{1,10}$/.test(url.pathname)
            ) {
                // Fetch the entry document as "/": asking for /index.html makes
                // the asset handler answer 307 to "/", which dropped the deep
                // path's query (e.g. /dashboard?agentTaskId=5).
                const spaDocument = await env.ASSETS.fetch(new Request(`${url.origin}/`, request));
                return withSecurityHeaders(withEntryDocumentHeaders(spaDocument), request, env);
            }
            return withSecurityHeaders(assetResponse, request, env);
        }, services);
    },

    async queue(batch, env, ctx) {
        if (batch.queue === 'mcgo-score-sweeps') {
            await runWithRuntime(env, ctx, async () => {
                for (const { body } of batch.messages) {
                    // The next minute's sweep or the regular sync covers a failed one.
                    try { await runAgentSweep(body); }
                    catch (error) { console.error('[score sweep]', body?.scores, body?.slice, error?.message || error); }
                }
            });
            return;
        }
        if (batch.queue !== 'mcgo-card-checks') throw new Error('Unexpected queue');
        await runWithRuntime(env, ctx, async () => {
            // One failing check retries only its own message, not the whole batch.
            for (const message of batch.messages) {
                const { body } = message;
                if (!Number.isSafeInteger(body?.id) || body.id <= 0) continue;
                try {
                    await runCardCheck(body.id, body.recovery === true);
                } catch (error) {
                    console.error('[card-check queue]', body.id, error?.message || error);
                    message.retry();
                }
            }
        });
    },

    async scheduled(controller, env, ctx) {
        if (controller?.cron === AGENT_SWEEP_CRON) {
            await runWithRuntime(env, ctx, async () => {
                const summary = await sweepAgentScores();
                if (summary.due) console.log('智能体成绩收尾 completed', summary);
            });
            return;
        }
        if (controller?.cron === EXPIRY_CLEANUP_CRON) {
            await runWithRuntime(env, ctx, async () => {
                // Classes of deleted accounts, then classes whose access ended.
                const jobs = [
                    ['删除账号后清理班级', () => runAccountClassDeletions()],
                    ['到期清理班级', () => runCompetitionExpiryCleanup({ now: controller.scheduledTime || Date.now() })],
                    ['模拟比赛成绩同步', syncDueScores],
                    ['卡片免密检测', drainCardChecks]
                ];
                let failure = null;
                for (const [name, job] of jobs) {
                    try {
                        const summary = await job();
                        if (summary.due || summary.deleted || summary.failed) console.log(`${name} completed`, summary);
                    } catch (error) {
                        failure ||= error;
                        await writeSystemLog({
                            category: 'scheduled', source: `cron ${name}`,
                            message: `${name}任务未能运行：${error.message || error}`, details: { error }
                        });
                    }
                }
                if (failure) throw failure;
            });
            return;
        }
        await runWithRuntime(env, ctx, async () => {
            const names = ['清理已删除用户的附件', '同步必应壁纸', '清理过期日志', '清理放弃的班级删除'];
            const jobs = await Promise.allSettled([
                cleanDeletedUserAttachments(),
                syncLatestBingWallpaper({ selectWhenEnabled: true }),
                pruneSystemLogs(),
                pruneAccountClassDeletions()
            ]);
            if (jobs[1].status === 'fulfilled') {
                const result = jobs[1].value;
                console.log('Bing wallpaper sync completed', {
                    wallpaperId: result.wallpaper?.id,
                    sourceDate: result.wallpaper?.source_date,
                    selected: result.selected
                });
            }
            for (const [index, job] of jobs.entries()) {
                if (job.status !== 'rejected') continue;
                console.error(`Scheduled job failed: ${names[index]}`, job.reason);
                await writeSystemLog({
                    category: 'scheduled', source: `cron ${names[index]}`,
                    message: `${names[index]}失败：${job.reason?.message || job.reason}`, details: { error: job.reason }
                });
            }
            const failed = jobs.find(job => job.status === 'rejected');
            if (failed) throw failed.reason;
        });
    }
};
