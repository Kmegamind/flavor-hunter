/**
 * A profiles row is created for every new auth user (issue #36): the `after insert on auth.users` trigger from
 * supabase/migrations/*_create_profile_on_sign_up.sql. Runs against the local Supabase stack only.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { connectDb, hasStack, required } from "./helpers";

describe("profile row on sign-up", () => {
  it.runIf(required)("has a local stack when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    expect(hasStack).toBe(true);
  });

  describe.runIf(hasStack)("on the local stack", () => {
    let db: pg.Client;
    const created: string[] = [];

    beforeAll(async () => {
      db = await connectDb();
    });
    afterAll(async () => {
      if (created.length) await db.query("delete from auth.users where id = any ($1::uuid[])", [created]);
      await db?.end();
    });

    async function insertAuthUser(): Promise<string> {
      const id = randomUUID();
      created.push(id);
      await db.query(
        `insert into auth.users (instance_id, id, aud, role, email, created_at, updated_at)
         values ('00000000-0000-0000-0000-000000000000', $1, 'authenticated', 'authenticated', $2, now(), now())`,
        [id, `trigger-${id}@flavor-hunter.test`],
      );
      return id;
    }

    it("creates a profiles row with onboarding not started when an auth user is created", async () => {
      const id = await insertAuthUser();
      const { rows } = await db.query(
        "select onboarding_step, onboarding_completed_at, display_name from public.profiles where user_id = $1",
        [id],
      );
      expect(rows).toEqual([{ onboarding_step: 1, onboarding_completed_at: null, display_name: null }]);
    });

    it("removes the row again when the auth user is deleted", async () => {
      const id = await insertAuthUser();
      await db.query("delete from auth.users where id = $1", [id]);
      const { rows } = await db.query("select 1 from public.profiles where user_id = $1", [id]);
      expect(rows).toEqual([]);
    });

    it("runs as a locked-down security definer function", async () => {
      const { rows } = await db.query<{ secdef: boolean; config: string[] | null; anon: boolean; auth: boolean }>(
        `select p.prosecdef as secdef, p.proconfig as config,
                has_function_privilege('anon', p.oid, 'execute') as anon,
                has_function_privilege('authenticated', p.oid, 'execute') as auth
           from pg_trigger t join pg_proc p on p.oid = t.tgfoid
          where t.tgrelid = 'auth.users'::regclass and t.tgname = 'on_auth_user_created_profile'`,
      );
      expect(rows).toEqual([{ secdef: true, config: ['search_path=""'], anon: false, auth: false }]);
    });
  });
});
