// Team (who belongs to the organisation and what they may do) and Activity
// (the audit trail of changes to keys, members and settings).

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { portal, type Activity, type Me, type Member, type MemberRole } from './api'
import { day } from './Keys'

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Something went wrong. Please try again.'
}

const ROLE_NOTE: Record<MemberRole, string> = {
  owner: 'Everything, including the organisation’s details and handing over ownership.',
  admin: 'Create, rotate and revoke keys; add and remove members.',
  member: 'See keys, usage and logs. Cannot change anything.',
}

export function TeamPanel({ me }: { me: Me }) {
  const [members, setMembers] = useState<Member[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<MemberRole>('member')
  const canManage = me.role === 'owner' || me.role === 'admin'
  const mine = me.email.toLowerCase()

  const load = useCallback(() => {
    portal.members().then((result) => setMembers(result.members), (caught: unknown) => setError(messageOf(caught)))
  }, [])
  useEffect(load, [load])

  const act = async (work: () => Promise<unknown>, done?: string) => {
    setError(null)
    setNotice(null)
    try {
      await work()
      if (done) setNotice(done)
      load()
    } catch (caught) {
      setError(messageOf(caught))
    }
  }

  const invite = (event: FormEvent) => {
    event.preventDefault()
    void act(async () => {
      const result = await portal.invite(email, role)
      setEmail('')
      setNotice(result.emailed ? `We emailed ${result.email}. They can accept when they sign in with that address.` : `${result.email} is added. Ask them to sign in to the console with that address; we could not send the email.`)
    })
  }

  return (
    <div className="dev-stack">
      {error && <p className="dev-error" role="alert">{error}</p>}
      {notice && <p className="dev-note" role="status">{notice}</p>}
      <div className="dev-table-wrap">
        <table className="dev-table">
          <thead><tr><th scope="col">Person</th><th scope="col">Role</th><th scope="col">Added</th><th scope="col"><span className="dev-sr">Actions</span></th></tr></thead>
          <tbody>
            {(members ?? []).map((member) => (
              <tr key={member.email}>
                <th scope="row">{member.email}{member.email === mine && <span className="dev-hint"> (you)</span>}{member.status === 'invited' && <span className="dev-badge dev-badge--warn">Invited</span>}</th>
                <td>
                  {me.role === 'owner' && member.role !== 'owner' ? (
                    <select aria-label={`Role of ${member.email}`} value={member.role} onChange={(event) => void act(() => portal.setRole(member.email, event.target.value as MemberRole))}>
                      <option value="admin">Admin</option>
                      <option value="member">Member</option>
                    </select>
                  ) : <span className="dev-cap">{member.role}</span>}
                </td>
                <td>{day(member.created_at ?? null)}</td>
                <td className="dev-actions">
                  {me.role === 'owner' && member.role !== 'owner' && member.status === 'active' && (
                    <button type="button" onClick={() => { if (window.confirm(`Make ${member.email} the owner? You become an admin.`)) void act(() => portal.transferOwnership(member.email), `${member.email} is now the owner.`) }}>Make owner</button>
                  )}
                  {member.role !== 'owner' && (member.email === mine || (canManage && (member.role === 'member' || me.role === 'owner'))) && (
                    <button type="button" className="dev-danger" onClick={() => { if (window.confirm(member.email === mine ? 'Leave this organisation?' : `Remove ${member.email}?`)) void act(async () => { await portal.removeMember(member.email); if (member.email === mine) window.location.reload() }) }}>
                      {member.email === mine ? 'Leave' : 'Remove'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {canManage && (
        <form className="dev-form dev-inline dev-card" onSubmit={invite}>
          <label className="dev-field"><span className="dev-label">Add someone by email</span><input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="colleague@example.org" /></label>
          <label className="dev-field"><span className="dev-label">Role</span>
            <select value={role} onChange={(event) => setRole(event.target.value as MemberRole)}>
              <option value="member">Member</option>
              {me.role === 'owner' && <option value="admin">Admin</option>}
            </select>
          </label>
          <button type="submit" className="dev-button">Add</button>
        </form>
      )}

      <dl className="dev-roles">
        {(['owner', 'admin', 'member'] as const).map((name) => <div key={name}><dt className="dev-cap">{name}</dt><dd>{ROLE_NOTE[name]}</dd></div>)}
      </dl>
    </div>
  )
}

const ACTION_LABEL: Record<string, string> = {
  'organisation.registered': 'Registered the organisation',
  'organisation.updated': 'Changed the organisation’s details',
  'organisation.ownership_transferred': 'Handed ownership to',
  'terms.accepted': 'Accepted the API terms',
  'key.created': 'Created key',
  'key.updated': 'Changed key',
  'key.rotated': 'Rotated key',
  'key.revoked': 'Revoked key',
  'environment.created': 'Created environment',
  'member.invited': 'Added',
  'member.joined': 'Joined',
  'member.removed': 'Removed',
  'member.left': 'Left',
  'member.declined': 'Declined the invitation',
  'member.role_changed': 'Changed the role of',
  'dataset.withheld': 'Dataset withheld',
  'dataset.restored': 'Dataset restored',
  'quota.changed': 'Monthly quota changed',
}

export function ActivityList({ entries }: { entries: Activity[] }) {
  if (entries.length === 0) return <p className="dev-empty">Nothing yet.</p>
  return (
    <div className="dev-table-wrap">
      <table className="dev-table">
        <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">What</th></tr></thead>
        <tbody>
          {entries.map((entry, index) => (
            <tr key={`${entry.at}-${index}`}>
              <td className="dev-nowrap">{new Date(entry.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
              <td>{entry.actor}</td>
              <td>{ACTION_LABEL[entry.action] ?? entry.action} {entry.target && <strong>{entry.target}</strong>}{entry.detail && <span className="dev-hint"> · {entry.detail}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function ActivityPanel() {
  const [entries, setEntries] = useState<Activity[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    portal.activity().then((result) => setEntries(result.activity), (caught: unknown) => setError(messageOf(caught)))
  }, [])
  if (error) return <p className="dev-error" role="alert">{error}</p>
  if (!entries) return <p className="dev-empty" aria-busy="true">Loading…</p>
  return (
    <div className="dev-stack">
      <p className="dev-sub">Changes to keys, people and settings, newest first.</p>
      <ActivityList entries={entries} />
    </div>
  )
}
