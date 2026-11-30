// The developer portal: /developers (account, keys, usage), /developers/reference
// (the API reference, rendered from /v1/openapi.json) and /developers/owner
// (every organisation; owners only).
//
// It signs in with the same account as the explorer and the MCP server, so the
// forms here post to the same Better Auth routes as src/auth/AuthPanel.tsx.

import { Wordmark } from '@developing-country/ui/Wordmark'
import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from 'react'
import { authClient, fetchConfiguredProviders, signIn, signOut, signUp } from '../auth/client'
import { appUrl, withBase } from '../base'
import { AgentGuide } from './AgentGuide'
import { PortalError, portal, type Me } from './api'
import { KeysPanel } from './Keys'
import { LogsPanel } from './Logs'
import { OwnerView } from './Owner'
import { Reference } from './Reference'
import { ActivityPanel, TeamPanel } from './Team'
import { TermsPanel } from './Terms'
import { UsagePanel } from './Usage'
import './developer.css'

export type Page = 'keys' | 'usage' | 'logs' | 'team' | 'activity' | 'terms' | 'quickstart' | 'reference' | 'owner' | 'reset'

const PAGES = ['usage', 'logs', 'team', 'activity', 'terms', 'quickstart', 'reference', 'owner', 'reset'] as const

const PENDING_KEY = 'dc-developer-pending-organisation'

function siteUrl(): string {
  return window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost' ? 'http://127.0.0.1:4321' : 'https://developing-country.org'
}

export function portalPath(page: Page): string {
  return withBase(page === 'keys' ? '/developers' : `/developers/${page}`)
}

/** The page a /developers address names; unknown ones fall back to Keys. */
export function pageOf(pathname: string): Page {
  const tail = /\/developers(?:\/([a-z]+))?\/?$/.exec(pathname)?.[1]
  return (PAGES as readonly string[]).includes(tail ?? '') ? (tail as Page) : 'keys'
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Something went wrong. Please try again.'
}

/** A looks-like-a-URL check for instant feedback; the server makes the real decision. */
function websiteProblem(value: string): string | null {
  const trimmed = value.trim()
  if (!trimmed) return 'Enter your website.'
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
    if (!/^https?:$/.test(url.protocol) || !url.hostname.includes('.')) return 'Use a public website address, such as https://example.org.'
    return null
  } catch {
    return 'That is not a web address. Try something like https://example.org.'
  }
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="dev-field">
      <span className="dev-label">{label}</span>
      {children}
      {hint && <span className="dev-hint">{hint}</span>}
    </label>
  )
}

