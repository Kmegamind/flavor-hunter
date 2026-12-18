"""HTTP with a generic User-Agent, retries and an injectable transport (tests never touch the network)."""

import json
import logging
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from typing import Any

from flavor_pipeline import USER_AGENT

log = logging.getLogger(__name__)

# transport(request, timeout_seconds) -> response body
Transport = Callable[[urllib.request.Request, float], bytes]
Sleep = Callable[[float], None]


class FetchError(RuntimeError):
    pass


def urllib_transport(req: urllib.request.Request, timeout: float) -> bytes:
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def request_json(
    url: str,
    *,
    data: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 60,
    retries: int = 5,
    backoff: float = 3.0,
    transport: Transport = urllib_transport,
    sleep: Sleep = time.sleep,
) -> Any:
    """GET (or POST when `data` is given) and parse JSON, retrying with linear back-off."""
    hdrs = {"User-Agent": USER_AGENT, **(headers or {})}
    last: Exception | None = None
    for attempt in range(retries):
        req = urllib.request.Request(url, data=data, headers=hdrs)
        try:
            return json.loads(transport(req, timeout))
        except Exception as e:  # network errors, HTTP 429/5xx, truncated JSON
            last = e
            log.warning("request failed (attempt %d/%d): %s", attempt + 1, retries, e)
            if attempt + 1 < retries:
                sleep(_retry_after(e) or backoff * (attempt + 1))
    raise FetchError(f"giving up on {url}: {last}") from last


def _retry_after(e: Exception, cap: float = 300.0) -> float | None:
    """Seconds the server asked us to wait (HTTP 429/503 `Retry-After`, as WDQS sends), capped."""
    if not isinstance(e, urllib.error.HTTPError) or e.code not in (429, 503) or e.headers is None:
        return None
    try:
        return min(float(e.headers.get("Retry-After", "")), cap)
    except ValueError:
        return None
