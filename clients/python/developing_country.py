"""developing-country.org data API client. One file, standard library only (Python 3.9+).

    from developing_country import DevelopingCountry
    dc = DevelopingCountry(os.environ["DC_API_KEY"])
    cpi = dc.rows("ccpi-monthly", **{"period.gte": "2025-01", "sort": "period"})

With pandas:  pd.DataFrame(dc.rows("ccpi-monthly"))

Reference: https://explore.developing-country.org/developers/reference
"""

from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Iterator

__all__ = ["DevelopingCountry", "DevelopingCountryError"]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:  # a redirect could carry the key elsewhere
        return None


_NO_REDIRECTS = urllib.request.build_opener(_NoRedirect)


class DevelopingCountryError(Exception):
    """An API error. Branch on ``code`` (stable); ``detail`` is for people."""

    def __init__(self, problem: dict[str, Any]):
        self.status: int = problem.get("status", 0)
        self.code: str = problem.get("code", "unknown")
        self.detail: str = problem.get("detail", "")
        self.request_id: str | None = problem.get("request_id")
        self.problem = problem
        super().__init__(f"{self.code}: {self.detail}")


class DevelopingCountry:
    def __init__(self, api_key: str, base_url: str = "https://api.developing-country.org/v1", max_retries: int = 2, timeout: float = 30.0):
        if not api_key:
            raise ValueError("api_key is required. Get one at https://explore.developing-country.org/developers")
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.max_retries = max_retries
        self.timeout = timeout

    def request(self, path: str, query: dict[str, Any] | None = None, accept: str = "application/json") -> bytes:
        """One request. ``path`` is relative to the base URL, or a full URL (a ``links.next`` value)."""
        url = path if path.startswith("http") else f"{self.base_url}{path}"
        # The key is only ever sent to the API it was made for, whatever link is followed.
        ours, theirs = urllib.parse.urlsplit(self.base_url), urllib.parse.urlsplit(url)
        if (theirs.scheme, theirs.netloc) != (ours.scheme, ours.netloc):
            raise ValueError(f"refusing to send the API key to {theirs.scheme}://{theirs.netloc}")
        pairs = {k: ",".join(map(str, v)) if isinstance(v, (list, tuple)) else str(v).lower() if isinstance(v, bool) else str(v) for k, v in (query or {}).items() if v is not None}
        if pairs:
            url += ("&" if "?" in url else "?") + urllib.parse.urlencode(pairs)
        attempt = 0
        while True:
            req = urllib.request.Request(url, headers={"Authorization": f"Bearer {self.api_key}", "Accept": accept, "User-Agent": "developing-country-python/1"})
            try:
                with _NO_REDIRECTS.open(req, timeout=self.timeout) as response:
                    return response.read()
            except urllib.error.HTTPError as error:
                try:
                    problem = json.loads(error.read())
                except ValueError:
                    problem = {"status": error.code, "code": "unknown", "detail": error.reason}
                # A per-minute limit clears quickly; a spent monthly quota does not, so only the first is retried.
                if problem.get("code") == "rate_limited" and attempt < self.max_retries:
                    time.sleep(int(error.headers.get("Retry-After", 60)))
                    attempt += 1
                    continue
                raise DevelopingCountryError(problem) from None

    def json(self, path: str, query: dict[str, Any] | None = None) -> dict[str, Any]:
        return json.loads(self.request(path, query))

    def pages(self, path: str, query: dict[str, Any] | None = None) -> Iterator[dict[str, Any]]:
        """Every item of a paged list, following ``links.next``."""
        body = self.json(path, query)
        while True:
            yield from body.get("data", body.get("features", []))
            next_url = (body.get("links") or {}).get("next")
            if not next_url:
                return
            body = self.json(next_url)

    def datasets(self, **query: Any) -> list[dict[str, Any]]:
        """The catalogue. Filters: q, kind, publisher, licence_status, updated_since."""
        return list(self.pages("/datasets", {"limit": 500, **query}))

    def dataset(self, dataset_id: str) -> dict[str, Any]:
        """One dataset: fields, sources, licence, citation, version."""
        return self.json(f"/datasets/{urllib.parse.quote(dataset_id)}")["data"]

    def rows(self, dataset_id: str, **query: Any) -> list[dict[str, Any]]:
        """Every matching row. Filters are field names: rows("x", district="Colombo", **{"year.gte": 2020})."""
        return list(self.pages(f"/datasets/{urllib.parse.quote(dataset_id)}/rows", {"limit": 5000, **query}))

    def csv(self, dataset_id: str, **query: Any) -> str:
        return self.request(f"/datasets/{urllib.parse.quote(dataset_id)}/rows.csv", {"limit": 50000, **query}, accept="text/csv").decode("utf-8")

    def aggregate(self, dataset_id: str, **query: Any) -> list[dict[str, Any]]:
        """Grouped totals: aggregate("x", group_by="year", sum="population", count=True)."""
        return self.json(f"/datasets/{urllib.parse.quote(dataset_id)}/aggregate", query)["data"]

    def features(self, dataset_id: str, **query: Any) -> list[dict[str, Any]]:
        """GeoJSON features: features("metro", bbox=[79.8, 6.85, 79.95, 7.0]) or near=[lng, lat], radius_km=5."""
        return list(self.pages(f"/datasets/{urllib.parse.quote(dataset_id)}/features", {"limit": 1000, **query}))

    def changes(self, since: str | None = None) -> list[dict[str, Any]]:
        """Datasets refreshed on or after a day (YYYY-MM-DD), newest first."""
        return list(self.pages("/changes", {"limit": 500, "since": since}))
