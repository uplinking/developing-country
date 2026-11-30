// Environments and their API keys: create, reveal once, rename, restrict to
// websites, rotate, revoke.

import { useState, type FormEvent } from 'react'
import { portal, type ApiKey, type Environment, type EnvironmentKind, type Me } from './api'

const STATE_LABEL: Record<ApiKey['state'], string> = {
  active: 'Active',
  retiring: 'Retiring',
  expired: 'Expired',
  revoked: 'Revoked',
  suspended: 'Suspended',
}

export function day(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

function dayTime(iso: string): string {
  return new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Something went wrong. Please try again.'
}

function parseOrigins(text: string): string[] {
  return text.split(/[\s,]+/).map((part) => part.trim()).filter(Boolean)
}

export function StateBadge({ state }: { state: ApiKey['state'] }) {
  const tone = state === 'active' ? 'good' : state === 'retiring' ? 'warn' : 'bad'
  return <span className={`dev-badge dev-badge--${tone}`}>{STATE_LABEL[state]}</span>
}

/** Shown once, straight after a key is created or rotated. */
function Reveal({ secret, apiBase, note, onClose }: { secret: string; apiBase: string; note?: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  return (
    <div className="dev-reveal" role="alert">
      <p><strong>Copy your key now.</strong> It is shown only this once.</p>
      <div className="dev-secret">
        <code>{secret}</code>
        <button type="button" className="dev-button dev-button--quiet" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</button>
      </div>
      {note && <p className="dev-hint">{note}</p>}
      <pre><code>{`curl -H "Authorization: Bearer ${secret}" "${apiBase}/datasets?limit=3"`}</code></pre>
      <button type="button" className="dev-button" onClick={onClose}>Done</button>
    </div>
  )
}

function KeyRow({ apiKey, canAct, act, onRotate, onRevoke }: { apiKey: ApiKey; canAct: boolean; act: (work: () => Promise<void>) => Promise<void>; onRotate?: () => void; onRevoke?: () => void }) {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(apiKey.name)
  const [origins, setOrigins] = useState(apiKey.allowed_origins.join('\n'))
  const [datasets, setDatasets] = useState(apiKey.allowed_datasets.join('\n'))
  const live = apiKey.state === 'active' || apiKey.state === 'retiring'

  return (
    <li className={`dev-key${live ? '' : ' dev-key--off'}`}>
      <div className="dev-key__main">
        <div className="dev-key__name">
          <strong>{apiKey.name}</strong>
          <StateBadge state={apiKey.state} />
          {apiKey.allowed_origins.length > 0 && <span className="dev-badge">Browser key</span>}
          {apiKey.allowed_datasets.length > 0 && <span className="dev-badge">{apiKey.allowed_datasets.length} {apiKey.allowed_datasets.length === 1 ? 'dataset' : 'datasets'} only</span>}
        </div>
        <code className="dev-key__id">{apiKey.display}</code>
        <p className="dev-hint">
          Created {day(apiKey.created_at)}
          {apiKey.state === 'retiring' && apiKey.expires_at && <> · works until {dayTime(apiKey.expires_at)}</>}
          {apiKey.state === 'revoked' && <> · revoked {day(apiKey.revoked_at)}</>}
          {apiKey.state === 'suspended' && apiKey.suspended_reason && <> · {apiKey.suspended_reason}</>}
          {apiKey.allowed_origins.length > 0 && <> · allowed from {apiKey.allowed_origins.map((origin) => new URL(origin).host).join(', ')}</>}
        </p>
      </div>
      {live && canAct && !editing && (
        <div className="dev-key__actions">
          <button type="button" onClick={() => setEditing(true)}>Edit</button>
          {apiKey.state === 'active' && <button type="button" onClick={onRotate}>Rotate</button>}
          <button type="button" className="dev-danger" onClick={onRevoke}>Revoke</button>
        </div>
      )}
      {editing && (
        <form
          className="dev-form dev-key__edit"
          onSubmit={(event: FormEvent) => {
            event.preventDefault()
            void act(async () => {
              await portal.updateKey(apiKey.id, { name, allowed_origins: parseOrigins(origins), allowed_datasets: parseOrigins(datasets) })
              setEditing(false)
            })
          }}
        >
          <label className="dev-field"><span className="dev-label">Name</span><input type="text" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="dev-field">
            <span className="dev-label">Allowed websites</span>
            <textarea rows={2} value={origins} onChange={(e) => setOrigins(e.target.value)} placeholder="https://example.org" />
            <span className="dev-hint">Leave empty for a server-side key. List a website only if its pages call the API directly.</span>
          </label>
          <label className="dev-field">
            <span className="dev-label">Datasets this key may read</span>
            <textarea rows={2} value={datasets} onChange={(e) => setDatasets(e.target.value)} placeholder="ccpi-monthly" />
            <span className="dev-hint">Leave empty for every dataset. List dataset ids to limit what a leaked key could read.</span>
          </label>
          <div className="dev-row">
            <button type="submit" className="dev-button">Save</button>
            <button type="button" className="dev-button dev-button--quiet" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </form>
      )}
    </li>
  )
}

function EnvironmentSection(props: { me: Me; environment: Environment; keys: ApiKey[]; act: (work: () => Promise<void>) => Promise<void>; reveal: (secret: string, note?: string) => void }) {
  const { me, environment, keys, act, reveal } = props
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const canCreate = me.email_verified && me.terms.accepted && me.organisation?.status === 'active' && (me.role === 'owner' || me.role === 'admin')
  const prefix = environment.kind === 'production' ? 'dc_live_' : 'dc_dev_'
  const [showOld, setShowOld] = useState(false)
  const working = keys.filter((key) => key.state === 'active' || key.state === 'retiring' || key.state === 'suspended')
  const old = keys.filter((key) => !working.includes(key))

  const revoke = (key: ApiKey) => {
    if (!window.confirm(`Revoke “${key.name}”? Anything using it stops working within a minute. This cannot be undone.`)) return
    void act(async () => void (await portal.revokeKey(key.id)))
  }
  const rotate = (key: ApiKey) => {
    if (!window.confirm(`Rotate “${key.name}”? You get a new key now, and the current one keeps working for ${me.limits.rotation_grace_hours} hours so you can switch over.`)) return
    void act(async () => {
      const rotated = await portal.rotateKey(key.id)
      reveal(rotated.secret, `The previous key works until ${dayTime(rotated.retiring.expires_at!)}.`)
    })
  }

  return (
    <section className="dev-env">
      <header className="dev-env__head">
        <div>
          <h2>{environment.name}</h2>
          <p className="dev-hint">
            <code>{prefix}…</code> keys, {me.limits.per_minute[environment.kind]} calls a minute each
          </p>
        </div>
        {canCreate && !adding && <button type="button" className="dev-button" onClick={() => setAdding(true)}>New key</button>}
      </header>

      {adding && (
        <form
          className="dev-form dev-inline"
          onSubmit={(event: FormEvent) => {
            event.preventDefault()
            void act(async () => {
              const created = await portal.createKey(environment.id, name, [])
              setAdding(false)
              setName('')
              reveal(created.secret)
            })
          }}
        >
          <label className="dev-field"><span className="dev-label">Key name</span><input type="text" required maxLength={60} autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Web server" /></label>
          <button type="submit" className="dev-button">Create key</button>
          <button type="button" className="dev-button dev-button--quiet" onClick={() => setAdding(false)}>Cancel</button>
        </form>
      )}

      {working.length === 0 && !adding && <p className="dev-empty">{canCreate ? 'No keys yet. Create one to start calling the API.' : 'No keys yet.'}</p>}
      <ul className="dev-keys">
        {working.map((key) => <KeyRow key={key.id} apiKey={key} canAct={Boolean(canCreate)} act={act} onRotate={() => rotate(key)} onRevoke={() => revoke(key)} />)}
      </ul>
      {old.length > 0 && (
        <>
          <button type="button" className="dev-disclose" aria-expanded={showOld} onClick={() => setShowOld((value) => !value)}>
            {showOld ? 'Hide' : 'Show'} {old.length} revoked or expired
          </button>
          {showOld && <ul className="dev-keys">{old.map((key) => <KeyRow key={key.id} apiKey={key} canAct={false} act={act} />)}</ul>}
        </>
      )}
    </section>
  )
}

export function KeysPanel({ me, refresh }: { me: Me; refresh: () => Promise<void> }) {
  const [error, setError] = useState<string | null>(null)
  const [revealed, setRevealed] = useState<{ secret: string; note?: string } | null>(null)
  const [addingEnvironment, setAddingEnvironment] = useState(false)
  const [environmentName, setEnvironmentName] = useState('')
  const [environmentKind, setEnvironmentKind] = useState<EnvironmentKind>('development')

  const act = async (work: () => Promise<void>) => {
    setError(null)
    try {
      await work()
      await refresh()
    } catch (caught) {
      setError(messageOf(caught))
    }
  }

  return (
    <div className="dev-keys-panel">
      {revealed && <Reveal secret={revealed.secret} note={revealed.note} apiBase={me.api_base} onClose={() => setRevealed(null)} />}
      {error && <p className="dev-error" role="alert">{error}</p>}
      {me.environments.map((environment) => (
        <EnvironmentSection
          key={environment.id}
          me={me}
          environment={environment}
          keys={me.keys.filter((key) => key.environment_id === environment.id)}
          act={act}
          reveal={(secret, note) => setRevealed({ secret, note })}
        />
      ))}
      {me.environments.length < me.limits.environments && (me.role === 'owner' || me.role === 'admin') && (
        addingEnvironment ? (
          <form
            className="dev-form dev-inline"
            onSubmit={(event: FormEvent) => {
              event.preventDefault()
              void act(async () => {
                await portal.addEnvironment(environmentName, environmentKind)
                setAddingEnvironment(false)
                setEnvironmentName('')
              })
            }}
          >
            <label className="dev-field"><span className="dev-label">Environment name</span><input type="text" required maxLength={40} autoFocus value={environmentName} onChange={(e) => setEnvironmentName(e.target.value)} placeholder="e.g. Staging" /></label>
            <label className="dev-field">
              <span className="dev-label">Kind</span>
              <select value={environmentKind} onChange={(e) => setEnvironmentKind(e.target.value as EnvironmentKind)}>
                <option value="development">Development (dc_dev_ keys)</option>
                <option value="production">Production (dc_live_ keys)</option>
              </select>
            </label>
            <button type="submit" className="dev-button">Add environment</button>
            <button type="button" className="dev-button dev-button--quiet" onClick={() => setAddingEnvironment(false)}>Cancel</button>
          </form>
        ) : (
          <button type="button" className="dev-disclose" onClick={() => setAddingEnvironment(true)}>Add an environment</button>
        )
      )}
    </div>
  )
}
