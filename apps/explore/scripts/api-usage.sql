-- Raw call log of the keyed data API (/v1), Workers Analytics Engine dataset
-- `developing_country_api`. The portal's usage pages read D1 (dev_usage_daily);
-- this log is for questions those daily counters cannot answer: time of day,
-- latency, and calls that carried no valid key.
--
-- Columns (src/worker/developer/adapters.ts, makeAnalyticsRecorder):
--   index1  organisation id, or 'anonymous'
--   blob1   key id            blob2  organisation id   blob3  environment id
--   blob4   development | production                    blob5  endpoint (route id)
--   blob6   dataset id        blob7  HTTP status
--   double1 milliseconds      double2 HTTP status
--
-- Run with an API token that has Account > Account Analytics > Read:
--   curl "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/analytics_engine/sql" \
--     -H "Authorization: Bearer $TOKEN" --data-binary @one-query.sql
-- Analytics Engine samples at high volume: always weight by _sample_interval.

-- Calls and latency per endpoint, last 24 hours.
SELECT blob5 AS endpoint,
       SUM(_sample_interval) AS calls,
       SUM(_sample_interval * double1) / SUM(_sample_interval) AS mean_ms,
       quantileWeighted(0.95)(double1, _sample_interval) AS p95_ms
FROM developing_country_api
WHERE timestamp > NOW() - INTERVAL '1' DAY
GROUP BY endpoint
ORDER BY calls DESC;

-- Calls per hour per organisation, last 7 days.
SELECT toStartOfInterval(timestamp, INTERVAL '1' HOUR) AS hour,
       index1 AS organisation,
       SUM(_sample_interval) AS calls
FROM developing_country_api
WHERE timestamp > NOW() - INTERVAL '7' DAY
GROUP BY hour, organisation
ORDER BY hour DESC, calls DESC;

-- Calls refused for a missing or bad key, by endpoint, last 7 days.
SELECT blob5 AS endpoint, blob7 AS status, SUM(_sample_interval) AS calls
FROM developing_country_api
WHERE timestamp > NOW() - INTERVAL '7' DAY AND index1 = 'anonymous'
GROUP BY endpoint, status
ORDER BY calls DESC;