/** Signed out: one quiet card. Register (with the organisation) or sign in. */
function Entry({ onDone, go }: { onDone: () => void; go: (page: Page) => (event: MouseEvent) => void }) {
  const [mode, setMode] = useState<'signup' | 'signin'>('signup')
  const [name, setName] = useState('')
  const [website, setWebsite] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [providers, setProviders] = useState<string[]>([])

  useEffect(() => {
    void fetchConfiguredProviders().then(setProviders)
  }, [])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    if (mode === 'signup') {
      const problem = websiteProblem(website)
      if (problem) return setError(problem)
    }
    setBusy(true)
    try {
      if (mode === 'signup') {
        // Held until the account exists; Onboarding sends it and clears it.
        localStorage.setItem(PENDING_KEY, JSON.stringify({ name: name.trim(), website: website.trim() }))
        const res = await signUp.email({ email, password, name: name.trim() || email.split('@')[0]! })
        if (res.error) throw new Error(res.error.message || 'Could not create the account.')
      } else {
        const res = await signIn.email({ email, password })
        if (res.error) throw new Error(res.error.message || 'Email or password did not match.')
      }
      onDone()
    } catch (caught) {
      setError(messageOf(caught))
    } finally {
      setBusy(false)
    }
  }

  const social = async (provider: string) => {
    setError(null)
    if (mode === 'signup') {
      // The organisation comes first on this form, so it is required for a
      // provider sign-up too, and kept for when the provider sends them back.
      if (name.trim().length < 2) return setError('Enter your company or organisation.')
      const problem = websiteProblem(website)
      if (problem) return setError(problem)
      localStorage.setItem(PENDING_KEY, JSON.stringify({ name: name.trim(), website: website.trim() }))
    }
    setBusy(true)
    try {
      const next = appUrl('/developers')
      const res = await signIn.social({ provider, callbackURL: next, errorCallbackURL: next, disableRedirect: true })
      if (res.error || !res.data?.url) throw new Error(res.error?.message || 'That sign-in is not available right now.')
      window.location.assign(res.data.url)
    } catch (caught) {
      setError(messageOf(caught))
      setBusy(false)
    }
  }

  const forgot = async () => {
    setError(null)
    if (!email) return setError('Enter your email address first, then choose “Forgot password?”.')
    setBusy(true)
    try {
      await authClient.requestPasswordReset({ email, redirectTo: appUrl('/developers/reset') })
      // The same message whether or not the address has an account.
      setNotice(`If ${email} has an account, we have sent it a link to choose a new password.`)
    } catch {
      setError('We could not send the email just now. Try again in a few minutes.')
    } finally {
      setBusy(false)
    }
  }

  const signup = mode === 'signup'
  return (
    <div className="dev-auth">
      <header className="dev-auth__top">
        <a href={siteUrl()} className="dev-brand" aria-label="Developing Country home"><Wordmark /><span>Developers</span></a>
        <a href={portalPath('reference')} onClick={go('reference')}>API reference</a>
      </header>
      <main className="dev-auth__card">
        <h1>{signup ? 'Create your developer account' : 'Sign in'}</h1>
        <p className="dev-sub">{signup ? 'Free API access to public data.' : 'Welcome back.'}</p>
        <form className="dev-form" onSubmit={submit}>
          {signup && (
            <>
              <Field label="Company/Organisation"><input type="text" required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} autoComplete="organization" /></Field>
              <Field label="Website"><input type="text" required inputMode="url" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://example.org" autoComplete="url" /></Field>
            </>
          )}
          {providers.length > 0 && (
            <>
              {providers.map((provider) => (
                <button key={provider} type="button" className="dev-button dev-button--quiet dev-button--wide" disabled={busy} onClick={() => void social(provider)}>
                  Continue with {provider === 'github' ? 'GitHub' : provider.charAt(0).toUpperCase() + provider.slice(1)}
                </button>
              ))}
              <p className="dev-or"><span>or use email</span></p>
            </>
          )}
          <Field label="Email"><input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" inputMode="email" /></Field>
          <Field label="Password"><input type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={signup ? 'new-password' : 'current-password'} /></Field>
          {error && <p className="dev-error" role="alert">{error}</p>}
          {notice && <p className="dev-note" role="status">{notice}</p>}
          <button type="submit" className="dev-button dev-button--wide" disabled={busy}>{busy ? 'One moment…' : signup ? 'Create account' : 'Sign in'}</button>
          {!signup && <button type="button" className="dev-textlink" onClick={() => void forgot()}>Forgot password?</button>}
        </form>
        <p className="dev-auth__switch">
          {signup ? 'Already registered?' : 'New here?'}{' '}
          <button type="button" onClick={() => { setMode(signup ? 'signin' : 'signup'); setError(null); setNotice(null) }}>{signup ? 'Sign in' : 'Create an account'}</button>
        </p>
      </main>
    </div>
  )
}

