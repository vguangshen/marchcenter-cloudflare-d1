-- adapterMode and instanceVariant were dual-mode/variant settings. Every
-- method now has one fixed profile and nothing reads them, so drop them from
-- the stored config JSON. Fingerprints use only method and canaryOnly.
UPDATE sso_configs
SET config_data = json_remove(config_data, '$.adapterMode', '$.instanceVariant')
WHERE json_valid(config_data)
  AND (json_type(config_data, '$.adapterMode') IS NOT NULL
    OR json_type(config_data, '$.instanceVariant') IS NOT NULL);
