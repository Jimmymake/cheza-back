-- Attendance permissions and who starts with them. Only adds; never removes.
INSERT INTO permissions (id, key, category, description, created_at, updated_at) VALUES
  (gen_random_uuid(), 'attendance:read', 'attendance', 'View the attendance register for your own department', now(), now()),
  (gen_random_uuid(), 'attendance:read:all', 'attendance', 'View every department''s attendance', now(), now()),
  (gen_random_uuid(), 'attendance:manage', 'attendance', 'Mark the attendance register', now(), now())
ON CONFLICT (key) DO UPDATE SET description = EXCLUDED.description, updated_at = now();

-- The Lead Telemarketer marks the Telemarketers' register; Finance reads everyone's.
INSERT INTO role_permissions ("roleId", "permissionId")
SELECT r.id, p.id FROM roles r JOIN permissions p ON
  (r.name = 'TELEMARKETER_LEAD' AND p.key IN ('attendance:read', 'attendance:manage'))
  OR (r.name = 'FINANCE' AND p.key IN ('attendance:read', 'attendance:read:all'))
ON CONFLICT DO NOTHING;
