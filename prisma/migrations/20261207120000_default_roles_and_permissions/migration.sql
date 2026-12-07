-- Roles get their starting permissions, and people get the role of where they
-- work, without a Super Admin ticking each one. Only adds; never removes.

-- 1. Every permission in the catalog exists.
INSERT INTO permissions (id, key, category, description, created_at, updated_at) VALUES
  (gen_random_uuid(), 'employee:read', 'employee', 'View employees', now(), now()),
  (gen_random_uuid(), 'employee:read:all', 'employee', 'View all employees', now(), now()),
  (gen_random_uuid(), 'employee:create', 'employee', 'Create employees', now(), now()),
  (gen_random_uuid(), 'employee:update', 'employee', 'Update employees', now(), now()),
  (gen_random_uuid(), 'employee:delete', 'employee', 'Delete employees', now(), now()),
  (gen_random_uuid(), 'employee:export', 'employee', 'Export employees', now(), now()),
  (gen_random_uuid(), 'department:read', 'department', 'View departments', now(), now()),
  (gen_random_uuid(), 'branch:read', 'branch', 'View branches', now(), now()),
  (gen_random_uuid(), 'shift:read', 'shift', 'View shifts', now(), now()),
  (gen_random_uuid(), 'holiday:read', 'holiday', 'View holidays', now(), now()),
  (gen_random_uuid(), 'designation:read', 'designation', 'View designations', now(), now()),
  (gen_random_uuid(), 'designation:manage', 'designation', 'Manage designations', now(), now()),
  (gen_random_uuid(), 'employee_document:read', 'employee_document', 'View employee documents', now(), now()),
  (gen_random_uuid(), 'employee_document:upload', 'employee_document', 'Upload employee documents', now(), now()),
  (gen_random_uuid(), 'employee_document:delete', 'employee_document', 'Delete employee documents', now(), now()),
  (gen_random_uuid(), 'leave:read', 'leave', 'View leave requests', now(), now()),
  (gen_random_uuid(), 'leave:create', 'leave', 'Create leave requests', now(), now()),
  (gen_random_uuid(), 'leave:approve', 'leave', 'Approve leave requests', now(), now()),
  (gen_random_uuid(), 'attendance:read', 'attendance', 'View attendance', now(), now()),
  (gen_random_uuid(), 'attendance:manage', 'attendance', 'Manage attendance', now(), now()),
  (gen_random_uuid(), 'organization:read', 'organization', 'View organizations', now(), now()),
  (gen_random_uuid(), 'organization:manage', 'organization', 'Manage organizations', now(), now()),
  (gen_random_uuid(), 'organization_member:read', 'organization_member', 'View organization members', now(), now()),
  (gen_random_uuid(), 'organization_member:manage', 'organization_member', 'Manage organization members', now(), now()),
  (gen_random_uuid(), 'auth:report:read', 'auth', 'View login/security analytics', now(), now()),
  (gen_random_uuid(), 'salary:read', 'salary', 'View salaries', now(), now()),
  (gen_random_uuid(), 'salary:manage', 'salary', 'Manage salaries', now(), now()),
  (gen_random_uuid(), 'payroll:read', 'payroll', 'View payroll runs', now(), now()),
  (gen_random_uuid(), 'payroll:run', 'payroll', 'Run payroll', now(), now()),
  (gen_random_uuid(), 'finance:report:read', 'finance', 'View finance reports', now(), now()),
  (gen_random_uuid(), 'finance:report:export', 'finance', 'Export finance reports', now(), now()),
  (gen_random_uuid(), 'lead:read', 'lead', 'View leads', now(), now()),
  (gen_random_uuid(), 'lead:create', 'lead', 'Create leads', now(), now()),
  (gen_random_uuid(), 'lead:update', 'lead', 'Update leads', now(), now()),
  (gen_random_uuid(), 'lead:delete', 'lead', 'Delete leads', now(), now()),
  (gen_random_uuid(), 'lead:delete:all', 'lead', 'Delete many leads at once, or all of them', now(), now()),
  (gen_random_uuid(), 'lead:assign', 'lead', 'Assign leads', now(), now()),
  (gen_random_uuid(), 'lead:read:all', 'lead', 'View every telemarketer''s leads', now(), now()),
  (gen_random_uuid(), 'call:read', 'call', 'View calls', now(), now()),
  (gen_random_uuid(), 'call:create', 'call', 'Record calls', now(), now()),
  (gen_random_uuid(), 'call:read:all', 'call', 'View every telemarketer''s calls', now(), now()),
  (gen_random_uuid(), 'campaign:read', 'campaign', 'View campaigns', now(), now()),
  (gen_random_uuid(), 'campaign:manage', 'campaign', 'Manage campaigns', now(), now()),
  (gen_random_uuid(), 'call_script:read', 'call_script', 'View the call script', now(), now()),
  (gen_random_uuid(), 'referral:read', 'referral', 'Have a ChezaScore sign-up link and see its results', now(), now()),
  (gen_random_uuid(), 'referral:read:all', 'referral', 'View everyone''s sign-up links and results', now(), now()),
  (gen_random_uuid(), 'telemarketing:report:read', 'telemarketing', 'View telemarketer performance', now(), now()),
  (gen_random_uuid(), 'player:read', 'player', 'Look up players on the ChezaScore platform', now(), now()),
  (gen_random_uuid(), 'ticket:read', 'ticket', 'View tickets', now(), now()),
  (gen_random_uuid(), 'ticket:read:all', 'ticket', 'View every ticket, not only your own', now(), now()),
  (gen_random_uuid(), 'ticket:create', 'ticket', 'Create tickets', now(), now()),
  (gen_random_uuid(), 'ticket:update', 'ticket', 'Update tickets', now(), now()),
  (gen_random_uuid(), 'ticket:assign', 'ticket', 'Assign tickets', now(), now()),
  (gen_random_uuid(), 'ticket:close', 'ticket', 'Close tickets', now(), now()),
  (gen_random_uuid(), 'ticket_comment:create', 'ticket_comment', 'Comment on tickets', now(), now()),
  (gen_random_uuid(), 'support:report:read', 'support', 'View support reports', now(), now()),
  (gen_random_uuid(), 'device:read', 'device', 'View devices', now(), now()),
  (gen_random_uuid(), 'device:manage', 'device', 'Manage devices', now(), now()),
  (gen_random_uuid(), 'asset:read', 'asset', 'View assets', now(), now()),
  (gen_random_uuid(), 'asset:manage', 'asset', 'Manage assets', now(), now()),
  (gen_random_uuid(), 'tech:report:read', 'tech', 'View tech reports', now(), now()),
  (gen_random_uuid(), 'security:event:read', 'security', 'View security events', now(), now()),
  (gen_random_uuid(), 'user:read', 'user', 'View users', now(), now()),
  (gen_random_uuid(), 'user:create', 'user', 'Create users', now(), now()),
  (gen_random_uuid(), 'user:update', 'user', 'Update users', now(), now()),
  (gen_random_uuid(), 'user:status', 'user', 'Change user status', now(), now()),
  (gen_random_uuid(), 'role:assign', 'role', 'Assign roles', now(), now()),
  (gen_random_uuid(), 'permission:grant', 'permission', 'Grant permissions', now(), now()),
  (gen_random_uuid(), 'permission:revoke', 'permission', 'Revoke permissions', now(), now()),
  (gen_random_uuid(), 'audit:read', 'audit', 'View scoped audit logs', now(), now()),
  (gen_random_uuid(), 'audit:read:all', 'audit', 'View all audit logs', now(), now()),
  (gen_random_uuid(), 'audit:export', 'audit', 'Export audit logs', now(), now()),
  (gen_random_uuid(), 'analytics:read', 'analytics', 'View scoped analytics', now(), now()),
  (gen_random_uuid(), 'analytics:read:all', 'analytics', 'View all analytics', now(), now())
