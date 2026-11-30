// Verification email for the developer portal. Better Auth mints the link and
// calls this through its `emailVerification.sendVerificationEmail` hook.

import type { Env } from '../types'
import { makeMailer } from './adapters'
import type { Mail, Mailer } from './ports'

/** The mailer for this deployment. With DEV_AUTH=1 (local only) mail is logged to the terminal. */
export function portalMailer(env: Env): Mailer {
  return makeMailer(env.EMAIL, env.PORTAL_EMAIL_FROM, { logToConsole: env.DEV_AUTH?.trim() === '1' })
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

export function verificationMail(to: string, url: string): Mail {
  const text = [
    'Confirm your email address for developing-country.org.',
    '',
    'Open this link to finish setting up your developer account:',
    url,
    '',
    'The link works for one hour. If you did not ask for this, ignore this email; nothing will happen.',
    '',
    'Developing Country',
    'https://developing-country.org',
  ].join('\n')
  const href = escapeHtml(url)
  const html = `<!doctype html><html><body style="margin:0;background:#f7f6f4;color:#050505;font-family:Overpass,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5">
<div style="max-width:520px;margin:0 auto;padding:40px 24px">
<p style="margin:0 0 24px;font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:#6f6d68">developing-country.org · developers</p>
<h1 style="margin:0 0 16px;font-size:26px;line-height:1.15;font-weight:600">Confirm your email address</h1>
<p style="margin:0 0 24px">Open the link below to finish setting up your developer account. After that you can create API keys.</p>
<p style="margin:0 0 24px"><a href="${href}" style="display:inline-block;padding:14px 22px;background:#050505;color:#ffffff;text-decoration:none;font-weight:600">Confirm email address</a></p>
<p style="margin:0 0 8px;font-size:13px;color:#6f6d68">Or paste this address into your browser:</p>
<p style="margin:0 0 24px;font-size:13px;word-break:break-all"><a href="${href}" style="color:#050505">${href}</a></p>
<p style="margin:0;font-size:13px;color:#6f6d68">The link works for one hour. If you did not ask for this, ignore this email; nothing will happen.</p>
</div></body></html>`
  return { to, subject: 'Confirm your email for developing-country.org', text, html }
}
