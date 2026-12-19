// Waiting for an agent task's score: estimate when it will arrive and when to
// check the platform next, learning from how long earlier scores took.
//
// Estimate: the smoothed duration and its smoothed deviation, updated as in
// TCP's retransmission timer (RFC 6298, Jacobson/Karels): on each sample
//   rttvar <- 3/4 rttvar + 1/4 |srtt - sample|
//   srtt   <- 7/8 srtt   + 1/8 sample
// kept per task, per software platform and globally; the narrowest scope with
// enough samples is used.
//
// Schedule: one check at the expected time, then at +1 and +2 deviations, so
// most scores are seen by the first check. Past that, each wait grows with the
// time already waited (capped), and every wait is jittered so that a class that
// finished together does not poll in step.
import pool from '../config/db.js';

export const SCORE_WAIT = Object.freeze({
    defaultExpectedMs: 120_000,
    defaultDeviationMs: 60_000,
    // Samples a task or platform needs before its own estimate is used.
    minScopeSamples: 3,
    // No two platform checks for one card closer than this.
    minGapMs: 10_000,
    maxIntervalMs: 120_000,
    // After the planned checks, wait this share of the time already waited.
    backoffShare: 0.25,
    jitter: 0.1,
    // A score seen more than this long after the previous check is too
    // imprecise to learn from; so is an implausibly long wait.
    maxSamplePrecisionMs: 180_000,
    maxSampleMs: 30 * 60_000
});

export function waitScopes(softwareUnique, plugFlag) {
    const platform = String(softwareUnique || '').trim().toLowerCase();
    const task = String(plugFlag || '').trim().toLowerCase();
    // key: saved with the card's wait state, so the card list finds the same scopes.
    return { task: `task:${platform}:${task}`, platform: `platform:${platform}`, global: 'global', key: `${platform}\n${task}` };
}

export function scopesFromKey(key) {
    const text = String(key ?? '');
    const split = text.indexOf('\n');
    return split < 0 ? waitScopes('', text) : waitScopes(text.slice(0, split), text.slice(split + 1));
}

// rows: stats rows for the scopes; returns the estimate to plan with.
export function pickEstimate(rows, scopes) {
    const byScope = new Map(rows.map(row => [row.scope, row]));
    for (const [level, minimum] of [['task', SCORE_WAIT.minScopeSamples], ['platform', SCORE_WAIT.minScopeSamples], ['global', 1]]) {
        const row = byScope.get(scopes[level]);
        if (row && Number(row.samples) >= minimum) {
            return { expectedMs: Number(row.srtt_ms), deviationMs: Number(row.rttvar_ms), samples: Number(row.samples), basis: level };
        }
    }
    return { expectedMs: SCORE_WAIT.defaultExpectedMs, deviationMs: SCORE_WAIT.defaultDeviationMs, samples: 0, basis: 'default' };
}

// Delay from now to the next platform check, elapsedMs after the score wait began.
export function nextCheckDelay(elapsedMs, estimate, random = Math.random) {
    const deviation = Math.max(estimate.deviationMs, SCORE_WAIT.minGapMs);
    const planned = [estimate.expectedMs, estimate.expectedMs + deviation, estimate.expectedMs + 2 * deviation];
    const target = planned.find(at => at >= elapsedMs + SCORE_WAIT.minGapMs);
    const base = target !== undefined ? target - elapsedMs
        : Math.min(SCORE_WAIT.maxIntervalMs, Math.max(SCORE_WAIT.minGapMs * 1.5, elapsedMs * SCORE_WAIT.backoffShare));
    const spread = 1 + SCORE_WAIT.jitter * (2 * random() - 1);
    return Math.round(Math.max(SCORE_WAIT.minGapMs, base * spread));
}

// Sent to the browser relative to now, so a wrong device clock cannot skew the countdown.
export function describeWait(startedAt, estimate, nextCheckAt, now = Date.now()) {
    const expectedAt = startedAt + Math.round(estimate.expectedMs);
    const slowAfter = startedAt + Math.round(estimate.expectedMs + 2 * Math.max(estimate.deviationMs, SCORE_WAIT.minGapMs));
    return {
        elapsedMs: Math.max(0, now - startedAt), expectedInMs: expectedAt - now, slowInMs: slowAfter - now,
        nextCheckInMs: nextCheckAt == null ? null : Math.max(0, nextCheckAt - now),
        basis: estimate.basis, samples: estimate.samples
    };
}

export async function loadEstimate(scopes) {
    const [rows] = await pool.query('SELECT scope, srtt_ms, rttvar_ms, samples FROM agent_score_wait_stats WHERE scope IN (?, ?, ?)',
        [scopes.task, scopes.platform, scopes.global]);
    return pickEstimate(rows, scopes);
}

// The wait sample when a score arrives after the card was seen grading, or null
// when it cannot be measured precisely enough.
export function waitSample(row, now) {
    if (row?.status !== 'scoring' || row.scoring_started_at == null || row.last_checked_at == null) return null;
    const startedAt = Number(row.scoring_started_at);
    const lastCheckedAt = Number(row.last_checked_at);
    if (!Number.isFinite(startedAt) || !Number.isFinite(lastCheckedAt)) return null;
    if (now - lastCheckedAt > SCORE_WAIT.maxSamplePrecisionMs || lastCheckedAt < startedAt) return null;
    // The score arrived somewhere between the last "still grading" check and now.
    const sample = (lastCheckedAt + now) / 2 - startedAt;
    return sample > 0 && sample <= SCORE_WAIT.maxSampleMs ? Math.round(sample) : null;
}

// One statement per scope: SQLite evaluates every SET expression with the old
// row, so rttvar uses the previous srtt as RFC 6298 requires.
export function sampleStatements(scopes, sample, now) {
    return [scopes.task, scopes.platform, scopes.global].map(scope => [
        `INSERT INTO agent_score_wait_stats (scope, srtt_ms, rttvar_ms, samples, updated_at) VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(scope) DO UPDATE SET
            rttvar_ms = 0.75 * rttvar_ms + 0.25 * abs(srtt_ms - excluded.srtt_ms),
            srtt_ms = 0.875 * srtt_ms + 0.125 * excluded.srtt_ms,
            samples = samples + 1,
            updated_at = excluded.updated_at`,
        [scope, sample, sample / 2, now]
    ]);
}
