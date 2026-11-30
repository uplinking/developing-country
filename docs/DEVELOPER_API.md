# Developer API and portal

The keyed, versioned data API for people building apps on
developing-country.org, and the portal where they get keys and see their usage.

- API: `https://api.developing-country.org/v1` (also served at
  `https://explore.developing-country.org/v1`)
- Portal: <https://explore.developing-country.org/developers>
- Reference, rendered from the OpenAPI document:
  <https://explore.developing-country.org/developers/reference>
- OpenAPI 3.1: `https://api.developing-country.org/v1/openapi.json`

The MCP server ([MCP.md](MCP.md)) and the keyless table export
([DATA_API.md](DATA_API.md)) are unchanged.

## The API

| Request | Returns |
| --- | --- |
| `GET /v1` | index of links; no key |
| `GET /v1/datasets` | the catalogue: every Indicator Table and every spatial dataset with a public file |
| `GET /v1/datasets/{id}` | one dataset: fields, sources, vintage, licence, citation; spatial datasets list their files under `distributions` |
| `GET /v1/datasets/{id}/rows` | rows as JSON (`Accept: text/csv` or `?format=csv` for CSV) |
| `GET /v1/datasets/{id}/rows.csv` | rows as CSV |
| `GET /v1/openapi.json` | the OpenAPI 3.1 document; no key |
| `GET /v1/llms.txt` | the whole API as one Markdown page for AI agents; no key |
| `GET /v1/docs` | redirects to the rendered reference; no key |

Conventions, the same on every route:

- **Envelope.** `{ "data": …, "meta": …, "links": … }`. `meta` on a list has
  `total`, `returned`, `limit`, `offset`. `links.next` is the next page or
  `null`. The same links travel in an RFC 8288 `Link` header, with
  `describedby` and `license` (or `terms-of-service`) on rows.
- **Paging.** `limit` and `offset`. Rows: default 1,000, at most 50,000.
  Datasets: default 100, at most 500.
- **Filtering.** On rows, any field of the dataset: `?district=Colombo`,
  `?district=Colombo,Gampaha`, `?year.gte=2020&year.lte=2024`. At most eight.
  On the catalogue: `q`, `kind`, `publisher`, `licence_status`.
- **Sorting and fields.** `?sort=-year,district` and `?fields=year,value`.
- **Errors.** RFC 9457 problem details (`application/problem+json`) with a
  stable `code`, the offending `parameter` where there is one, and a
  `request_id`.
- **Caching.** Every `200` has a strong `ETag`; send it back as
  `If-None-Match` for `304`. `Cache-Control: private, max-age=300`.
- **Provenance.** Source, vintage and licence are in `meta` on rows, in full on
  the dataset, and in `X-Licence-Status` / `X-Dataset-Version` on CSV.

The row grammar is the one `/api/tables` already uses; rows come through the
same bounded select as the MCP `query_data` tool, so there is still one way to
read a table.

### Keys

A key looks like `dc_live_k3m9x2p7q4wz_<32 characters>` (production) or
`dc_dev_…` (development). The part before the last underscore is the **client
id**, shown in the portal and in usage. The part after it is the **token**,
shown once at creation. Send the whole key as `Authorization: Bearer …` or
`X-API-Key`, or the two halves as HTTP Basic (`curl -u CLIENT_ID:TOKEN`).

Only a SHA-256 hash of the key is stored. A lost key cannot be recovered;
rotate it. Rotation issues a new key at once and keeps the old one working for
24 hours.

A key is server-side unless its owner lists websites that may use it from a
browser. A call that carries an `Origin` header not on that list gets `403
origin_not_allowed`. This stops other websites using a key copied out of a web
page; it does not stop a copied key being used from a script.

### Limits

600 calls a minute for a production key, 120 for a development key, enforced by
the Workers Rate Limiting binding. Over the limit: `429 rate_limited` with
`Retry-After`. Every keyed response carries `RateLimit-Policy` and
`X-RateLimit-Limit`. The binding counts per Cloudflare location and does not
report a remaining count, so there is no `X-RateLimit-Remaining` in production.

The numbers live in two places that a test keeps equal:
`apps/explore/wrangler.jsonc` (`ratelimits`) and
`apps/explore/src/worker/developer/limits.ts`.

## The portal

