-- Having more than one ChezaScore sign-up link becomes a permission.
-- No role starts with it (the Super Admin has every permission); an admin
-- gives it to the roles or people who should have several links.
INSERT INTO permissions (id, key, category, description, created_at, updated_at) VALUES
  (gen_random_uuid(), 'referral:multiple', 'referral', 'Have more than one ChezaScore sign-up link', now(), now())
ON CONFLICT (key) DO UPDATE SET description = EXCLUDED.description, updated_at = now();
