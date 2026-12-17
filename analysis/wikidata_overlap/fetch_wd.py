"""Fetch Wikidata dish items (text facts only) via the public SPARQL endpoint.
Dish set = items that are an instance or subclass of anything under 'dish' (Q746549).
Writes raw query results (one JSON per query) into the output folder. CC0 data."""
import json, sys, time, pathlib, urllib.parse, urllib.request

OUT = pathlib.Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
EP = "https://query.wikidata.org/sparql"
UA = "FlavorHunterResearch/0.1 (dish-overlap analysis; python-urllib)"
DISH = "?item (wdt:P31|wdt:P279)/wdt:P279* wd:Q746549 ."

QUERIES = {
    # label, sitelink count, English Wikipedia article
    "labels": f"""SELECT ?item ?label ?sitelinks ?enwiki WHERE {{ {DISH}
        ?item rdfs:label ?label . FILTER(LANG(?label)="en")
        OPTIONAL {{ ?item wikibase:sitelinks ?sitelinks }}
        OPTIONAL {{ ?enwiki schema:about ?item ; schema:isPartOf <https://en.wikipedia.org/> }} }}""",
    "altlabels": f"""SELECT ?item ?alt WHERE {{ {DISH}
        ?item skos:altLabel ?alt . FILTER(LANG(?alt)="en") }}""",
    "country": f"""SELECT ?item ?country ?countryLabel WHERE {{ {DISH}
        ?item wdt:P495 ?country . ?country rdfs:label ?countryLabel . FILTER(LANG(?countryLabel)="en") }}""",
    "cuisine": f"""SELECT ?item ?cuisineLabel ?cuisineCountryLabel WHERE {{ {DISH}
        ?item wdt:P2012 ?cuisine . ?cuisine rdfs:label ?cuisineLabel . FILTER(LANG(?cuisineLabel)="en")
        OPTIONAL {{ ?cuisine wdt:P17 ?cc . ?cc rdfs:label ?cuisineCountryLabel . FILTER(LANG(?cuisineCountryLabel)="en") }} }}""",
    "materials": f"""SELECT ?item ?matLabel WHERE {{ {DISH}
        ?item (wdt:P186|wdt:P527) ?mat . ?mat rdfs:label ?matLabel . FILTER(LANG(?matLabel)="en") }}""",
    "direct_classes": f"""SELECT ?item ?cls WHERE {{ {DISH} ?item (wdt:P31|wdt:P279) ?cls . }}""",
}
# category membership (transitive); used to sort items into main-like / sweet / bread / ...
CATS = {
    "dessert": "Q182940", "confectionery": "Q5159627", "cake": "Q13276", "cookie": "Q13266", "candy": "Q185583",
    "sweet_dish": "Q2382369", "ice_cream": "Q13233", "pudding": "Q9053",
    "bread": "Q7802", "pastry": "Q477248", "baked_good": "Q2251745",
    "drink": "Q40050", "sauce": "Q178359", "condiment": "Q2596997",
    "snack": "Q749316", "appetizer": "Q1628963", "side_dish": "Q3688975", "salad": "Q9266", "street_food": "Q1316209",
    "meat_dish": "Q1427844", "fish_dish": "Q18679149", "seafood_dish": "Q11559422", "chicken_dish": "Q27994917",
    "pork_dish": "Q28100020", "beef_dish": "Q28100368", "lamb_dish": "Q18697490", "rice_dish": "Q21976260",
    "noodle_dish": "Q98826752", "pasta_dish": "Q18679685", "pasta": "Q178", "soup": "Q41415", "stew": "Q2920963",
    "curry": "Q164606", "pizza": "Q177", "egg_dish": "Q28100194", "vegetable_dish": "Q84431525",
    "potato_dish": "Q10514020", "sandwich": "Q28803", "dumpling": "Q1854639", "main_course": "Q772630",
    "porridge": "Q186817", "kebab": "Q179010",
}
for name, q in CATS.items():
    QUERIES[f"cat_{name}"] = f"""SELECT DISTINCT ?item WHERE {{ ?item (wdt:P31|wdt:P279)/wdt:P279* wd:{q} . }}"""  # intersected with the dish set locally

def run(q):
    data = urllib.parse.urlencode({"query": q}).encode()
    req = urllib.request.Request(EP, data=data, headers={"User-Agent": UA, "Accept": "application/sparql-results+json",
                                                         "Content-Type": "application/x-www-form-urlencoded"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                return json.load(r)["results"]["bindings"]
        except Exception as e:
            print("  retry", attempt, e); time.sleep(10 * (attempt + 1))
    print("  GAVE UP on this query"); return None

only = sys.argv[2:]
for name, q in QUERIES.items():
    if only and name not in only: continue
    rows = run(q)
    if rows is None: continue
    simple = [{k: v["value"].replace("http://www.wikidata.org/entity/", "") for k, v in b.items()} for b in rows]
    (OUT / f"{name}.json").write_text(json.dumps(simple, ensure_ascii=False))
    print(name, len(simple)); time.sleep(2)
