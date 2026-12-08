-- Two-step sign-in becomes a permission: whoever has it gets a six-digit
-- code by email after their password. No role starts with it.
INSERT INTO permissions (id, key, category, description, created_at, updated_at) VALUES
  (gen_random_uuid(), 'auth:two_step', 'auth', 'Sign in with a code sent by email (two-step verification)', now(), now())
ON CONFLICT (key) DO UPDATE SET description = EXCLUDED.description, updated_at = now();
