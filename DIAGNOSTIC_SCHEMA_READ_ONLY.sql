-- STEALTH FACTORY: read-only database schema audit
-- Safe to run in Supabase SQL Editor. This script reads schema metadata only.
-- It does not read customer/product rows and performs no INSERT/UPDATE/DELETE/DDL.

-- 1) Columns, types, defaults, and nullability for the core tables.
SELECT
  table_name, ordinal_position, column_name, data_type,
  udt_name, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('products', 'sales', 'sale_items', 'customers')
ORDER BY table_name, ordinal_position;

-- 2) Primary keys, foreign keys, unique constraints, and check constraints.
SELECT
  rel.relname AS table_name,
  con.conname AS constraint_name,
  CASE con.contype
    WHEN 'p' THEN 'PRIMARY KEY'
    WHEN 'f' THEN 'FOREIGN KEY'
    WHEN 'u' THEN 'UNIQUE'
    WHEN 'c' THEN 'CHECK'
    ELSE con.contype::text
  END AS constraint_type,
  pg_get_constraintdef(con.oid, true) AS definition
FROM pg_constraint con
JOIN pg_class rel ON rel.oid = con.conrelid
JOIN pg_namespace ns ON ns.oid = rel.relnamespace
WHERE ns.nspname = 'public'
  AND rel.relname IN ('products', 'sales', 'sale_items', 'customers')
ORDER BY rel.relname, con.contype, con.conname;

-- 3) Indexes for the same tables.
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('products', 'sales', 'sale_items', 'customers')
ORDER BY tablename, indexname;

-- 4) RLS enabled/forced state.
SELECT
  c.relname AS table_name,
  c.relrowsecurity AS rls_enabled,
  c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace ns ON ns.oid = c.relnamespace
WHERE ns.nspname = 'public'
  AND c.relkind = 'r'
  AND c.relname IN ('products', 'sales', 'sale_items', 'customers')
ORDER BY c.relname;

-- 5) Existing row-level security policies (policy definitions only).
SELECT schemaname, tablename, policyname, permissive,
       roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('products', 'sales', 'sale_items', 'customers')
ORDER BY tablename, policyname;

-- 6) Sale RPC signature and source definition.
SELECT
  p.oid::regprocedure AS function_signature,
  pg_get_functiondef(p.oid) AS function_definition
FROM pg_proc p
JOIN pg_namespace ns ON ns.oid = p.pronamespace
WHERE ns.nspname = 'public'
  AND p.proname = 'sf_register_sale'
ORDER BY p.oid::regprocedure::text;