`/developers` on the explorer Worker: a console with a sidebar (API keys,
Usage, Quick start, API reference). It uses the same account as the explorer
and the MCP server (Better Auth), so someone already signed in only has to add
their organisation.

1. Register: company name, website (required; must be a public `http(s)`
   address whose host exists in DNS), contact email, password.
2. Confirm the email. Keys cannot be created before that.
3. Two environments exist from the start, Development and Production. Up to
   six per organisation, ten active keys per environment (plus up to ten
   still retiring after a rotation).
4. Create, rename, restrict to websites, rotate and revoke keys.
5. Usage: calls per day, and by key, environment, endpoint and dataset.

### Owner view

`/developers/owner` lists every organisation with website, contact, keys, calls
and last call, and drills into one organisation's keys and usage. From there a
key or a whole organisation can be suspended and restored.

It is gated by the `DEVELOPER_PORTAL_OWNERS` secret: a comma-separated list of
account emails. The signed-in account's email must be on the list **and**
confirmed. With the secret unset nobody can open it. Everyone else gets `404`
from `/api/developer/admin/*`, so the view does not announce itself.

## How it is built

| Piece | Where |
| --- | --- |
| Route table and OpenAPI generation | `apps/explore/src/worker/v1/routes.ts` |
| Gateway: CORS, key, origin, limit, ETag, metering | `apps/explore/src/worker/v1/gateway.ts` |
| Catalogue, dataset and rows handlers | `apps/explore/src/worker/v1/datasets.ts` |
| Ports | `apps/explore/src/worker/developer/ports.ts` |
| D1 adapter | `apps/explore/src/worker/developer/d1Store.ts` |
| Rate limit, Analytics Engine, email, DNS adapters | `apps/explore/src/worker/developer/adapters.ts` |
| Composition root (the only reader of `env`) | `apps/explore/src/worker/developer/compose.ts` |
| Portal endpoints | `apps/explore/src/worker/developer/portalApi.ts` |
| Portal pages | `apps/explore/src/developer/` |
| Tables | `apps/explore/migrations/0015_developer_portal.sql` |

Metering: after a response is built, the gateway hands one record (key,
organisation, environment, endpoint, dataset, status, time, duration) to
`ctx.waitUntil`. It is written twice: an upsert into `dev_usage_daily` in D1,
which both usage views read, and a point in the Analytics Engine dataset
`developing_country_api` for finer questions
(`apps/explore/scripts/api-usage.sql`). A failed write is logged and never
reaches the caller.

A key's grant is cached for 60 seconds per isolate, so a busy key costs one D1
point read a minute. A revocation or suspension therefore takes up to a minute
to apply everywhere.

## Running it locally

```bash
bun run db:migrate:local
bun run build:explore
bun run cf:dev
```

With `DEV_AUTH="1"` in `apps/explore/.dev.vars` you are signed in as
`dev@local` with a confirmed email; add `DEVELOPER_PORTAL_OWNERS="dev@local"`
to see the owner view. Without the rate-limit bindings an in-memory limiter
runs. Verification email is written to `.wrangler/tmp/email/` instead of sent.

## Operating it

First deploy (see the pull request that added this file for the full list):

1. Apply migration `0015`: `bun run db:migrate:remote`.
2. Onboard `developing-country.org` to Cloudflare Email Sending, so the
   `EMAIL` binding can send from `developers@developing-country.org`.
3. `wrangler secret put DEVELOPER_PORTAL_OWNERS` with the owner emails.
4. Deploy the explorer Worker. The deploy creates the
   `api.developing-country.org` DNS record and certificate.

To suspend a key: open `/developers/owner`, open the organisation, choose
**Suspend** on the key and give a reason. The developer sees the reason in
their portal and the API answers `403 suspended`. A suspended key does not
stop the organisation creating another; suspend the organisation for that.

## For AI coding agents

`GET /v1/llms.txt` (also `/v1/docs.md`) is the whole API as one Markdown page:
how to authenticate, every endpoint and parameter, the response shapes, the
error codes, working JavaScript and Python, and the list of dataset ids. It is
public and generated from the same route table and catalogue as the API
(`apps/explore/src/worker/v1/agentGuide.ts`), so it stays true. The console's
Quick start and API reference pages have a **Copy for your AI agent** button
that puts this page on the clipboard.
