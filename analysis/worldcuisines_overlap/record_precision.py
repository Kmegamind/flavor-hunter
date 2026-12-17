"""Draw the precision sample (50 random best-for-ours pairs per tier, seed 7) from candidate_pairs_all.csv and
attach the manual verdicts made by reading each pair on 2026-12-17.
Verdicts: same = same dish; variant = parent/child or regional variant of the same dish;
component = WC row is only an ingredient / component of our dish; wrong = different dish."""
import pandas as pd, pathlib
H = pathlib.Path(__file__).resolve().parent
a = pd.read_csv(H / "candidate_pairs_all.csv")
b = a[a.is_best_for_ours]
parts = []
for tier in ["exact", "alias", "fuzzy_high", "fuzzy_review", "related_contains"]:
    x = b[b.tier == tier]
    parts.append(x.sample(min(50, len(x)), random_state=7))
s = pd.concat(parts)[["tier", "score", "country_agree", "dish_id", "canonical_name", "variant_label", "our_country",
                      "meal_role", "wc_name", "wc_countries", "wc_fine"]]
s.insert(0, "sample_id", range(1, len(s) + 1))
v = {i: "same" for i in range(1, 251)}
for i in [54, 60, 63, 76, 82, 83, 84, 89, 91, 100]: v[i] = "variant"
v[64] = "wrong"                                     # Mac and cheese -> Kraft Dinner (a brand)
for i in [121, 132, 136]: v[i] = "variant"
for i in [103, 129]: v[i] = "wrong"                 # Bun moc->Bun oc ; Mechouia (salad)->Mechoui (roast lamb)
for i in range(151, 201): v[i] = "wrong"
for i in [159, 160, 194, 198]: v[i] = "same"
for i in [155, 157, 174, 176, 187, 193]: v[i] = "variant"
for i in range(201, 251): v[i] = "variant"
for i in [219, 235, 238, 243]: v[i] = "same"
for i in [208, 212, 213, 214, 216, 223, 224, 225, 229, 230, 232, 236, 237, 241, 247, 248, 250]: v[i] = "component"
s["verdict"] = s["sample_id"].map(v)
s.to_csv(H / "precision_sample.csv", index=False)
t = pd.crosstab(s["tier"], s["verdict"])
t["n"] = t.sum(axis=1)
t["precision_strict_same"] = (t.get("same", 0) / t["n"]).round(2)
t["precision_lenient_same_or_variant"] = ((t.get("same", 0) + t.get("variant", 0)) / t["n"]).round(2)
print(t.to_string())
# sanity: the verdict ids must still point at the pairs that were read
assert s.loc[s.sample_id == 64, "wc_name"].item() == "Kraft Dinner"
assert s.loc[s.sample_id == 129, "wc_name"].item() == "Méchoui"
assert s.loc[s.sample_id == 243, "canonical_name"].item() == "Sundae"
t.to_csv(H / "precision_summary.csv")
