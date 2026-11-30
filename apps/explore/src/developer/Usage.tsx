// Usage views: a daily bar chart (one series, so no legend), headline figures
// and ranked breakdowns. Shared by the developer's Usage tab and the owner view.

import { useEffect, useState, type ReactNode } from 'react'
import { portal, type Count, type Me, type Usage } from './api'

const number = new Intl.NumberFormat('en-GB')
const compact = new Intl.NumberFormat('en-GB', { notation: 'compact', maximumFractionDigits: 1 })

function shortDay(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

/** A round axis maximum at or above the largest value: 1, 2 or 5 times a power of ten. */
function niceMax(value: number): number {
  if (value <= 4) return 4
  const power = 10 ** Math.floor(Math.log10(value))
  const step = [1, 2, 5, 10].find((multiple) => multiple * power >= value)!
  return step * power
}

export function DailyChart({ days }: { days: Array<Count & { day: string }> }) {
  const [hover, setHover] = useState<number | null>(null)
  const width = 960
  const height = 240
  const pad = { top: 12, right: 8, bottom: 26, left: 44 }
  const plotWidth = width - pad.left - pad.right
  const plotHeight = height - pad.top - pad.bottom
  const max = niceMax(Math.max(...days.map((day) => day.calls), 0))
  const slot = plotWidth / Math.max(days.length, 1)
  const bar = Math.max(2, Math.min(28, slot - 2))
  const y = (value: number) => pad.top + plotHeight - (value / max) * plotHeight
  const ticks = [0, max / 2, max]
  const labelEvery = Math.ceil(days.length / 8)
  const active = hover === null ? null : days[hover]

  return (
    <figure className="dev-chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Calls per day, ${days[0]?.day} to ${days.at(-1)?.day}`} onMouseLeave={() => setHover(null)}>
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} className={tick === 0 ? 'dev-chart__base' : 'dev-chart__grid'} />
            <text x={pad.left - 8} y={y(tick) + 4} textAnchor="end" className="dev-chart__tick">{compact.format(tick)}</text>
          </g>
        ))}
        {days.map((day, index) => {
          const x = pad.left + index * slot + (slot - bar) / 2
          const top = y(day.calls)
          const failed = day.calls ? y(day.errors) : y(0)
          return (
            <g key={day.day}>
              {day.calls > 0 && <path className={`dev-chart__bar${hover === index ? ' on' : ''}`} d={`M${x},${y(0)} V${top + 2} Q${x},${top} ${x + 2},${top} H${x + bar - 2} Q${x + bar},${top} ${x + bar},${top + 2} V${y(0)} Z`} />}
              {day.errors > 0 && <rect className="dev-chart__errors" x={x} y={failed} width={bar} height={y(0) - failed} />}
              {index % labelEvery === 0 && <text x={x + bar / 2} y={height - 8} textAnchor="middle" className="dev-chart__tick">{shortDay(day.day)}</text>}
              {/* The hit target is the whole column, not the bar. */}
              <rect x={pad.left + index * slot} y={pad.top} width={slot} height={plotHeight} fill="transparent" onMouseEnter={() => setHover(index)} onFocus={() => setHover(index)} tabIndex={0} aria-label={`${shortDay(day.day)}: ${number.format(day.calls)} calls, ${number.format(day.errors)} errors`} />
            </g>
          )
        })}
      </svg>
      <figcaption className="dev-chart__note" aria-live="polite">
        {active ? <><strong>{shortDay(active.day)}</strong> · {number.format(active.calls)} calls · {number.format(active.errors)} errors</> : <>Calls per day (UTC). The coral part of a bar is calls that returned an error.</>}
      </figcaption>
    </figure>
  )
}

export function Tiles({ items }: { items: Array<{ label: string; value: string; note?: string }> }) {
  return (
    <dl className="dev-tiles">
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
          {item.note && <p>{item.note}</p>}
        </div>
      ))}
    </dl>
  )
}

