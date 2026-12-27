import { redirect } from "next/navigation";

/**
 * The retired All flavors screen (AC-05-29; DESIGN 5.13, 6.9; issue 253): My Taste shows no band rows any more, so
 * the old address sends the user to My Taste and logs nothing (no `all_flavors_opened`). The band code in
 * `src/features/bands` and `src/server/bands` is left in place, unused, until the owner approves its deletion.
 */
export default function AllFlavorsPage(): never {
  redirect("/my-taste");
}
