import pool from '../config/db.js';
import { ACCOUNT_CAPABLE_METHODS } from '../utils/competitionMaintenance.js';
import { validateConfirmedOfficialBaseUrl } from '../utils/officialCompat/officialJumpConfig.js';
import { ROLES } from '../utils/roleAccess.js';

export async function readCompetitionSsoProfiles() {
    const [rows] = await pool.query(`
        SELECT id, name, base_url, json_extract(config_data, '$.method') AS method,
            json_extract(config_data, '$.allowHttp') AS allow_http
        FROM sso_configs
        WHERE json_valid(config_data) AND json_extract(config_data, '$.canaryOnly') IS NOT 1
        ORDER BY name COLLATE NOCASE, id`);
    return rows.filter(profile => ACCOUNT_CAPABLE_METHODS.has(profile.method));
}

function targetKey(value) {
    try { return new URL(validateConfirmedOfficialBaseUrl(value)).href; }
    catch { return null; }
}

function profileDto({ id, name, method }) {
    return { id, name, method };
}

/** A card bound in the system card editor launches exactly like its ordinary free-login entry. */
export function hasCardSsoBinding(card) {
    return Boolean(card.sso_method || card.sso_config_id);
}

// Same rule as readDefaultSsoConfigs for an ordinary card launch: a card with
// a method uses the newest system profile of that method.
function newestProfileByMethod(profiles) {
    const newest = new Map();
    for (const profile of profiles) {
        if ((newest.get(profile.method)?.id ?? -Infinity) < profile.id) newest.set(profile.method, profile);
    }
    return newest;
}

function cardLaunchProfile(card, bound, newestByMethod) {
    if (card.sso_method) return newestByMethod.get(card.sso_method) ?? null;
    return bound && bound.method === card.fallback_sso_method ? bound : null;
}

/** The system profile a bound card's ordinary entry uses right now, or null. */
export function currentCardLaunchProfile(card, profiles) {
    if (!hasCardSsoBinding(card)) return null;
    const bound = profiles.find(profile => profile.id === card.sso_config_id);
    const profile = cardLaunchProfile(card, bound, newestProfileByMethod(profiles));
    return profile ? profileDto(profile) : null;
}

/**
 * An ordinary administrator can reuse an existing association but cannot
 * introduce a new destination for credentials. A super administrator already
 * has the authority to bind the card to a method in the system's card editor.
 */
export function competitionSsoSelector(user, profiles, cards) {
    const byId = new Map(profiles.map(profile => [profile.id, profile]));
    const profilesByTarget = new Map();
    const approve = (url, profile) => {
        if (!url || !profile) return;
        if (!profilesByTarget.has(url)) profilesByTarget.set(url, new Set());
        profilesByTarget.get(url).add(profile.id);
    };
    const newestByMethod = newestProfileByMethod(profiles);
    const launchProfile = card => cardLaunchProfile(card, byId.get(card.sso_config_id), newestByMethod);

    for (const profile of profiles) approve(targetKey(profile.base_url), profile);
    for (const card of cards) approve(targetKey(card.url), launchProfile(card));

    return card => {
        const target = targetKey(card.url);
        if (!target || card.bound_canary_only === 1) return null;
        const method = card.sso_method || card.fallback_sso_method;
        if (method && !ACCOUNT_CAPABLE_METHODS.has(method)) return null;
        const matchesTransport = profile => !target.startsWith('http:') || Boolean(profile.allow_http);
        if (hasCardSsoBinding(card)) {
            const profile = launchProfile(card);
            return profile && matchesTransport(profile) ? { mode: 'auto', profile: profileDto(profile) } : null;
        }

        // An administrator's plain link must not lead platform credentials to its address.
        if (card.card_created_by && user.role !== ROLES.SUPER_ADMIN) return null;

        // Unbound cards have no ordinary free-login entry, so the event pins
        // an already approved profile for this exact platform address.
        const candidates = profiles.filter(profile => matchesTransport(profile)
            && profilesByTarget.get(target)?.has(profile.id));
        if (candidates.length === 1) return { mode: 'auto', profile: profileDto(candidates[0]) };
        const options = candidates.length || user.role !== ROLES.SUPER_ADMIN
            ? candidates : profiles.filter(matchesTransport);
        return options.length ? { mode: 'manual', profiles: options.map(profileDto) } : null;
    };
}
