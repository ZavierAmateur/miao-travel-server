-- Run once as owner after the game schema, in the designated test database only.
BEGIN;
DO $guard$
BEGIN
 IF current_database() NOT IN ('miao_test_empty','miao_test_import')
    OR (SELECT array_agg(version ORDER BY version) FROM public.miao_migrations) IS DISTINCT FROM ARRAY[1]
 THEN RAISE EXCEPTION 'unexpected test schema'; END IF;
END $guard$;
CREATE SCHEMA miao_console;
REVOKE ALL ON SCHEMA miao_console FROM PUBLIC;
CREATE TABLE miao_console.admin_users (LIKE public.admin_users INCLUDING ALL);
CREATE TABLE miao_console.admin_sessions (LIKE public.admin_sessions INCLUDING ALL);
CREATE TABLE miao_console.admin_audit (LIKE public.admin_audit INCLUDING ALL);
GRANT USAGE ON SCHEMA public,miao_console TO miao_test_console;
GRANT SELECT ON public.miao_migrations,public.profiles TO miao_test_console;
GRANT SELECT,UPDATE(doc) ON public.players TO miao_test_console;
GRANT SELECT,INSERT,UPDATE ON public.level_leaderboard TO miao_test_console;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.announcements TO miao_test_console;
GRANT SELECT,INSERT,UPDATE ON miao_console.admin_users,miao_console.admin_sessions TO miao_test_console;
GRANT SELECT,INSERT ON miao_console.admin_audit TO miao_test_console;
COMMIT;