/** A ranked list with a thin proportional bar per row; the exact figure is always printed. */
export function Ranked({ title, rows, empty }: { title: string; rows: Array<Count & { label: ReactNode; key: string }>; empty: string }) {
  const max = Math.max(...rows.map((row) => row.calls), 1)
  return (
    <section className="dev-ranked">
      <h3>{title}</h3>
      {rows.length === 0 ? <p className="dev-empty">{empty}</p> : (
        <table>
          <thead><tr><th scope="col">{title}</th><th scope="col" className="num">Calls</th><th scope="col" className="num">Errors</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <th scope="row"><span>{row.label}</span><i style={{ width: `${(row.calls / max) * 100}%` }} /></th>
                <td className="num">{number.format(row.calls)}</td>
                <td className="num">{number.format(row.errors)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

export function RangePicker({ days, onChange }: { days: number; onChange: (days: number) => void }) {
  return (
    <div className="dev-range" role="group" aria-label="Period">
      {[7, 30, 90].map((option) => (
        <button key={option} type="button" className={days === option ? 'on' : ''} aria-pressed={days === option} onClick={() => onChange(option)}>{option} days</button>
      ))}
    </div>
  )
}

const ENDPOINT_LABEL: Record<string, string> = {
  'datasets.list': 'List datasets',
  'datasets.get': 'Describe a dataset',
  'datasets.rows': 'Read rows (JSON)',
  'datasets.rows_csv': 'Read rows (CSV)',
  index: 'API index',
  unmatched: 'Unknown address',
}

export function endpointLabel(id: string): string {
  return ENDPOINT_LABEL[id] ?? id
}

export function errorRate(count: Count): string {
  return count.calls ? `${((count.errors / count.calls) * 100).toFixed(count.errors / count.calls < 0.1 ? 1 : 0)}%` : '—'
}

/** The breakdowns for one organisation, given names for its keys and environments. */
export function UsageBreakdown({ usage, keyName, environmentName }: { usage: Usage; keyName: (id: string) => ReactNode; environmentName: (id: string) => string }) {
  return (
    <>
      <Tiles
        items={[
          { label: `Calls, last ${usage.range.days} days`, value: number.format(usage.total.calls) },
          { label: 'Errors', value: number.format(usage.total.errors), note: 'Calls answered with a 4xx or 5xx status, including 429 when over the limit.' },
          { label: 'Error rate', value: errorRate(usage.total) },
        ]}
      />
      <DailyChart days={usage.by_day} />
      <div className="dev-grid">
        <Ranked title="Key" empty="No calls in this period." rows={usage.by_key.map((row) => ({ ...row, key: row.key_id, label: keyName(row.key_id) }))} />
        <Ranked title="Environment" empty="No calls in this period." rows={usage.by_environment.map((row) => ({ ...row, key: row.environment_id, label: environmentName(row.environment_id) }))} />
        <Ranked title="Endpoint" empty="No calls in this period." rows={usage.by_endpoint.map((row) => ({ ...row, key: row.endpoint, label: endpointLabel(row.endpoint) }))} />
        <Ranked title="Dataset" empty="No dataset has been read in this period." rows={usage.by_dataset.map((row) => ({ ...row, key: row.dataset, label: <code>{row.dataset}</code> }))} />
      </div>
    </>
  )
}

/** This month's calls against the monthly quota: a meter with the figures always printed. */
export function QuotaMeter({ quota }: { quota: { month: string; limit: number; used: number } }) {
  const share = quota.limit ? Math.min(1, quota.used / quota.limit) : 1
  const state = share >= 1 ? 'bad' : share >= 0.8 ? 'warn' : 'good'
  const month = new Date(`${quota.month}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  return (
    <div className="dev-quota">
      <div className="dev-quota__head">
        <span><strong>{number.format(quota.used)}</strong> of {number.format(quota.limit)} calls in {month}</span>
        <span className={`dev-badge dev-badge--${state}`}>{share >= 1 ? 'Quota used up' : share >= 0.8 ? 'Over 80%' : `${Math.round(share * 100)}% used`}</span>
      </div>
      <div className="dev-quota__bar" role="meter" aria-valuemin={0} aria-valuemax={quota.limit} aria-valuenow={Math.min(quota.used, quota.limit)} aria-label="Monthly quota used"><i style={{ width: `${Math.max(share * 100, quota.used ? 0.5 : 0)}%` }} /></div>
      <p className="dev-hint">The quota resets on the first of each month (UTC). We email the organisation’s contact at 80% and 100%.</p>
    </div>
  )
}

export function UsagePanel({ me }: { me: Me }) {
  const [days, setDays] = useState(30)
  const [usage, setUsage] = useState<Usage | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let current = true
    setError(null)
    portal.usage(days).then((result) => current && setUsage(result), (caught: unknown) => current && setError(caught instanceof Error ? caught.message : 'Could not load usage.'))
    return () => {
      current = false
    }
  }, [days])

  const keys = new Map(me.keys.map((key) => [key.id, key]))
  const environments = new Map(me.environments.map((environment) => [environment.id, environment.name]))
  return (
    <div className="dev-usage">
      <div className="dev-usage__head">
        <p className="dev-sub">Calls made with your keys.</p>
        <RangePicker days={days} onChange={setDays} />
      </div>
      <QuotaMeter quota={me.quota} />
      {error && <p className="dev-error" role="alert">{error}</p>}
      {!usage && !error && <p className="dev-empty" aria-busy="true">Loading…</p>}
      {usage && (
        <UsageBreakdown
          usage={usage}
          keyName={(id) => <>{keys.get(id)?.name ?? 'Deleted key'} <code>{keys.get(id)?.client_id ?? id}</code></>}
          environmentName={(id) => environments.get(id) ?? id}
        />
      )}
      <p className="dev-hint">Counts update within a few seconds of each call. Days are in UTC.</p>
    </div>
  )
}
