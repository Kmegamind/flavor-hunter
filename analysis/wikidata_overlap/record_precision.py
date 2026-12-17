"""Draw the Wikidata precision samples (seed 7 for matches, seed 5 for new-main candidates) and attach the
manual verdicts made by reading each row on 2026-12-17. Writes precision_sample.csv,
new_mains_sample.csv and precision_summary.csv (with Wilson 95% intervals)."""
import pathlib
from math import sqrt
import pandas as pd

H = pathlib.Path(__file__).resolve().parent


def wilson(k, n, z=1.96):
    p = k / n; d = 1 + z * z / n; c = (p + z * z / (2 * n)) / d
    h = z * sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return round(100 * (c - h)), round(100 * (c + h))


# The samples were drawn once (first matcher run, 2026-12-17) and then frozen so the verdicts stay attached to the
# pairs that were actually read. If the frozen files exist they are reused; otherwise they are drawn again.
FROZEN = (H / "precision_sample.csv").exists() and (H / "new_mains_sample.csv").exists()
a = pd.read_csv(H / "candidate_pairs_all.csv"); b = a[a.is_best_for_ours]
s = pd.read_csv(H / "precision_sample.csv") if FROZEN else pd.concat([b[b.tier == t].sample(50, random_state=7) for t in ["exact", "alias", "fuzzy_high"]])
s = s if FROZEN else s[["tier", "score", "country_agree", "dish_id", "canonical_name", "our_country", "meal_role", "qid", "wd_label",
       "wd_countries", "wd_course_group"]]
if not FROZEN: s.insert(0, "sample_id", range(1, len(s) + 1))
v = {i: "same" for i in range(1, 151)}
for i in [54, 60, 65, 68, 71, 78, 81, 93, 95, 113, 123]: v[i] = "variant"
for i in [117, 128, 149]: v[i] = "wrong"   # Bun chay/Bun ca -> Bun cha ; Bun moc -> Bun oc
s["verdict"] = s.sample_id.map(v)
assert s.loc[s.sample_id == 117, "wd_label"].item() == "Bun cha"
assert s.loc[s.sample_id == 60, "wd_label"].item() == "sugo alla puttanesca"
s.to_csv(H / "precision_sample.csv", index=False)

u = pd.read_csv(H / "unmatched_wd.csv")
u["wk"] = (u.sitelinks >= 3) | u.enwiki.notna()
if FROZEN:
    c = pd.read_csv(H / "new_mains_sample.csv")
else:
    c = u[u.course_group.isin(["main_like", "maybe_main"]) & u.countries.notna() & u.wk].sample(60, random_state=5)
    c = c[["qid", "label", "countries", "course_group", "categories", "sitelinks"]].copy()
    c.insert(0, "sample_id", range(1, 61))
nv = {i: "usable_new_main" for i in range(1, 61)}
for i in [4, 20, 21, 22, 24, 28, 40, 47, 49, 57, 60]: nv[i] = "not_a_main"   # snack/product/dessert/category
nv[11] = "variant_of_ours"      # shio ramen (we have Ramen variants)
nv[37] = "already_ours"         # Shuizhuyu = our 'Water-boiled fish'
c["verdict"] = c.sample_id.map(nv)
assert c.loc[c.sample_id == 37, "label"].item() == "Shuizhuyu"
c.to_csv(H / "new_mains_sample.csv", index=False)

rows = []
for t, g in s.groupby("tier"):
    n = len(g); same = (g.verdict == "same").sum(); sv = g.verdict.isin(["same", "variant"]).sum()
    rows.append(dict(sample=t, n=n, same=same, variant=(g.verdict == "variant").sum(), wrong=(g.verdict == "wrong").sum(),
                     precision_same=f"{100*same/n:.0f}% {wilson(same, n)}",
                     precision_same_or_variant=f"{100*sv/n:.0f}% {wilson(sv, n)}"))
k = (c.verdict == "usable_new_main").sum()
rows.append(dict(sample="new_main_candidates", n=60, same=k, variant=0, wrong=60 - k,
                 precision_same=f"{100*k/60:.0f}% {wilson(k, 60)}", precision_same_or_variant=""))
out = pd.DataFrame(rows); out.to_csv(H / "precision_summary.csv", index=False); print(out.to_string(index=False))
