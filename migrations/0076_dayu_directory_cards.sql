-- Promote staged Dayu entries using the same provider binding as existing Dayu cards.
-- Preserve group choices and leave all user permissions untouched.
INSERT INTO competitions (title, subtitle, url, category, status_text, description, color,
    sso_config_id, sso_method, paas_v2_plug_flag, paas_v2_answer_type, paas_v2_software_unique,
    paas_v2_cover, agent_group_id, created_at)
SELECT d.title, '', provider.url, 'Other智能体', '长期开放', d.description, 'violet',
    provider.config_id, 'paasV2', d.plug_flag, '1', NULL, NULLIF(d.cover, ''), d.group_id, CURRENT_TIMESTAMP
FROM agent_directory d
CROSS JOIN (
    SELECT url, MIN(sso_config_id) AS config_id FROM competitions
    WHERE sso_method = 'paasV2' AND url = 'https://dayu.itmc.org.cn/prod-api/agent/open/enterIndex'
    GROUP BY url HAVING COUNT(DISTINCT sso_config_id) = 1
) provider
WHERE NOT EXISTS (
    SELECT 1 FROM competitions c WHERE c.sso_method = 'paasV2'
      AND c.paas_v2_plug_flag = d.plug_flag COLLATE NOCASE
)
ORDER BY d.rowid DESC;

DELETE FROM agent_directory WHERE EXISTS (
    SELECT 1 FROM competitions c WHERE c.sso_method = 'paasV2'
      AND c.paas_v2_plug_flag = agent_directory.plug_flag COLLATE NOCASE
      AND c.agent_group_id = agent_directory.group_id AND c.paas_v2_software_unique IS NULL
      AND c.title = agent_directory.title AND c.description = agent_directory.description
      AND COALESCE(c.paas_v2_cover, '') = agent_directory.cover
      AND c.url = 'https://dayu.itmc.org.cn/prod-api/agent/open/enterIndex'
);
