"""Fetchers with a fake transport: no network access in tests."""

import json
import urllib.parse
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
    def __init__(self, fail: set[str] | None = None):
        self.requests: list[Request] = []
        self.fail = fail or set()

    def __call__(self, req: Request, timeout: float) -> bytes:
        self.requests.append(req)
        query = urllib.parse.parse_qs(req.data.decode())["query"][0]
        name = next(n for n, q in fwd.QUERIES.items() if q == query)
        if name in self.fail:
            raise OSError("HTTP 504")
        b = {"item": {"type": "uri", "value": "http://www.wikidata.org/entity/Q42"},
             "label": {"type": "literal", "value": f"row for {name}"}}
        return json.dumps({"results": {"bindings": [b]}}).encode()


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
    m = fwd.fetch(tmp_path, only=["labels", "country"], transport=fake, sleep=no_sleep)
    assert len(fake.requests) == 2
    assert json.loads((tmp_path / "labels.json").read_text()) == [{"item": "Q42", "label": "row for labels"}]
    assert fake.requests[0].get_header("User-agent") == USER_AGENT
    (tmp_path / "country.json").unlink()
    m = fwd.fetch(tmp_path, only=["labels", "country"], transport=fake, sleep=no_sleep)
    assert len(fake.requests) == 3
    assert {f["name"]: f["origin"] for f in m["files"]} == {"labels.json": "reused", "country.json": "fetched"}


def test_wikidata_failure_keeps_other_files_and_resumes(tmp_path):
    with pytest.raises(FetchError, match="cuisine"):
        fwd.fetch(tmp_path, only=["labels", "cuisine"], transport=FakeSparql(fail={"cuisine"}), sleep=no_sleep)
    m = read_manifest(tmp_path)
    assert [f["name"] for f in m["files"]] == ["labels.json"]
    assert m["groups_failed_this_run"][0]["group"] == "cuisine"
    fake = FakeSparql()
    fwd.fetch(tmp_path, only=["labels", "cuisine"], transport=fake, sleep=no_sleep)
    assert len(fake.requests) == 1  # only the failed query is fetched again


def test_every_category_has_a_query():
    assert all(f"cat_{c}" in fwd.QUERIES for c in fwd.CATEGORIES)
    assert len(fwd.QUERIES) == 7 + len(fwd.CATEGORIES) == 49
