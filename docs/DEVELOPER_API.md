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
| `GET /v1/datasets/{id}/aggregate` | grouped counts, sums, means, minimums and maximums |
| `GET /v1/datasets/{id}/features` | GeoJSON features of a spatial dataset, by box, distance or property |
| `GET /v1/changes` | datasets refreshed since a day, each with a `version` |
| `GET /v1/changes.atom` | the same as an Atom feed; no key |
| `GET /v1/changelog` | changes to the API itself; no key |
| `GET /v1/health` | database and dataset checks, for an outside monitor; no key |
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

120 calls a minute for a production key, 30 for a development key. The limits
are low on purpose: the data is published tables that change monthly at most,
so a client should fetch a table once and keep it (every response carries an
`ETag`). Over the
limit: `429 rate_limited` with `Retry-After`. Every keyed response carries
`RateLimit-Policy` and `X-RateLimit-Limit`.

Two counters enforce it. An exact counter inside each Worker instance refuses
the call that passes the limit, then the Workers Rate Limiting binding adds
what it knows about the other instances in the same Cloudflare location. The
binding alone is too loose: on 2 December 2026 it let about 990 calls through
on a key then limited to 120 a minute before its first refusal. The limit is still not strict
worldwide: a caller spread over several instances or locations can exceed it,
and a window that has just turned over starts again from zero. Neither counter
reports a combined remaining count, so there is no `X-RateLimit-Remaining` in
production. The monthly quota is the exact cap.

In front of the Worker, a Cloudflare rate limiting rule on the zone
(Security rules, "Rate limit /data, /analysis and the API per IP") blocks any
address that sends more than 30 requests in 10 seconds to
`api.developing-country.org`, for 10 seconds. Blocked requests never reach the
Worker, so they are not billed; they get Cloudflare's own `429` (error 1015),
not a problem document. The rule lives in the dashboard, not in this
repository, and shares the zone's one free rule with the site's `/data` and
`/analysis` pages. Usage alerts for Workers requests (8,000,000) and D1 rows
written (25,000,000) go to the team address.

The numbers live in two places that a test keeps equal:
`apps/explore/wrangler.jsonc` (`ratelimits`) and
`apps/explore/src/worker/developer/limits.ts`.

## The portal

`/developers` on the explorer Worker: a console with a sidebar (API keys,
Usage, Quick start, API reference). It uses the same account as the explorer
and the MCP server (Better Auth), so someone already signed in only has to add
their organisation.

1. Sign up: company or organisation, website (required; must be a public
   `http(s)` address whose host exists in DNS), then Google, GitHub or email
   and password.
2. Confirm the email. Nothing is created for an address until it is confirmed;
   the organisation is registered straight after.
3. Two environments exist from the start, Development and Production. Up to
   six per organisation, ten active keys per environment (plus up to ten
   still retiring after a rotation). An organisation can send 20 invitations
   a day.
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

## Teams, roles and the audit trail

An organisation has people (`dev_member`), each with a role:

| Role | May |
| --- | --- |
| Owner | everything, including the organisation's details and handing over ownership |
| Admin | create, rotate and revoke keys; add and remove people; accept the terms |
| Member | see keys, usage and logs; change nothing |

An admin adds a member by email; only the owner adds or makes admins. The
invited address accepts or declines once it has signed in with a confirmed
email, and can instead register its own organisation, which declines the
invitation. An address belongs to one organisation. The owner can hand
ownership to an active member and then leave.

An account with an unconfirmed email holds nothing: it cannot register an
organisation, join one, or see who invited it.

**Activity** in the console lists every change to keys, people and settings
with who made it (`dev_audit`). The owner view shows the same trail for any
organisation, including changes made from the owner view itself.

Password reset: the sign-in card has "Forgot password?", which emails a
one-hour link (Better Auth `sendResetPassword`, same sender as verification).

## Terms and dataset access

The API terms are in [API_TERMS.md](API_TERMS.md) and on the console's Terms
page, from one source (`apps/explore/src/shared/apiTerms.ts`). Acceptance is
recorded per organisation with who and when, and is required before keys can
be created. Raising `TERMS_VERSION` asks every organisation to accept again
before it creates more keys; existing keys keep working.

Dataset access, from the owner view:

- **Withhold a dataset** from one organisation or from everyone, with a reason.
  Calls for it answer `403 dataset_withheld` with that reason, and it leaves
  that caller's catalogue. Use this for a publisher's takedown request or a
  licence that rules out an organisation's use.
- **Limit a key to named datasets** (the developer does this on the key). Other
  datasets answer `403 dataset_not_on_key`.

Both take effect within a minute (the key cache).

## Quotas, the keyless limit and the bot check

- **Monthly quota** per organisation: 1,000,000 calls a calendar month (UTC)
  by default, changeable per organisation in the owner view. Over it:
  `429 quota_exceeded`. `X-Quota-Limit` and `X-Quota-Used` are on every keyed
  response. The count is read with the key's grant, so it can trail by up to a
  minute. Only answered calls count: refused, rate-limited and failed calls do
  not, so a leaked or revoked key cannot spend the organisation's month.
- **Warning emails** to the organisation's contact at 80% and 100%, once each
  per month (`dev_quota_notice`).
- **Calls without a valid key** are limited to 20 a minute per caller address
  (`API_RATE_ANON`). The address is used for the count only and is not stored.
- **Bot check** on organisation registration: Cloudflare Turnstile, off until
  `TURNSTILE_SITE_KEY` (a var) and `TURNSTILE_SECRET_KEY` (a secret) are set.

## Request log

Failed keyed calls are kept for seven days: time, path and query, status,
problem code, duration and request id (`dev_request_log`). The console's
Errors page filters by key and finds one call by the `X-Request-Id` a
developer quotes. Keys are never written to it. Successful calls are counted
(Usage) but not listed: logging each one would triple the database writes per
call. Calls turned away at the door (revoked, expired, suspended,
rate-limited, over quota) are counted but not logged; those over a limit are
counted by a one-in-twenty sample. Rows past seven days are hidden at once and
deleted as new ones are written, so nothing needs scheduling.

### What a call costs

One D1 upsert per answered call (the daily counter), plus two more rows when a
call fails (the log and its indexes). At 100 million calls a month that is
about $50 of D1 writes; logging every call would have been about $450.
Analytics Engine carries the per-call detail (`scripts/api-usage.sql`).

## Change policy

- Anything a client could notice goes in `CHANGELOG` in
  `apps/explore/src/worker/v1/extras.ts` (served at `/v1/changelog`, shown in
  the reference).
- A breaking change gets a new version path. A route on its way out is marked
  `deprecated` in the route table at least six months ahead; every response
  from it then carries `Deprecation` and `Sunset` headers, and the OpenAPI
  document marks it deprecated.
- Data changes are separate: every dataset has a `version` (its content
  checksum) that changes exactly when the data does. `/v1/changes?since=` and
  the Atom feed list refreshed datasets. There are no webhooks; a client polls.
- `/v1/health` is the address for an outside uptime monitor. No status page or
  history is built here.

## Clients

One-file JavaScript and Python clients are in [`clients/`](../clients/). They
are not published to npm or PyPI.
