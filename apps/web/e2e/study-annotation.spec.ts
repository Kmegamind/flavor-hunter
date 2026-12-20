/**
 * Annotation mode of the study (feature 11, AC-11-34), band-and-rank method (owner decision 2026-12-20): the rater
 * marks the study dishes they have not eaten once, then answers one dimension per screen: bands (with the rubric
 * anchors), the order inside a band with Move up / Move down (keyboard only here), how sure and a note. The dish
 * order differs per rater; answers save per dimension and the session resumes; no catalog (LLM) value is in the DOM.
 *
 * Needs the local Supabase stack (CI; locally `eval "$(npm run -s db:env)"` before `npm run test:e2e`). Without a
 * stack the tests are skipped, unless FH_REQUIRE_SUPABASE_TESTS=1 (CI). The annotation dishes are added to the
 * catalog by the global setup (e2e/study-annotation-seed.ts). Raters are inserted with the sentinel consent time
 * CONSENT_SENTINEL, which e2e/study-consent.spec.ts leaves out of its row counts, as the specs run in parallel.
 */
import { expect, type Locator, type Page, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import pg from "pg";

import { annotationOrder } from "../src/features/study/annotation/order";
import { BAND_RANK_DIMENSIONS } from "../src/features/study/annotation/band-rank";
import { ANNOTATION_DIMENSIONS } from "../src/features/study/annotation/rubric";
import { STUDY_SET } from "../src/features/study/annotation/study-set";
import { LLM_VALUE } from "./study-annotation-seed";

const DB_URL = process.env.FH_SUPABASE_DB_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const CONSENT_SENTINEL = "2001-01-01T00:00:00Z";
const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const IDS = STUDY_SET.map((d) => d.dishId);
/** Two fixed study ids whose seeded orders start with different dishes (checked below). */
const RATER_A = "a0000000-0000-4000-8000-00000000a952";
const RATER_B = "b0000000-0000-4000-8000-00000000b952";

function isLocal(url: string | undefined): boolean {
  try {
    return !!url && ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}
const hasStack = isLocal(process.env.NEXT_PUBLIC_SUPABASE_URL) && isLocal(DB_URL);
const required = process.env.FH_REQUIRE_SUPABASE_TESTS === "1";

async function withDb<T>(fn: (db: pg.Client) => Promise<T>): Promise<T> {
  const db = new pg.Client({ connectionString: DB_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

/** A rater who consented (sentinel time) and answered the questions (no rules), with the study cookie set. */
async function rater(page: Page, studyId: string): Promise<void> {
  await withDb(async (db) => {
    await db.query("delete from public.study_participants where study_id = $1", [studyId]);
    await db.query("insert into public.study_participants (study_id, consent_at) values ($1, $2)", [
      studyId,
      CONSENT_SENTINEL,
    ]);
    await db.query(
      `insert into public.study_profiles (study_id, onboarding_step, homes, favourites, rules, heat, numbing,
                                          onboarding_done_at)
       values ($1, 4, array[]::text[], array[]::text[], array[]::text[], 'extra_hot', 'bring_the_tingle', now())`,
      [studyId],
    );
  });
  await page.context().addCookies([{ name: "fh_study", value: studyId, domain: "localhost", path: "/study" }]);
}

/** Taps the visible label of a band radio (the native input itself is visually hidden), as a rater does. */
const choose = async (radio: Locator) => {
  await radio.locator("xpath=..").click();
  await expect(radio).toBeChecked();
};

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const dishName = (dishId: string) =>
  withDb(async (db) => {
    const { rows } = await db.query<{ canonical_name: string }>(
      "select canonical_name from public.dishes where dish_id = $1",
      [dishId],
    );
    return rows[0].canonical_name;
  });

test.describe("study annotation mode (AC-11-34)", () => {
  test("the local stack is configured when FH_REQUIRE_SUPABASE_TESTS=1", () => {
    test.skip(!required, "only checked in CI");
    expect(hasStack, "NEXT_PUBLIC_SUPABASE_URL unset or not local").toBe(true);
  });

  test.describe("on the local stack", () => {
    test.skip(!hasStack, "needs the local Supabase stack");

    test.afterAll(async () => {
      await withDb((db) =>
        db.query("delete from public.study_participants where study_id = any ($1::uuid[])", [[RATER_A, RATER_B]]),
      );
    });

    test("a browser without a study goes to the consent screen first, keeping the annotation link", async ({ page }) => {
      await page.goto("/study/annotate");
      await expect(page).toHaveURL(/\/study\?next=annotate$/);
      await expect(page.getByRole("button", { name: "I agree" })).toBeVisible();
    });

    test("the dish order differs per rater (seeded by the study id)", async ({ browser }) => {
      const firstA = annotationOrder(RATER_A, IDS)[0];
      const firstB = annotationOrder(RATER_B, IDS)[0];
      expect(firstA).not.toBe(firstB);

      for (const [id, first] of [
        [RATER_A, firstA],
        [RATER_B, firstB],
      ] as const) {
        const context = await browser.newContext();
        const page = await context.newPage();
        await rater(page, id);
        await page.goto("/study/annotate");
        await expect(page.getByRole("heading", { level: 1 })).toHaveText("Which dishes have you not eaten?");
        await expect(page.getByRole("checkbox")).toHaveCount(IDS.length);
        await expect(page.getByRole("checkbox").first()).toContainText(await dishName(first));
        await expect(page.getByText(STUDY_SET.find((d) => d.dishId === first)!.description)).toBeVisible();
        await context.close();
      }
    });

    test("eaten once, then two dimensions with bands, keyboard reorder, how sure; saves, resumes, no LLM value", async ({
      page,
    }) => {
      const studyId = "c0000000-0000-4000-8000-00000000c952";
      await rater(page, studyId);
      try {
        const order = annotationOrder(studyId, IDS);
        const [a, b, c] = await Promise.all(order.slice(0, 3).map(dishName));
        await page.goto("/study/annotate");
        expect(await page.content()).not.toContain(String(LLM_VALUE));

        // The rater has eaten only the first three dishes of their order.
        for (const id of order.slice(3)) {
          await page.getByRole("checkbox", { name: new RegExp(escapeRe(await dishName(id))) }).click();
        }
        await page.getByRole("button", { name: "Continue" }).click();

        const sweet = ANNOTATION_DIMENSIONS[0];
        await expect(page.getByText("1 of 17")).toBeVisible();
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(sweet.label);
        await expect(page.getByText(sweet.definition)).toBeVisible();
        await expect(page.getByRole("list", { name: "Bands" })).toContainText(`For example: ${sweet.low.example}`);
        await expect(page.getByRole("radiogroup", { name: a })).toBeVisible();
        await expect(page.getByRole("radiogroup")).toHaveCount(3);
        expect(await page.content()).not.toContain(String(LLM_VALUE));

        await choose(page.getByRole("radiogroup", { name: a }).getByRole("radio", { name: /^Strong/ }));
        await choose(page.getByRole("radiogroup", { name: b }).getByRole("radio", { name: /^Strong/ }));
        await choose(page.getByRole("radiogroup", { name: c }).getByRole("radio", { name: "Can't judge" }));
        await page.getByRole("button", { name: "Next" }).click();

        // Keyboard only: focus "Move b up" and press Enter; the focus stays on it.
        await page.getByRole("button", { name: `Move ${b} up` }).focus();
        await page.keyboard.press("Enter");
        await expect(page.getByRole("button", { name: `Move ${b} up` })).toBeFocused();
        await expect(page.getByRole("list", { name: /^Strong/ }).getByRole("listitem").first()).toContainText(b);
        await page.getByRole("radio", { name: "Fairly sure" }).click();
        await page.getByRole("textbox", { name: "Note (optional)" }).fill("Close call.");
        await page.getByRole("button", { name: "Save and continue" }).click();

        const salty = ANNOTATION_DIMENSIONS[1];
        await expect(page.getByText("2 of 17")).toBeVisible();
        await expect(page.getByRole("heading", { level: 1 })).toHaveText(salty.label);

        await page.reload();
        await expect(page.getByText("2 of 17")).toBeVisible();
        for (const name of [a, b, c]) {
          await choose(page.getByRole("radiogroup", { name }).getByRole("radio", { name: /^None/ }));
        }
        await page.getByRole("radio", { name: "Sure", exact: true }).click();
        await page.getByRole("button", { name: "Save and continue" }).click();
        await expect(page.getByText("3 of 17")).toBeVisible();

        const saved = await withDb(async (db) => ({
          dishes: (
            await db.query(
              "select dish_id, eaten, method from public.study_band_rank_dishes where study_id = $1 order by dish_id",
              [studyId],
            )
          ).rows,
          answers: (
            await db.query(
              `select dish_id, dimension, band, position, band_size, score from public.study_band_rank_answers
               where study_id = $1 order by dimension desc, position nulls last, dish_id`,
              [studyId],
            )
          ).rows,
          dimensions: (
            await db.query(
              "select dimension, sure, note from public.study_band_rank_dimensions where study_id = $1 order by dimension desc",
              [studyId],
            )
          ).rows,
        }));
        expect(saved.dishes).toEqual(
          [...IDS].sort().map((id) => ({ dish_id: id, eaten: order.slice(0, 3).includes(id), method: "band-rank-v1" })),
        );
        expect(saved.answers).toEqual([
          { dish_id: order[1], dimension: "sweet", band: "strong", position: 0, band_size: 2, score: 9 },
          { dish_id: order[0], dimension: "sweet", band: "strong", position: 1, band_size: 2, score: 7 },
          ...[...order.slice(0, 3)].sort().map((id) => ({
            dish_id: id,
            dimension: "salty",
            band: "none",
            position: null,
            band_size: null,
            score: 0,
          })),
        ]);
        expect(saved.dimensions).toEqual([
          { dimension: "sweet", sure: 2, note: "Close call." },
          { dimension: "salty", sure: 3, note: null },
        ]);
      } finally {
        await withDb((db) => db.query("delete from public.study_participants where study_id = $1", [studyId]));
      }
    });

    test.describe("light and dark", () => {
      // Reference screenshots are 390 x 844 at 1x (DESIGN 10).
      test.use({ deviceScaleFactor: 1, viewport: { width: 390, height: 844 } });

      for (const [colorScheme, studyId] of [
        ["light", "d0000000-0000-4000-8000-00000000d952"],
        ["dark", "e0000000-0000-4000-8000-00000000e952"],
      ] as const) {
        test(`${colorScheme}: eaten, bands, order, serving temperature and done; no axe violations`, async ({
          page,
        }, testInfo) => {
          await rater(page, studyId);
          try {
            await page.emulateMedia({ colorScheme });
            const shoot = async (name: string) => {
              const shot = await page.screenshot({
                path: testInfo.outputPath(`annotate-${name}-${colorScheme}.png`),
                fullPage: true,
              });
              await testInfo.attach(`annotate-${name}-${colorScheme}`, { body: shot, contentType: "image/png" });
            };
            const axe = async () => {
              const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
              expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
            };
            const order = annotationOrder(studyId, IDS);
            const names = await Promise.all(order.slice(0, 4).map(dishName));
            const box = async (id: string) =>
              page.getByRole("checkbox", { name: new RegExp(escapeRe(await dishName(id))) });

            await page.goto("/study/annotate");
            await (await box(order[5])).click();
            await axe();
            await shoot("eaten");
            for (const id of order.slice(4)) {
              const b = await box(id);
              if ((await b.getAttribute("aria-checked")) !== "true") await b.click();
            }
            await page.getByRole("button", { name: "Continue" }).click();
            await expect(page.getByText("1 of 17")).toBeVisible();

            const band = (name: string, option: RegExp) =>
              choose(page.getByRole("radiogroup", { name }).getByRole("radio", { name: option }));
            await band(names[0], /^Strong/);
            await band(names[1], /^Strong/);
            await band(names[2], /^Clear/);
            await axe();
            await shoot("bands");
            await band(names[3], /^Can't judge/);
            await page.getByRole("button", { name: "Next" }).click();
            await page.getByRole("radio", { name: "Fairly sure" }).click();
            await axe();
            await shoot("order");

            // Jump to the last dimension: the first 16 are marked finished in the database.
            await withDb((db) =>
              db.query(
                `insert into public.study_band_rank_dimensions (study_id, dimension, method, rubric_version)
                 select $1, d, 'band-rank-v1', 'annotation-rubric-v1' from unnest($2::text[]) d`,
                [studyId, BAND_RANK_DIMENSIONS.slice(0, -1)],
              ),
            );
            await page.reload();
            await expect(page.getByText("17 of 17")).toBeVisible();
            await band(names[0], /^Hot/);
            await band(names[1], /^Room temperature/);
            await axe();
            await shoot("temperature");
            await band(names[2], /^Hot/);
            await band(names[3], /^Can't judge/);
            await page.getByRole("radio", { name: "Sure", exact: true }).click();
            await page.getByRole("button", { name: "Save and continue" }).click();
            await expect(page.getByText("Thank you!")).toBeVisible();
            await axe();
            await shoot("done");
          } finally {
            await withDb((db) => db.query("delete from public.study_participants where study_id = $1", [studyId]));
          }
        });
      }
    });
  });
});
