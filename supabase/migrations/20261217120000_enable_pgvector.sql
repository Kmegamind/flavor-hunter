-- pgvector: needed by later migrations for dish and taste vectors.
-- Supabase keeps extensions in the `extensions` schema; creating it here makes a local Postgres look the same.
-- Postgres 15+ compatible.
create schema if not exists extensions;
create extension if not exists vector with schema extensions;
