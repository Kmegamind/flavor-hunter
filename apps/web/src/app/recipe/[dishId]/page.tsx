import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { RecipeScreen } from "@/features/recipe/recipe-screen";
import { pageTitle } from "@/lib/site";
import { createServerSupabaseClient } from "@/server/supabase/server";
import { PlaceholderCard } from "@/ui";

export const metadata: Metadata = { title: pageTitle("Recipe") };

/**
 * Recipe (issue 101; DESIGN 6.4; AC-02-29), pushed from a Today card's Recipe button. The page checks the session;
 * the screen asks POST /api/recipe for the recipe, which comes only for a dish the eligibility entry point hands out
 * and only after the rule check (src/server/ai/recipe/recipe.ts).
 */
export default function RecipePage({ params }: PageProps<"/recipe/[dishId]">) {
  return (
    <Suspense fallback={<PlaceholderCard lines={3} tile={false} />}>
      <SignedInRecipe params={params} />
    </Suspense>
  );
}

async function SignedInRecipe({ params }: Pick<PageProps<"/recipe/[dishId]">, "params">) {
  await connection(); // per request, whatever the build-time environment
  const supabase = await createServerSupabaseClient();
  const { data } = await supabase.auth.getClaims();
  if (typeof data?.claims?.sub !== "string") redirect("/welcome");
  const { dishId } = await params;
  return <RecipeScreen dishId={decodeURIComponent(dishId)} />;
}