/** Signed in, no organisation yet. Sends what the sign-up form collected, or asks. */
function Onboarding({ me, onDone }: { me: Me; onDone: () => void }) {
  const pending = (() => {
    try {
      return JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null') as { name: string; website: string } | null
    } catch {
      return null
    }
  })()
  const [name, setName] = useState(pending?.name ?? '')
  const [website, setWebsite] = useState(pending?.website ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [ownInstead, setOwnInstead] = useState(false)
  const botRef = useRef<HTMLDivElement>(null)
  const [botToken, setBotToken] = useState<string | undefined>(undefined)

  // The "I am human" check, only when the server has a Turnstile widget configured.
  useEffect(() => {
    if (!me.bot_site_key || !botRef.current) return
    const mount = botRef.current
    const render = () => (window as unknown as { turnstile?: { render: (el: HTMLElement, options: object) => void } }).turnstile?.render(mount, { sitekey: me.bot_site_key, callback: (token: string) => setBotToken(token) })
    if ((window as unknown as { turnstile?: object }).turnstile) return void render()
    const script = document.createElement('script')
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.async = true
    script.onload = render
    document.head.append(script)
  }, [me.bot_site_key])

  const register = useCallback(async (orgName: string, orgWebsite: string, token?: string) => {
    setBusy(true)
    setError(null)
    try {
      await portal.register(orgName, orgWebsite, token)
      localStorage.removeItem(PENDING_KEY)
      onDone()
    } catch (caught) {
      if (caught instanceof PortalError && caught.code === 'already_registered') return onDone()
      setError(messageOf(caught))
      setBusy(false)
    }
  }, [onDone])

  // Straight from the sign-up form: register without asking twice.
  useEffect(() => {
    if (pending?.name && pending.website && me.email_verified && !me.bot_site_key && !me.invitation) void register(pending.name, pending.website)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Nothing is created for an address until it is confirmed.
  if (!me.email_verified) {
    return (
      <div className="dev-auth">
        <main className="dev-auth__card">
          <h1>Confirm your email</h1>
          <p className="dev-sub">One step before your organisation is set up.</p>
          <VerifyBanner me={me} />
        </main>
      </div>
    )
  }

  if (me.invitation && !ownInstead) {
    const answer = async (accept: boolean) => {
      setBusy(true)
      setError(null)
      try {
        if (accept) {
          await portal.acceptInvitation()
          onDone()
        } else {
          await portal.declineInvitation()
          setOwnInstead(true)
          setBusy(false)
        }
      } catch (caught) {
        setError(messageOf(caught))
        setBusy(false)
      }
    }
    return (
      <div className="dev-auth">
        <main className="dev-auth__card">
          <h1>Join {me.invitation.organisation}?</h1>
          <p className="dev-sub">You have been added to {me.invitation.organisation} as {me.invitation.role === 'admin' ? 'an admin' : 'a member'}.</p>
          {error && <p className="dev-error" role="alert">{error}</p>}
          <button type="button" className="dev-button dev-button--wide" disabled={busy} onClick={() => void answer(true)}>Join {me.invitation.organisation}</button>
          <button type="button" className="dev-button dev-button--quiet dev-button--wide" disabled={busy} onClick={() => void answer(false)}>No, set up my own organisation</button>
        </main>
      </div>
    )
  }

  return (
    <div className="dev-auth">
      <main className="dev-auth__card">
        <h1>Who is building?</h1>
        <p className="dev-sub">Signed in as {me.email}. Tell us the organisation the keys are for.</p>
        <form className="dev-form" onSubmit={(event) => { event.preventDefault(); const problem = websiteProblem(website); if (problem) setError(problem); else void register(name, website, botToken) }}>
          <Field label="Company/Organisation"><input type="text" required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} autoComplete="organization" /></Field>
          <Field label="Website"><input type="text" required inputMode="url" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://example.org" autoComplete="url" /></Field>
          {me.bot_site_key && <div ref={botRef} />}
          {error && <p className="dev-error" role="alert">{error}</p>}
          <button type="submit" className="dev-button dev-button--wide" disabled={busy || Boolean(me.bot_site_key && !botToken)}>{busy ? 'One moment…' : 'Continue'}</button>
        </form>
      </main>
    </div>
  )
}

function VerifyBanner({ me }: { me: Me }) {
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle')
  const send = useCallback(async () => {
    setState('sending')
    try {
      const res = await authClient.sendVerificationEmail({ email: me.email, callbackURL: appUrl('/developers') })
      setState(res.error ? 'failed' : 'sent')
    } catch {
      setState('failed')
    }
  }, [me.email])

  // Send the first link without being asked, once per browser session.
  useEffect(() => {
    const marker = `dc-developer-verify-sent:${me.email}`
    if (!me.mail_configured || sessionStorage.getItem(marker)) return
    sessionStorage.setItem(marker, '1')
    void send()
  }, [me.email, me.mail_configured, send])

  if (!me.mail_configured) {
    return (
      <div className="dev-banner" role="status">
        <strong>Your email is not confirmed yet.</strong> We cannot send confirmation email at the moment, so accounts cannot be set up yet. Write to <a href="mailto:team@developing-country.org">team@developing-country.org</a> and we will confirm you by hand.
      </div>
    )
  }
  return (
    <div className="dev-banner" role="status">
      <div>
        <strong>Confirm your email to continue.</strong>{' '}
        {state === 'failed' ? 'We could not send the email. Try again in a few minutes.' : <>We sent a link to {me.email}. Open it, then come back to this page.</>}
      </div>
      <button type="button" className="dev-button dev-button--quiet" disabled={state === 'sending'} onClick={() => void send()}>
        {state === 'sending' ? 'Sending…' : state === 'sent' ? 'Send again' : 'Send the link'}
      </button>
    </div>
  )
}

function QuickStart({ me }: { me: Me }) {
  const base = me.api_base
  return (
    <div className="dev-prose">
      <AgentGuide apiBase={base} />
      <h2>Three calls</h2>
      <p>Every request is a <code>GET</code> on <code>{base}</code> with your key in the <code>Authorization</code> header.</p>
      <pre><code>{`# 1. List the datasets
curl -H "Authorization: Bearer $DC_API_KEY" "${base}/datasets?limit=5"

# 2. Describe one: fields, sources, licence, citation
curl -H "Authorization: Bearer $DC_API_KEY" "${base}/datasets/ccpi-monthly"

# 3. Read rows, filtered and sorted
curl -H "Authorization: Bearer $DC_API_KEY" \\
  "${base}/datasets/ccpi-monthly/rows?period.gte=2026-01&sort=-period&fields=period,headline_index"`}</code></pre>
      <h2>In JavaScript</h2>
      <pre><code>{`const res = await fetch("${base}/datasets/population-estimates-district/rows?year=2024", {
  headers: { Authorization: \`Bearer \${process.env.DC_API_KEY}\` },
})
const { data, meta, links } = await res.json()
// data: the rows · meta: total, fields, licence, version · links.next: the next page`}</code></pre>
      <h2>Good to know</h2>
      <ul>
        <li><strong>Limits.</strong> {me.limits.per_minute.production} calls a minute for a production key, {me.limits.per_minute.development} for a development key. Over that you get <code>429</code> with a <code>Retry-After</code> header.</li>
        <li><strong>Keep keys on your server.</strong> A key works from server code only, unless you list the websites that may use it from a browser (under the key’s <em>Allowed websites</em>).</li>
        <li><strong>CSV.</strong> Add <code>.csv</code> to a rows address, or send <code>Accept: text/csv</code>.</li>
        <li><strong>Licences.</strong> Each dataset states what its publisher allows. Reading a table does not by itself give permission to republish it.</li>
        <li><strong>Client id and token.</strong> A key is both in one string: everything before the last underscore is the client id, the rest is the token. <code>curl -u CLIENT_ID:TOKEN</code> works too.</li>
      </ul>
    </div>
  )
}

/** Reached from the link in a password-reset email (?token=…). */
function ResetPassword() {
  const token = new URLSearchParams(window.location.search).get('token')
  const [password, setPassword] = useState('')
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle')
  const [error, setError] = useState<string | null>(token ? null : 'This link is not valid or has expired. Ask for a new one from the sign-in page.')
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!token) return
    setState('busy')
    setError(null)
    const res = await authClient.resetPassword({ newPassword: password, token }).catch(() => ({ error: { message: '' } }))
    if (res.error) {
      setError(res.error.message || 'This link is not valid or has expired. Ask for a new one from the sign-in page.')
      setState('idle')
    } else setState('done')
  }
  return (
    <div className="dev-auth">
      <main className="dev-auth__card">
        <h1>Choose a new password</h1>
        {state === 'done' ? (
          <>
            <p className="dev-sub">Your password is changed. You have been signed out everywhere else.</p>
            <a className="dev-button dev-button--wide" href={portalPath('keys')}>Sign in</a>
          </>
        ) : (
          <form className="dev-form" onSubmit={submit}>
            <Field label="New password"><input type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" disabled={!token} /></Field>
            {error && <p className="dev-error" role="alert">{error}</p>}
            <button type="submit" className="dev-button dev-button--wide" disabled={state === 'busy' || !token}>{state === 'busy' ? 'Saving…' : 'Save password'}</button>
          </form>
        )}
      </main>
    </div>
  )
}

