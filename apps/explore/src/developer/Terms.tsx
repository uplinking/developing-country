// The API terms, and the record of who accepted them for the organisation.

import { useState } from 'react'
import { API_TERMS } from '../shared/apiTerms'
import { portal, type Me } from './api'
import { day } from './Keys'

export function TermsPanel({ me, refresh }: { me: Me; refresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const canAccept = me.role === 'owner' || me.role === 'admin'
  const accept = async () => {
    setBusy(true)
    setError(null)
    try {
      await portal.acceptTerms()
      await refresh()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not record that. Please try again.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="dev-prose">
      {me.terms.accepted ? (
        <p className="dev-note" role="status">Accepted for {me.organisation?.name} by {me.terms.accepted_by} on {day(me.terms.accepted_at)}. Version {me.terms.version}.</p>
      ) : (
        <div className="dev-banner">
          <div><strong>These terms need accepting before keys can be created.</strong> {canAccept ? `Accepting applies to everyone in ${me.organisation?.name}.` : 'Ask an admin or the owner of your organisation to accept them.'}</div>
          {canAccept && <button type="button" className="dev-button" disabled={busy} onClick={() => void accept()}>{busy ? 'Recording…' : 'Accept the terms'}</button>}
        </div>
      )}
      {error && <p className="dev-error" role="alert">{error}</p>}
      {API_TERMS.map((section, index) => (
        <section key={section.title}>
          <h2>{index + 1}. {section.title}</h2>
          {section.paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
        </section>
      ))}
      <p className="dev-hint">Version {me.terms.version}.</p>
    </div>
  )
}