ON CONFLICT (key) DO NOTHING;

-- 2. Each role holds its starting permissions.
INSERT INTO role_permissions ("roleId", "permissionId")
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN ('audit:read', 'salary:read', 'salary:manage', 'payroll:read', 'payroll:run', 'finance:report:read', 'finance:report:export', 'telemarketing:report:read', 'referral:read:all', 'ticket:read', 'ticket:read:all')
WHERE r.name = 'FINANCE'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions ("roleId", "permissionId")
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN ('audit:read', 'analytics:read', 'lead:read', 'lead:update', 'call:read', 'call:create', 'campaign:read', 'call_script:read', 'referral:read', 'player:read', 'ticket:read', 'ticket:create', 'ticket_comment:create')
WHERE r.name = 'TELEMARKETER'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions ("roleId", "permissionId")
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN ('audit:read', 'analytics:read', 'lead:read', 'lead:read:all', 'lead:create', 'lead:update', 'lead:delete', 'lead:assign', 'call:read', 'call:read:all', 'call:create', 'campaign:read', 'campaign:manage', 'telemarketing:report:read', 'call_script:read', 'referral:read', 'referral:read:all', 'player:read', 'ticket:read', 'ticket:read:all', 'ticket:create', 'ticket_comment:create')
WHERE r.name = 'TELEMARKETER_LEAD'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions ("roleId", "permissionId")
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN ('audit:read', 'analytics:read', 'ticket:read', 'ticket:read:all', 'ticket:create', 'ticket:update', 'ticket:assign', 'ticket:close', 'ticket_comment:create', 'support:report:read')
WHERE r.name = 'SUPPORT'
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions ("roleId", "permissionId")
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.key IN ('audit:read', 'analytics:read', 'device:read', 'device:manage', 'asset:read', 'asset:manage', 'tech:report:read', 'security:event:read', 'auth:report:read', 'ticket:read', 'ticket:read:all', 'ticket:update', 'ticket:close', 'ticket_comment:create')
WHERE r.name = 'TECH'
ON CONFLICT DO NOTHING;

-- 3. An employee whose login has no role at all gets the role of their
-- designation (Lead Telemarketer) or, failing that, their department.
INSERT INTO user_roles (id, "organizationId", "userId", "roleId", created_at)
SELECT gen_random_uuid(), e."organizationId", e.user_id, r.id, now()
FROM employees e
LEFT JOIN designations g ON g.id = e.designation_id
LEFT JOIN departments d ON d.id = e.department_id
JOIN roles r ON r.name = CASE
  WHEN lower(trim(g.name)) = 'lead telemarketer' THEN 'TELEMARKETER_LEAD'
  WHEN lower(trim(d.name)) = 'finance' THEN 'FINANCE'
  WHEN lower(trim(d.name)) = 'support' THEN 'SUPPORT'
  WHEN lower(trim(d.name)) = 'tech' THEN 'TECH'
  WHEN lower(trim(d.name)) = 'telemarketers' THEN 'TELEMARKETER'
END
WHERE e.user_id IS NOT NULL
  AND e.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur."userId" = e.user_id)
ON CONFLICT DO NOTHING;
