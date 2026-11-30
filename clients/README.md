# API clients

Small, dependency-free clients for the developing-country.org data API. Each is
one file you can copy into a project. They are not published to npm or PyPI yet.

| Language | File | Needs |
| --- | --- | --- |
| JavaScript / TypeScript | [`javascript/developing-country.mjs`](javascript/developing-country.mjs) | Node 18+, Bun, Deno or Workers |
| Python | [`python/developing_country.py`](python/developing_country.py) | Python 3.9+, standard library only |

Both read a key you pass in (keep it in `DC_API_KEY`), follow paging for you,
wait and retry on a per-minute `429`, and raise an error carrying the API's
stable `code` on any other failure.

```js
import { DevelopingCountry } from './developing-country.mjs'
const dc = new DevelopingCountry({ apiKey: process.env.DC_API_KEY })
const byYear = await dc.aggregate('population-estimates-district', { group_by: 'year', sum: 'population' })
const stops = await dc.features('metro', { near: [79.85, 6.93], radius_km: 2 })
```

```python
from developing_country import DevelopingCountry
dc = DevelopingCountry(os.environ["DC_API_KEY"])
cpi = dc.rows("ccpi-monthly", **{"period.gte": "2025-01", "sort": "period"})
```

The JavaScript client is tested against the real API code in
`apps/explore/src/worker/v1/client.test.ts`. API reference:
<https://explore.developing-country.org/developers/reference>.
