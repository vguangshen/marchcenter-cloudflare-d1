import assert from 'node:assert/strict';
import test from 'node:test';
import { SCORE_WAIT, describeWait, scopesFromKey, nextCheckDelay, pickEstimate, waitSample, waitScopes } from '../server/services/scoreWait.js';

const noJitter = () => 0.5;
const scopes = waitScopes('Platform', 'Task-1');

test('the narrowest scope with enough samples sets the estimate', () => {
    assert.deepEqual(scopes, { task: 'task:platform:task-1', platform: 'platform:platform', global: 'global', key: 'platform\ntask-1' });
    assert.deepEqual(scopesFromKey(scopes.key), scopes);
    const row = (scope, srtt, samples) => ({ scope, srtt_ms: srtt, rttvar_ms: srtt / 4, samples });
    assert.equal(pickEstimate([], scopes).basis, 'default');
    assert.equal(pickEstimate([], scopes).expectedMs, SCORE_WAIT.defaultExpectedMs);
    assert.equal(pickEstimate([row('global', 50_000, 1)], scopes).basis, 'global');
    // Two task samples are too few; the platform's five are used instead.
    const estimate = pickEstimate([row(scopes.task, 30_000, 2), row(scopes.platform, 40_000, 5), row('global', 50_000, 9)], scopes);
    assert.deepEqual([estimate.basis, estimate.expectedMs, estimate.samples], ['platform', 40_000, 5]);
    assert.equal(pickEstimate([row(scopes.task, 30_000, 3), row(scopes.platform, 40_000, 5)], scopes).expectedMs, 30_000);
});

test('checks land on the expected time and one and two deviations later, then back off', () => {
    const estimate = { expectedMs: 60_000, deviationMs: 20_000 };
    assert.equal(nextCheckDelay(0, estimate, noJitter), 60_000);
    assert.equal(nextCheckDelay(60_000, estimate, noJitter), 20_000);
    assert.equal(nextCheckDelay(80_000, estimate, noJitter), 20_000);
    // A planned check closer than the minimum gap is skipped for the backoff.
    assert.equal(nextCheckDelay(95_000, estimate, noJitter), 23_750);
    // Past the plan, wait a quarter of the time already waited, within limits.
    assert.equal(nextCheckDelay(200_000, estimate, noJitter), 50_000);
    assert.equal(nextCheckDelay(3_600_000, estimate, noJitter), SCORE_WAIT.maxIntervalMs);
    // Jitter spreads a class that finished together by up to ±10%.
    assert.equal(nextCheckDelay(0, estimate, () => 0), 54_000);
    assert.equal(nextCheckDelay(0, estimate, () => 1), 66_000);
    // A score that arrives when expected is seen by one check; polling every minute would take five.
    let elapsed = 0; let checks = 0;
    while (elapsed < 300_000) { elapsed += nextCheckDelay(elapsed, { expectedMs: 300_000, deviationMs: 60_000 }, noJitter); checks += 1; }
    assert.equal(checks, 1);
});

test('a score wait is learned only when it was measured closely enough', () => {
    const now = 1_000_000;
    const grading = { status: 'scoring', scoring_started_at: now - 100_000, last_checked_at: now - 20_000 };
    // The score arrived between the last check and now: the midpoint is the estimate.
    assert.equal(waitSample(grading, now), 90_000);
    assert.equal(waitSample({ ...grading, status: 'in_progress' }, now), null);
    assert.equal(waitSample({ ...grading, last_checked_at: now - SCORE_WAIT.maxSamplePrecisionMs - 1 }, now), null);
    assert.equal(waitSample({ ...grading, scoring_started_at: null }, now), null);
    assert.equal(waitSample({ ...grading, scoring_started_at: now - SCORE_WAIT.maxSampleMs - 60_000 }, now), null);
});

test('the browser receives times relative to the server clock', () => {
    const wait = describeWait(1_000, { expectedMs: 60_000, deviationMs: 20_000, basis: 'task', samples: 4 }, 61_000, 31_000);
    assert.deepEqual(wait, { elapsedMs: 30_000, expectedInMs: 30_000, slowInMs: 70_000, nextCheckInMs: 30_000, basis: 'task', samples: 4 });
});
