// Recent API calls for this organisation: what was called, what came back, and
// the request id to quote when something looks wrong.

import { useEffect, useState, type FormEvent } from 'react'
import { portal, type LoggedRequest, type Me } from './api'

export function LogsPanel({ me }: { me: Me }) {
  const [failed, setFailed] = useState(false)
  const [key, setKey] = useState('')
  const [lookup, setLookup] = useState('')
  const [requestId, setRequestId] = useState('')
  const [requests, setRequests] = useState<LoggedRequest[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const names = new Map(me.keys.map((item) => [item.id, item.name]))

  useEffect(() => {
    let current = true
    setError(null)
    portal.logs({ failed, key: key || undefined, requestId: requestId || undefined }).then(
      (result) => current && setRequests(result.requests),
      (caught: unknown) => current && setError(caught instanceof Error ? caught.message : 'Could not load the log.'),
    )
    return () => {
      current = false
    }
  }, [failed, key, requestId])

  return (
    <div className="dev-stack">
      <div className="dev-filters">
        <label className="dev-check"><input type="checkbox" checked={failed} onChange={(event) => setFailed(event.target.checked)} /> Errors only</label>
        <label className="dev-sort">Key{' '}
          <select value={key} onChange={(event) => setKey(event.target.value)}>
            <option value="">All keys</option>
            {me.keys.map((item) => <option key={item.id} value={item.id}>{item.name} ({item.client_id})</option>)}
          </select>
        </label>
        <form className="dev-lookup" onSubmit={(event: FormEvent) => { event.preventDefault(); setRequestId(lookup.trim()) }}>
          <input type="search" value={lookup} onChange={(event) => { setLookup(event.target.value); if (!event.target.value) setRequestId('') }} placeholder="Find a request id" aria-label="Request id" />
          <button type="submit" className="dev-button dev-button--quiet">Find</button>
        </form>
      </div>
      {error && <p className="dev-error" role="alert">{error}</p>}
      {!requests && !error && <p className="dev-empty" aria-busy="true">Loading…</p>}
      {requests && requests.length === 0 && <p className="dev-empty">{requestId ? 'No call with that request id in the last ' + me.limits.request_log_days + ' days.' : 'No calls yet.'}</p>}
      {requests && requests.length > 0 && (
        <div className="dev-table-wrap">
          <table className="dev-table">
            <thead><tr><th scope="col">Time</th><th scope="col">Result</th><th scope="col">Request</th><th scope="col">Key</th><th scope="col" className="num">Took</th></tr></thead>
            <tbody>
              {requests.map((request) => (
                <tr key={request.id}>
                  <td className="dev-nowrap">{new Date(request.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</td>
                  <td><span className={`dev-badge dev-badge--${request.status >= 400 ? 'bad' : 'good'}`}>{request.status}</span>{request.code && <code className="dev-code"> {request.code}</code>}</td>
                  <td><code className="dev-path">GET {request.path}</code><br /><span className="dev-hint">Request id <code>{request.id}</code></span></td>
                  <td>{names.get(request.key_id) ?? request.key_id}</td>
                  <td className="num">{request.ms} ms</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="dev-hint">Calls are kept for {me.limits.request_log_days} days. Every response carries its id in the <code>X-Request-Id</code> header. Keys are never recorded here.</p>
    </div>
  )
}
