// The owner view: every registered organisation, who to contact, what they
// call, and the switch to suspend a key or an organisation. The server returns
// 404 for anyone who is not a configured owner; this page only renders it.

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { portal, type DatasetRule, type OwnerDetail, type OwnerOrganisation, type OwnerOverview } from './api'
import { ActivityList } from './Team'
import { StateBadge, day } from './Keys'
import { DailyChart, RangePicker, Ranked, Tiles, UsageBreakdown, endpointLabel, errorRate } from './Usage'

const number = new Intl.NumberFormat('en-GB')

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Something went wrong.'
}

/** Withhold a dataset from one organisation (orgId) or from everyone (orgId ''), and list what is withheld. */
function WithheldDatasets({ orgId, rules, onChanged }: { orgId: string; rules: DatasetRule[]; onChanged: () => void }) {
  const [datasetId, setDatasetId] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const run = async (work: () => Promise<unknown>) => {
    setError(null)
    try {
      await work()
      onChanged()
    } catch (caught) {
      setError(messageOf(caught))
    }
  }
  return (
    <div className="dev-stack">
      {rules.length === 0 ? <p className="dev-empty">Nothing is withheld.</p> : (
        <div className="dev-table-wrap">
          <table className="dev-table">
            <thead><tr><th scope="col">Dataset</th><th scope="col">From</th><th scope="col">Reason shown to the caller</th><th scope="col"><span className="dev-sr">Action</span></th></tr></thead>
            <tbody>
              {rules.map((rule) => (
                <tr key={`${rule.dataset_id}:${rule.org_id}`}>
                  <th scope="row"><code>{rule.dataset_id}</code></th>
                  <td>{rule.org_id ? 'This organisation' : 'Everyone'}</td>
                  <td>{rule.reason}</td>
                  <td className="dev-actions">{rule.org_id === orgId && <button type="button" onClick={() => void run(() => portal.owner.restore(rule.dataset_id, rule.org_id))}>Restore</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <form className="dev-form dev-inline dev-card" onSubmit={(event: FormEvent) => { event.preventDefault(); void run(async () => { await portal.owner.withhold(datasetId.trim(), orgId, reason); setDatasetId(''); setReason('') }) }}>
        <label className="dev-field"><span className="dev-label">Dataset id</span><input type="text" required value={datasetId} onChange={(event) => setDatasetId(event.target.value)} placeholder="ccpi-monthly" /></label>
        <label className="dev-field"><span className="dev-label">Reason (the caller sees this)</span><input type="text" required minLength={3} maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Withdrawn at the publisher’s request" /></label>
        <button type="submit" className="dev-button">{orgId ? 'Withhold from this organisation' : 'Withhold from everyone'}</button>
      </form>
      {error && <p className="dev-error" role="alert">{error}</p>}
    </div>
  )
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

      <h3>Monthly quota</h3>
      <p>
        {number.format(org.monthly_quota)} calls a month.{' '}
        <button
          type="button"
          className="dev-disclose"
          onClick={() => {
            const answer = window.prompt('Calls a month for this organisation. Leave empty for the default.', String(org.monthly_quota))
            if (answer === null) return
            const quota = answer.trim() === '' ? null : Number(answer.replace(/[,\s]/g, ''))
            if (quota !== null && !Number.isInteger(quota)) return setError('Enter a whole number.')
            void act(() => portal.owner.setQuota(org.id, quota))
          }}
        >
          Change
        </button>
      </p>

      <h3>People</h3>
      <div className="dev-table-wrap">
        <table className="dev-table">
          <thead><tr><th scope="col">Person</th><th scope="col">Role</th><th scope="col">Status</th></tr></thead>
          <tbody>{detail.members.map((member) => <tr key={member.email}><th scope="row"><a href={`mailto:${member.email}`}>{member.email}</a></th><td className="dev-cap">{member.role}</td><td className="dev-cap">{member.status}</td></tr>)}</tbody>
        </table>
      </div>

      <h3>Datasets withheld</h3>
      <WithheldDatasets orgId={org.id} rules={detail.withheld} onChanged={load} />

      <h3>Usage</h3>
      <UsageBreakdown
        usage={detail.usage}
        keyName={(keyId) => <>{keys.get(keyId)?.name ?? 'Deleted key'} <code>{keys.get(keyId)?.client_id ?? keyId}</code></>}
        environmentName={(environmentId) => environments.get(environmentId) ?? environmentId}
      />

      <h3>Activity</h3>
      <ActivityList entries={detail.activity} />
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
  const [rules, setRules] = useState<DatasetRule[]>([])
  const loadRules = useCallback(() => {
    portal.owner.rules().then((result) => setRules(result.rules.filter((rule) => rule.org_id === '')), () => setRules([]))
  }, [])
  useEffect(loadRules, [loadRules])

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
          <div className="dev-usage__head"><h2>Datasets withheld from everyone</h2></div>
          <WithheldDatasets orgId="" rules={rules} onChanged={loadRules} />
          <div className="dev-usage__head"><h2>What is being called</h2></div>
          <div className="dev-grid">
            <Ranked title="Endpoint" empty="No calls in this period." rows={overview.by_endpoint.map((row) => ({ ...row, key: row.endpoint, label: endpointLabel(row.endpoint) }))} />
            <Ranked title="Dataset" empty="No dataset has been read in this period." rows={overview.by_dataset.map((row) => ({ ...row, key: row.dataset, label: <code>{row.dataset}</code> }))} />
          </div>
        </>
      )}
    </div>
  )
}
