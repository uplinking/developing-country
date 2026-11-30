// The owner view: every registered organisation, who to contact, what they
// call, and the switch to suspend a key or an organisation. The server returns
// 404 for anyone who is not a configured owner; this page only renders it.

import { useCallback, useEffect, useState } from 'react'
import { portal, type OwnerDetail, type OwnerOrganisation, type OwnerOverview } from './api'
import { StateBadge, day } from './Keys'
import { DailyChart, RangePicker, Ranked, Tiles, UsageBreakdown, endpointLabel, errorRate } from './Usage'

const number = new Intl.NumberFormat('en-GB')

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Something went wrong.'
}

function OrganisationDetail({ id, days, onChanged, onClose }: { id: string; days: number; onChanged: () => void; onClose: () => void }) {
  const [detail, setDetail] = useState<OwnerDetail | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    portal.owner.organisation(id, days).then(setDetail, (caught: unknown) => setError(messageOf(caught)))
  }, [id, days])
  useEffect(load, [load])

  const act = async (work: () => Promise<unknown>) => {
    setError(null)
    try {
      await work()
      load()
      onChanged()
    } catch (caught) {
      setError(messageOf(caught))
    }
  }

  if (error && !detail) return <p className="dev-error" role="alert">{error}</p>
  if (!detail) return <p className="dev-empty" aria-busy="true">Loading…</p>
  const org = detail.organisation
  const environments = new Map(detail.environments.map((environment) => [environment.id, environment.name]))
  const keys = new Map(detail.keys.map((key) => [key.id, key]))
  return (
    <section className="dev-detail">
      <header className="dev-env__head">
        <div>
          <button type="button" className="dev-disclose" onClick={onClose}>← All organisations</button>
          <h2>{org.name} {org.status === 'suspended' && <span className="dev-badge dev-badge--bad">Suspended</span>}</h2>
          <p className="dev-hint">
            <a href={org.website} target="_blank" rel="noreferrer noopener">{org.website}</a> · <a href={`mailto:${org.contact_email}`}>{org.contact_email}</a> · registered {day(org.created_at)}
          </p>
        </div>
        <button
          type="button"
          className={`dev-button ${org.status === 'active' ? 'dev-button--danger' : ''}`}
          onClick={() => {
            const suspend = org.status === 'active'
            if (suspend && !window.confirm(`Suspend ${org.name}? Every key it holds stops working within a minute.`)) return
            void act(() => portal.owner.suspendOrganisation(org.id, suspend))
          }}
        >
          {org.status === 'active' ? 'Suspend organisation' : 'Restore organisation'}
        </button>
      </header>
      {error && <p className="dev-error" role="alert">{error}</p>}

      <h3>Keys</h3>
      {detail.keys.length === 0 ? <p className="dev-empty">This organisation has not created a key.</p> : (
        <div className="dev-table-wrap">
          <table className="dev-table">
            <thead><tr><th scope="col">Key</th><th scope="col">Environment</th><th scope="col">State</th><th scope="col">Created</th><th scope="col">Websites</th><th scope="col"><span className="dev-sr">Action</span></th></tr></thead>
            <tbody>
              {detail.keys.map((key) => (
                <tr key={key.id}>
                  <th scope="row">{key.name}<br /><code>{key.client_id}</code></th>
                  <td>{environments.get(key.environment_id)} <span className="dev-hint">({key.kind})</span></td>
                  <td><StateBadge state={key.state} />{key.suspended_reason && <p className="dev-hint">{key.suspended_reason}</p>}</td>
                  <td>{day(key.created_at)}</td>
                  <td>{key.allowed_origins.length ? key.allowed_origins.join(', ') : <span className="dev-hint">Server-side</span>}</td>
                  <td>
                    {(key.state === 'active' || key.state === 'retiring') && (
                      <button
                        type="button"
                        className="dev-danger"
                        onClick={() => {
                          const reason = window.prompt(`Suspend “${key.name}”? Give a reason; the developer sees it.`, 'Suspended pending review')
                          if (reason) void act(() => portal.owner.suspendKey(key.id, true, reason))
                        }}
                      >
                        Suspend
                      </button>
                    )}
                    {key.state === 'suspended' && <button type="button" onClick={() => void act(() => portal.owner.suspendKey(key.id, false))}>Restore</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3>Usage</h3>
      <UsageBreakdown
        usage={detail.usage}
        keyName={(keyId) => <>{keys.get(keyId)?.name ?? 'Deleted key'} <code>{keys.get(keyId)?.client_id ?? keyId}</code></>}
        environmentName={(environmentId) => environments.get(environmentId) ?? environmentId}
      />
    </section>
  )
}

type SortKey = 'calls' | 'name' | 'created_at' | 'last_call_day'

export function OwnerView() {
  const [days, setDays] = useState(30)
  const [overview, setOverview] = useState<OwnerOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const [sort, setSort] = useState<SortKey>('calls')

  const load = useCallback(() => {
    portal.owner.overview(days).then(setOverview, (caught: unknown) => setError(messageOf(caught)))
  }, [days])
  useEffect(load, [load])

  if (error) return <p className="dev-error" role="alert">{error}</p>
  if (!overview) return <p className="dev-empty" aria-busy="true">Loading…</p>

  const sorted = [...overview.organisations].sort((a: OwnerOrganisation, b: OwnerOrganisation) => {
    if (sort === 'name') return a.name.localeCompare(b.name)
    if (sort === 'calls') return b.calls - a.calls
    return String(b[sort] ?? '').localeCompare(String(a[sort] ?? ''))
  })
  const calling = overview.organisations.filter((org) => org.calls > 0).length

  return (
    <div className="dev-owner">
      <header className="dev-title">
        <h1>Organisations</h1>
        <RangePicker days={days} onChange={setDays} />
      </header>

      {open ? <OrganisationDetail id={open} days={days} onChanged={load} onClose={() => setOpen(null)} /> : (
        <>
          <Tiles
            items={[
              { label: 'Organisations', value: number.format(overview.total.organisations), note: `${calling} made a call in the last ${days} days.` },
              { label: `Calls, last ${days} days`, value: number.format(overview.total.calls) },
              { label: 'Error rate', value: errorRate(overview.total) },
            ]}
          />
          <DailyChart days={overview.by_day} />
          <div className="dev-usage__head">
            <h2>Organisations</h2>
            <label className="dev-sort">Sort by{' '}
              <select value={sort} onChange={(event) => setSort(event.target.value as SortKey)}>
                <option value="calls">Most calls</option>
                <option value="last_call_day">Latest call</option>
                <option value="created_at">Newest</option>
                <option value="name">Name</option>
              </select>
            </label>
          </div>
          {sorted.length === 0 ? <p className="dev-empty">Nobody has registered yet.</p> : (
            <div className="dev-table-wrap">
              <table className="dev-table">
                <thead>
                  <tr><th scope="col">Organisation</th><th scope="col">Contact</th><th scope="col" className="num">Keys</th><th scope="col" className="num">Calls</th><th scope="col" className="num">Errors</th><th scope="col">Last call</th><th scope="col">Registered</th></tr>
                </thead>
                <tbody>
                  {sorted.map((org) => (
                    <tr key={org.id}>
                      <th scope="row">
                        <button type="button" className="dev-rowlink" onClick={() => setOpen(org.id)}>{org.name}</button>
                        {org.status === 'suspended' && <span className="dev-badge dev-badge--bad">Suspended</span>}
                        <br /><a href={org.website} target="_blank" rel="noreferrer noopener">{new URL(org.website).hostname}</a>
                      </th>
                      <td><a href={`mailto:${org.contact_email}`}>{org.contact_email}</a>{!org.owner_verified && <p className="dev-hint">Email not confirmed</p>}</td>
                      <td className="num">{org.keys_active}<span className="dev-hint"> of {org.keys_total}</span></td>
                      <td className="num">{number.format(org.calls)}</td>
                      <td className="num">{number.format(org.errors)}</td>
                      <td>{org.last_call_day ? day(org.last_call_day) : <span className="dev-hint">Never</span>}</td>
                      <td>{day(org.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="dev-grid">
            <Ranked title="Endpoint" empty="No calls in this period." rows={overview.by_endpoint.map((row) => ({ ...row, key: row.endpoint, label: endpointLabel(row.endpoint) }))} />
            <Ranked title="Dataset" empty="No dataset has been read in this period." rows={overview.by_dataset.map((row) => ({ ...row, key: row.dataset, label: <code>{row.dataset}</code> }))} />
          </div>
        </>
      )}
    </div>
  )
}
