import { deletePlatformClass } from '../utils/accountManagementApi.js';
import { readJavaClassDeleteBinding } from '../utils/competitionMaintenance.js';
import { mapMarchCenterToOfficialParameters, selectOfficialBaseUrl } from '../utils/officialCompat/officialJumpConfig.js';
import { resolvePlatformConfig } from '../utils/ssoPlatformConfig.js';

/** Card columns the class delete needs, as `c.` aliases for a SELECT list. */
export const CLASS_DELETE_CARD_COLUMNS = `c.url, c.sso_method AS ssoMethod, c.sso_config_id AS ssoConfigId,
               c.class_type AS classType, c.class_delete_mapping AS classDeleteMapping`;

/** A Java card whose class deletion through the account-management API is switched on. */
export const CLASS_DELETE_ENABLED = `c.sso_method = 'java'
          AND json_valid(c.class_delete_mapping) AND json_extract(c.class_delete_mapping, '$.enabled') = 1`;

/**
 * Delete one owner's whole class (the class and every account in it) on a
 * Java card's platform through the account-management API. The class name
 * follows the platform's naming for that owner, so `user` only needs the
 * owner's username. Deleting a class that is already gone is not an error.
 */
export async function deleteOwnerClassOnPlatform(card, user) {
    const { reason, mapping, accountApiConfig } = await readJavaClassDeleteBinding(
        card.classDeleteMapping ? JSON.parse(card.classDeleteMapping) : null
    );
    if (reason) throw new Error(reason);
    const context = { user, cardUrl: card.url, loginRole: 'teacher', studentIndex: null };
    const { effectiveConfig } = await resolvePlatformConfig({
        configId: card.ssoConfigId, method: card.ssoMethod, classType: card.classType
    }, context);
    const identity = mapMarchCenterToOfficialParameters(
        effectiveConfig, context, selectOfficialBaseUrl(effectiveConfig, context)
    );
    const result = await deletePlatformClass(accountApiConfig, {
        system: card.ssoMethod,
        platformUrl: card.url,
        databaseName: mapping.databaseName,
        className: identity.className,
        mapping
    });
    return { className: identity.className, deleted: result.deleted, deletedRows: result.deletedRows };
}