const NAV: Array<{ page: Page; label: string; title: string; group?: string }> = [
  { page: 'keys', label: 'API keys', title: 'API keys' },
  { page: 'usage', label: 'Usage', title: 'Usage' },
  { page: 'logs', label: 'Errors', title: 'Failed calls' },
  { page: 'team', label: 'Team', title: 'Team', group: 'Organisation' },
  { page: 'activity', label: 'Activity', title: 'Activity' },
  { page: 'terms', label: 'Terms', title: 'API terms' },
  { page: 'quickstart', label: 'Quick start', title: 'Quick start', group: 'Build' },
  { page: 'reference', label: 'API reference', title: 'API reference' },
]

export default function DeveloperPortal({ initialPage }: { initialPage: Page }) {
  const [page, setPage] = useState<Page>(initialPage)
  const [me, setMe] = useState<Me | null>(null)
  const [signedOut, setSignedOut] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setMe(await portal.me())
      setSignedOut(false)
      setFailed(null)
    } catch (caught) {
      if (caught instanceof PortalError && caught.status === 401) {
        setMe(null)
        setSignedOut(true)
      } else setFailed(messageOf(caught))
    }
  }, [])

  useEffect(() => void load(), [load])
  useEffect(() => {
    const onPop = () => setPage(pageOf(window.location.pathname))
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  useEffect(() => {
    document.title = `${page === 'owner' ? 'Organisations' : NAV.find((item) => item.page === page)?.title ?? 'Developers'} — Developing Country`
  }, [page])

  // In-page navigation: the links are real addresses, but a plain click swaps the view without a reload.
  const go = (next: Page) => (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return
    event.preventDefault()
    window.history.pushState(null, '', portalPath(next))
    setPage(next)
    window.scrollTo(0, 0)
  }

  if (page === 'reset') return <div className="dev-page"><ResetPassword /></div>
  if (failed) return <div className="dev-page dev-auth"><p className="dev-error" role="alert">{failed}</p></div>
  if (!signedOut && !me) return <div className="dev-page" aria-busy="true" />
  // Signed out, the reference is still public; everything else is the sign-up card.
  if (signedOut && page !== 'reference') return <div className="dev-page"><Entry onDone={() => void load()} go={go} /></div>
  if (me && !me.organisation && page !== 'reference') return <div className="dev-page"><Onboarding me={me} onDone={() => void load()} /></div>

  const items = [...NAV.filter((item) => me?.organisation || item.page === 'reference'), ...(me?.is_owner ? [{ page: 'owner' as Page, label: 'Organisations', title: 'Organisations', group: 'Owner' }] : [])]
  let body: ReactNode
  if (page === 'reference') body = <Reference />
  else if (page === 'owner') body = me?.is_owner ? <OwnerView /> : <p className="dev-empty">Not found.</p>
  else if (page === 'usage') body = <UsagePanel me={me!} />
  else if (page === 'logs') body = <LogsPanel me={me!} />
  else if (page === 'team') body = <TeamPanel me={me!} />
  else if (page === 'activity') body = <ActivityPanel />
  else if (page === 'terms') body = <TermsPanel me={me!} refresh={load} />
  else if (page === 'quickstart') body = <QuickStart me={me!} />
  else body = <KeysPanel me={me!} refresh={load} />

  return (
    <div className="dev-page dev-console">
      <aside className="dev-side">
        <a href={siteUrl()} className="dev-brand" aria-label="Developing Country home"><Wordmark /><span>Developers</span></a>
        <nav aria-label="Developer console">
          {items.map((item) => (
            <Fragment key={item.page}>
              {item.group && me?.organisation && <span className="dev-side__group">{item.group}</span>}
              <a href={portalPath(item.page)} onClick={go(item.page)} className={page === item.page ? 'on' : ''} aria-current={page === item.page ? 'page' : undefined}>{item.label}</a>
            </Fragment>
          ))}
        </nav>
        <div className="dev-side__foot">
          {me?.organisation ? (
            <>
              <strong>{me.organisation.name}</strong>
              <span>{me.email}</span>
              <button type="button" onClick={() => void signOut().then(() => window.location.assign(portalPath('keys')))}>Sign out</button>
            </>
          ) : (
            <a href={portalPath('keys')} onClick={go('keys')} className="dev-button dev-button--wide">Get an API key</a>
          )}
        </div>
      </aside>
      <main className="dev-main">
        {page !== 'reference' && page !== 'owner' && (
          <header className="dev-title">
            <h1>{NAV.find((item) => item.page === page)?.title}</h1>
            {me?.organisation?.status === 'suspended' && <span className="dev-badge dev-badge--bad">Suspended</span>}
          </header>
        )}
        {me && me.organisation && !me.email_verified && page === 'keys' && <VerifyBanner me={me} />}
        {me && me.organisation && me.email_verified && !me.terms.accepted && page === 'keys' && (
          <div className="dev-banner" role="status">
            <div><strong>Accept the API terms to create keys.</strong> They are short: what you may do with the data, and what we record.</div>
            <a className="dev-button" href={portalPath('terms')} onClick={go('terms')}>Read the terms</a>
          </div>
        )}
        {body}
      </main>
    </div>
  )
}
