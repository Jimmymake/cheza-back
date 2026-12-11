-- Sign-up links are handed out by the Lead Telemarketer and admins; a
-- telemarketer no longer adds their own.
INSERT INTO permissions (id, key, category, description, created_at, updated_at) VALUES
  (gen_random_uuid(), 'referral:manage', 'referral', 'Add and remove telemarketers'' sign-up links', now(), now())
ON CONFLICT (key) DO UPDATE SET description = EXCLUDED.description, updated_at = now();

INSERT INTO role_permissions ("roleId", "permissionId")
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key = 'referral:manage'
WHERE r.name = 'TELEMARKETER_LEAD'
ON CONFLICT DO NOTHING;
