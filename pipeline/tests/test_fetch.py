"""Fetchers with a fake transport: no network access in tests."""

import json
import urllib.parse
from email.message import Message
from urllib.error import HTTPError
from urllib.request import Request

import pytest

from flavor_pipeline import USER_AGENT
from flavor_pipeline.fetch import wikidata as fwd
from flavor_pipeline.fetch import worldcuisines as fwc
from flavor_pipeline.fetch.http import FetchError, request_json
from flavor_pipeline.io import read_manifest, sha256_file

WC_ROWS = [{"name": f"Dish {i}", "alias": "[]", "countries": ["Japan"], "region1": "Eastern Asia",
            "image1": f"https://example.org/{i}.jpg"} for i in range(5)]


def no_sleep(_seconds):
    return None


class FakeWC:
    def __init__(self):
        self.requests: list[Request] = []

    def __call__(self, req: Request, timeout: float) -> bytes:
        self.requests.append(req)
        q = urllib.parse.parse_qs(urllib.parse.urlparse(req.full_url).query)
        off, n = int(q["offset"][0]), int(q["length"][0])
        rows = [{"row_idx": i, "row": WC_ROWS[i]} for i in range(off, min(off + n, len(WC_ROWS)))]
        return json.dumps({"num_rows_total": len(WC_ROWS), "rows": rows}).encode()


