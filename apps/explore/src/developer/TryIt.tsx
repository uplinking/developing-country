// Try a call from the reference page. The key stays in this page's memory: it
// is sent only to the API, never stored, and gone on reload.

import { useState, type FormEvent } from 'react'
import { withBase } from '../base'

interface Result {
  status: number
  ms: number
  requestId: string | null
  body: string
}

export function TryIt({ examples }: { examples: Array<{ label: string; path: string }> }) {
  const [key, setKey] = useState('')
  const [path, setPath] = useState(examples[0]?.path ?? '/v1/datasets?limit=3')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Result | null>(null)

  const run = async (event: FormEvent) => {
    event.preventDefault()
    if (!path.startsWith('/v1')) return setResult({ status: 0, ms: 0, requestId: null, body: 'The address must start with /v1.' })
    setBusy(true)
    const started = performance.now()
    try {
      const response = await fetch(withBase(path), { headers: key.trim() ? { Authorization: `Bearer ${key.trim()}` } : {} })
      const text = await response.text()
      let body = text
      try {
        body = JSON.stringify(JSON.parse(text), null, 2)
      } catch {
        /* not JSON: show as received */
      }
      setResult({ status: response.status, ms: Math.round(performance.now() - started), requestId: response.headers.get('X-Request-Id'), body: body.length > 6000 ? `${body.slice(0, 6000)}\n… (cut here; ${body.length.toLocaleString('en-GB')} characters in all)` : body })
    } catch {
      setResult({ status: 0, ms: 0, requestId: null, body: 'The request could not be sent.' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section id="try" className="dev-try">
      <h2>Try a call</h2>
      <form className="dev-form" onSubmit={run}>
        <label className="dev-field"><span className="dev-label">Your API key</span><input type="password" value={key} onChange={(event) => setKey(event.target.value)} placeholder="dc_dev_…" autoComplete="off" spellCheck={false} /><span className="dev-hint">Sent only with this call. It is not saved, and is gone when you leave the page.</span></label>
        <label className="dev-field"><span className="dev-label">Request</span>
          <span className="dev-request"><span>GET</span><input type="text" value={path} onChange={(event) => setPath(event.target.value)} spellCheck={false} aria-label="Request path" /></span>
        </label>
        <div className="dev-row">
          {examples.map((example) => <button key={example.path} type="button" className="dev-chip" onClick={() => setPath(example.path)}>{example.label}</button>)}
        </div>
        <div><button type="submit" className="dev-button" disabled={busy}>{busy ? 'Sending…' : 'Send'}</button></div>
      </form>
      {result && (
        <div className="dev-try__result" aria-live="polite">
          {result.status > 0 && <p><span className={`dev-badge dev-badge--${result.status >= 400 ? 'bad' : 'good'}`}>{result.status}</span> <span className="dev-hint">{result.ms} ms{result.requestId && <> · request id <code>{result.requestId}</code></>}</span></p>}
          <pre><code>{result.body}</code></pre>
        </div>
      )}
    </section>
  )
}