class FakeSparql:
    """Answers every Wikidata query (or query shard) with rows derived from its name.

    `fail`: query names whose requests raise; `truncate`: names whose body is cut off mid-JSON;
    `timeout`: names whose requests time out; `rows`: name -> rows to return (split across shards by
    QID last digit, like the real filter); `shuffle`: reverse row order and repeat a row (WDQS has no
    stable order and returns duplicate solutions).
    """

    def __init__(self, fail=None, truncate=None, timeout=None, rows=None, shuffle=False):
        self.requests: list[Request] = []
        self.names: list[str] = []
        self.fail, self.truncate, self.timeout = fail or set(), truncate or set(), timeout or set()
        self.rows = rows or {}
        self.shuffle = shuffle
        self.by_text = {t: (n, i) for n in fwd.QUERIES for i, t in enumerate(fwd.query_texts(n))}

    def __call__(self, req: Request, timeout: float) -> bytes:
        self.requests.append(req)
        query = urllib.parse.parse_qs(req.data.decode())["query"][0]
        name, shard = self.by_text[query]
        self.names.append(name)
        if name in self.fail:
            raise OSError("HTTP 504")
        if name in self.timeout:
            raise TimeoutError("timed out")
        rows = self.rows.get(name, [{"item": "Q42", "label": f"row for {name}"}])
        if name in fwd.SHARDED:
            rows = [r for r in rows if r["item"][-1] == str(shard)]
        if self.shuffle and rows:
            rows = [*reversed(rows), rows[0]]
        body = json.dumps({"results": {"bindings": [
            {k: {"type": "uri" if k == "item" else "literal",
                 "value": (fwd.ENTITY_PREFIX + v) if k == "item" else v} for k, v in r.items()}
            for r in rows]}}).encode()
        if name in self.truncate:
            return body[: len(body) // 2]
        return body


def test_generic_user_agent():
    assert USER_AGENT.startswith("flavor-hunter-pipeline/")
    assert "@" not in USER_AGENT


def test_request_json_retries_then_gives_up():
    calls = []

    def flaky(req, timeout):
        calls.append(req)
        raise OSError("boom")

    with pytest.raises(FetchError):
        request_json("https://example.org", retries=3, transport=flaky, sleep=no_sleep)
    assert len(calls) == 3
    assert calls[0].get_header("User-agent") == USER_AGENT


def test_wc_pagination_and_text_only():
    fake = FakeWC()
    rows = fwc.fetch_rows(page_size=2, transport=fake, sleep=no_sleep)
    assert len(fake.requests) == 3
    assert [r["row_idx"] for r in rows] == [0, 1, 2, 3, 4]
    assert all("image1" not in r for r in rows)  # image URLs are dropped in memory
    assert set(rows[0]) == {"row_idx", *fwc.KEEP}


def test_wc_fetch_writes_files_and_manifest(tmp_path):
    fake = FakeWC()
    m = fwc.fetch(tmp_path, transport=fake, sleep=no_sleep)
    assert {f["name"] for f in m["files"]} == {fwc.JSON_FILE, fwc.CSV_FILE}
    for f in m["files"]:
        assert f["rows"] == 5 and f["origin"] == "fetched"
        assert f["sha256"] == sha256_file(tmp_path / f["name"])
    assert m["source_url"] == fwc.DATASET_URL and m["user_agent"] == USER_AGENT
    assert read_manifest(tmp_path) == m


def test_wc_reuses_files_unless_refresh(tmp_path):
    fake = FakeWC()
    fwc.fetch(tmp_path, transport=fake, sleep=no_sleep)
    n = len(fake.requests)
    m2 = fwc.fetch(tmp_path, transport=fake, sleep=no_sleep)
    assert len(fake.requests) == n  # no network on the second run
    assert {f["origin"] for f in m2["files"]} == {"reused"}
    m3 = fwc.fetch(tmp_path, refresh=True, transport=fake, sleep=no_sleep)
    assert len(fake.requests) > n
    assert {f["origin"] for f in m3["files"]} == {"fetched"}


def test_existing_files_without_manifest_are_adopted(tmp_path):
    (tmp_path / fwc.JSON_FILE).write_text("[1, 2]")
    (tmp_path / fwc.CSV_FILE).write_text("a\n1\n2\n")

    def no_network(req, timeout):
        raise AssertionError("must not fetch")

    m = fwc.fetch(tmp_path, transport=no_network, sleep=no_sleep)
    assert {f["origin"] for f in m["files"]} == {"adopted"}
    assert [f["rows"] for f in m["files"]] == [2, 2]


def test_wikidata_fetch_only_missing_and_shortens_uris(tmp_path):
    fake = FakeSparql()
    m = fwd.fetch(tmp_path, only=["labels", "cuisine"], transport=fake, sleep=no_sleep)
    assert len(fake.requests) == 2
    assert json.loads((tmp_path / "labels.json").read_text()) == [{"item": "Q42", "label": "row for labels"}]
    assert fake.requests[0].get_header("User-agent") == USER_AGENT
    (tmp_path / "cuisine.json").unlink()
    m = fwd.fetch(tmp_path, only=["labels", "cuisine"], transport=fake, sleep=no_sleep)
    assert len(fake.requests) == 3
    assert {f["name"]: f["origin"] for f in m["files"]} == {"labels.json": "reused", "cuisine.json": "fetched"}


def test_wikidata_failure_keeps_other_files_and_resumes(tmp_path):
    m = fwd.fetch(tmp_path, only=["labels", "cuisine"], transport=FakeSparql(fail={"cuisine"}), sleep=no_sleep)
    assert [f["name"] for f in m["files"]] == ["labels.json"]
    assert read_manifest(tmp_path) == m
    assert m["groups_failed_this_run"][0]["group"] == "cuisine"
    assert m["groups_failed_this_run"][0]["fallback"] == "none"  # nothing on disk to fall back to
    fake = FakeSparql()
    fwd.fetch(tmp_path, only=["labels", "cuisine"], transport=fake, sleep=no_sleep)
    assert len(fake.requests) == 1  # only the failed query is fetched again


def test_large_queries_are_sharded_by_qid_last_digit(tmp_path):
    assert {"materials", "country", "native_labels"} <= set(fwd.SHARDED)
    texts = fwd.query_texts("materials")
    assert len(texts) == fwd.SHARDS == 10 and len(set(texts)) == 10
    assert all('STRENDS(STR(?item), "' in t for t in texts)
    assert fwd.query_texts("labels") == [fwd.QUERIES["labels"]]  # small queries stay one request
    rows = [{"item": f"Q{i}", "matLabel": f"m{i}"} for i in range(1, 31)]
    fake = FakeSparql(rows={"materials": rows})
    m = fwd.fetch(tmp_path, only=["materials"], transport=fake, sleep=no_sleep)
    assert fake.names == ["materials"] * 10
    written = json.loads((tmp_path / "materials.json").read_text())
    assert sorted(written, key=lambda r: int(r["item"][1:])) == rows  # every shard merged, nothing lost
    assert m["files"][0]["rows"] == 30


def test_native_labels_query_is_fetched_and_sharded(tmp_path):
    rows = [{"item": "Q2", "lang": "zh", "label": "\u5927\u76d8\u9e21"}]
    fake = FakeSparql(rows={"native_labels": rows})
    fwd.fetch(tmp_path, only=["native_labels"], transport=fake, sleep=no_sleep)
    assert json.loads((tmp_path / "native_labels.json").read_text(encoding="utf-8")) == rows
    assert len(fake.requests) == fwd.SHARDS


def test_refetching_unchanged_data_gives_identical_hashes(tmp_path):
    rows = {"labels": [{"item": f"Q{i}", "label": f"dish {i}"} for i in range(5)],
            "country": [{"item": f"Q{i}", "country": "Q148", "countryLabel": "China"} for i in range(5)]}
    m1 = fwd.fetch(tmp_path, only=["labels", "country"], transport=FakeSparql(rows=rows), sleep=no_sleep)
    # second fetch: same content, different order, one duplicate solution per response
    m2 = fwd.fetch(tmp_path, only=["labels", "country"], refresh=True,
                   transport=FakeSparql(rows=rows, shuffle=True), sleep=no_sleep)
    assert [f["origin"] for f in m2["files"]] == ["fetched", "fetched"]
    assert [f["sha256"] for f in m2["files"]] == [f["sha256"] for f in m1["files"]]
    assert m2["files"][0]["rows"] == 5  # exact duplicate rows are dropped


def test_truncated_refresh_falls_back_to_previous_file_and_keeps_provenance(tmp_path):
    first = fwd.fetch(tmp_path, only=["labels", "materials"], transport=FakeSparql(), sleep=no_sleep)
    prev = {f["name"]: f for f in first["files"]}
    before = (tmp_path / "materials.json").read_bytes()
    m = fwd.fetch(tmp_path, only=["labels", "materials"], refresh=True,
                  transport=FakeSparql(truncate={"materials"}), sleep=no_sleep)  # no exception
    files = {f["name"]: f for f in m["files"]}
    assert (tmp_path / "materials.json").read_bytes() == before
    kept = files["materials.json"]
    for k in ("sha256", "rows", "fetched_at", "origin"):
        assert kept[k] == prev["materials.json"][k]  # provenance of the previous fetch, not re-adopted
    assert kept["origin"] == "fetched"
    assert "refresh_failed_at" in kept
    assert files["labels.json"]["origin"] == "fetched"
    [fail] = m["groups_failed_this_run"]
    assert fail["group"] == "materials" and fail["fallback"] == "previous_file"
    # the next plain run reuses the old file with its original provenance
    m3 = fwd.fetch(tmp_path, only=["labels", "materials"], transport=FakeSparql(fail={"materials"}),
                   sleep=no_sleep)
    again = {f["name"]: f for f in m3["files"]}["materials.json"]
    assert again["origin"] == "reused" and again["fetched_at"] == prev["materials.json"]["fetched_at"]


def test_timeout_without_previous_file_is_reported_not_raised(tmp_path):
    m = fwd.fetch(tmp_path, only=["labels", "country"], transport=FakeSparql(timeout={"country"}),
                  sleep=no_sleep)
    assert [f["name"] for f in m["files"]] == ["labels.json"]
    [fail] = m["groups_failed_this_run"]
    assert fail["group"] == "country" and fail["fallback"] == "none" and "timed out" in fail["error"]
    assert not (tmp_path / "country.json").exists()


def test_request_json_honours_retry_after_on_429():
    slept = []
    calls = []

    def limited(req, timeout):
        calls.append(req)
        if len(calls) == 1:
            raise HTTPError(req.full_url, 429, "Too Many Requests", _hdrs(), None)
        return b"{}"

    assert request_json("https://example.org", retries=3, backoff=1.0, transport=limited,
                        sleep=slept.append) == {}
    assert slept == [17.0]


def _hdrs():
    h = Message()
    h["Retry-After"] = "17"
    return h


def test_every_category_has_a_query():
    assert all(f"cat_{c}" in fwd.QUERIES for c in fwd.CATEGORIES)
    assert len(fwd.QUERIES) == 8 + len(fwd.CATEGORIES) == 50


def test_native_queries_take_labels_and_alt_labels_in_the_language_family_of_the_country():
    """#175: a Taiwan dish's official language code is zh-tw, but its Chinese labels are tagged zh, zh-hant,
    zh-hans ...: the queries compare the primary language subtag and return each label's own tag."""
    for name, prop in (("native_labels", "rdfs:label"), ("native_altlabels", "skos:altLabel")):
        q = fwd.QUERIES[name]
        assert prop in q and "wdt:P424" in q and "wdt:P37" in q
        assert 'STRBEFORE(CONCAT(?lang, "-"), "-")' in q  # primary subtag of the label's language
        assert "BIND(LANG(" in q and "AS ?lang)" in q
        assert name in fwd.SHARDED


def test_native_altlabels_query_is_fetched_and_sharded(tmp_path):
    rows = [{"item": "Q2", "lang": "zh-hant", "label": "\u5927\u76e4\u96de"}]
    fake = FakeSparql(rows={"native_altlabels": rows})
    fwd.fetch(tmp_path, only=["native_altlabels"], transport=fake, sleep=no_sleep)
    assert json.loads((tmp_path / "native_altlabels.json").read_text(encoding="utf-8")) == rows
    assert len(fake.requests) == fwd.SHARDS
