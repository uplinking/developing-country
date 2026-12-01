// Client for the developer portal's own endpoints (/api/developer/*). Same
// origin; the Better Auth session cookie rides along.

import { withBase } from '../base'

export type EnvironmentKind = 'development' | 'production'
export type KeyState = 'active' | 'retiring' | 'expired' | 'revoked' | 'suspended'

export interface Organisation {
  id: string
  name: string
  website: string
  contact_email: string
  status: 'active' | 'suspended'
  created_at: string
  monthly_quota: number
}

export interface Environment {
  id: string
  name: string
  kind: EnvironmentKind
  created_at: string
}

export interface ApiKey {
  id: string
  client_id: string
  environment_id: string
  kind: EnvironmentKind
  name: string
  display: string
  state: KeyState
  created_at: string
  expires_at: string | null
  revoked_at: string | null
  replaced_by: string | null
  suspended_reason: string | null
  allowed_origins: string[]
  allowed_datasets: string[]
}

export interface Bundle {
  organisation: Organisation | null
  environments: Environment[]
  keys: ApiKey[]
}

export interface Me extends Bundle {
  email: string
  email_verified: boolean
  mail_configured: boolean
  is_owner: boolean
  role: MemberRole | null
  invitation: { organisation: string; role: MemberRole } | null
  invited_unconfirmed: boolean
  bot_site_key: string | null
  terms: { version: string; accepted: boolean; accepted_at: string | null; accepted_by: string | null }
  quota: { month: string; limit: number; used: number }
  api_base: string
  limits: {
    per_minute: Record<EnvironmentKind, number>
    environments: number
    keys_per_environment: number
    rotation_grace_hours: number
    members: number
    request_log_days: number
  }
}

export type MemberRole = 'owner' | 'admin' | 'member'

export interface Member {
  email: string
  role: MemberRole
  status: 'invited' | 'active'
  invited_by?: string
  created_at?: string
}

export interface Activity {
  at: string
  actor: string
  action: string
  target: string
  detail: string
}

export interface LoggedRequest {
  id: string
  key_id: string
  at: string
  path: string
  status: number
  code: string
  ms: number
}

export interface DatasetRule {
  dataset_id: string
  org_id: string
  reason: string
  created_by?: string
  created_at?: string
}

export interface Count {
  calls: number
  errors: number
}

export interface Usage {
  range: { from: string; to: string; days: number }
  total: Count
  by_day: Array<Count & { day: string }>
  by_key: Array<Count & { key_id: string }>
  by_environment: Array<Count & { environment_id: string }>
  by_endpoint: Array<Count & { endpoint: string }>
  by_dataset: Array<Count & { dataset: string }>
  by_status: Array<Count & { status: string }>
}

export interface OwnerOrganisation extends Organisation, Count {
  owner_email: string
  owner_verified: boolean
  keys_active: number
  keys_total: number
  last_call_day: string | null
}

export interface OwnerOverview {
  range: { from: string; to: string; days: number }
  total: Count & { organisations: number }
  by_day: Array<Count & { day: string }>
  by_endpoint: Array<Count & { endpoint: string }>
  by_dataset: Array<Count & { dataset: string }>
  organisations: OwnerOrganisation[]
}

export interface OwnerDetail extends Bundle {
  organisation: Organisation
  owner_email: string
  usage: Usage
  members: Member[]
  activity: Activity[]
  withheld: DatasetRule[]
}

export class PortalError extends Error {
  readonly status: number
  readonly code: string
  readonly field: string | null
  constructor(status: number, code: string, message: string, field: string | null) {
    super(message)
    this.status = status
    this.code = code
    this.field = field
  }
}

async function call<T>(method: string, path: string, body?: object): Promise<T> {
  const response = await fetch(withBase(`/api/developer${path}`), {
    method,
    credentials: 'include',
    headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const payload = (await response.json().catch(() => ({}))) as { code?: string; detail?: string; field?: string }
  if (!response.ok) {
    throw new PortalError(response.status, payload.code ?? 'error', payload.detail ?? 'Something went wrong. Please try again.', payload.field ?? null)
  }
  return payload as T
}

export const portal = {
  me: () => call<Me>('GET', '/me'),
  register: (name: string, website: string, botToken?: string) => call<Bundle>('POST', '/organisation', { name, website, ...(botToken ? { bot_token: botToken } : {}) }),
  updateOrganisation: (patch: { name?: string; website?: string }) => call<Bundle>('PATCH', '/organisation', patch),
  addEnvironment: (name: string, kind: EnvironmentKind) => call<Bundle>('POST', '/environments', { name, kind }),
  createKey: (environmentId: string, name: string, allowedOrigins: string[]) =>
    call<{ key: ApiKey; secret: string }>('POST', '/keys', { environment_id: environmentId, name, allowed_origins: allowedOrigins }),
  updateKey: (id: string, patch: { name?: string; allowed_origins?: string[]; allowed_datasets?: string[] }) => call<{ key: ApiKey }>('PATCH', `/keys/${id}`, patch),
  rotateKey: (id: string) => call<{ key: ApiKey; secret: string; retiring: ApiKey }>('POST', `/keys/${id}/rotate`, {}),
  revokeKey: (id: string) => call<{ key: ApiKey }>('POST', `/keys/${id}/revoke`, {}),
  usage: (days: number) => call<Usage>('GET', `/usage?days=${days}`),
  acceptInvitation: () => call<object>('POST', '/invitation/accept', {}),
  declineInvitation: () => call<object>('POST', '/invitation/decline', {}),
  acceptTerms: () => call<{ terms: Me['terms'] }>('POST', '/terms/accept', {}),
  members: () => call<{ members: Member[] }>('GET', '/members'),
  invite: (email: string, role: MemberRole) => call<{ email: string; emailed: boolean }>('POST', '/members', { email, role }),
  setRole: (email: string, role: MemberRole) => call<object>('PATCH', `/members/${encodeURIComponent(email)}`, { role }),
  removeMember: (email: string) => call<object>('DELETE', `/members/${encodeURIComponent(email)}`),
  transferOwnership: (email: string) => call<object>('POST', '/members/transfer', { email }),
  activity: () => call<{ activity: Activity[] }>('GET', '/activity'),
  logs: (filter: { failed?: boolean; key?: string; requestId?: string }) => {
    const query = new URLSearchParams()
    if (filter.failed) query.set('failed', '1')
    if (filter.key) query.set('key', filter.key)
    if (filter.requestId) query.set('request_id', filter.requestId)
    return call<{ requests: LoggedRequest[]; retention_days: number }>('GET', `/logs?${query}`)
  },
  owner: {
    overview: (days: number) => call<OwnerOverview>('GET', `/admin/organisations?days=${days}`),
    organisation: (id: string, days: number) => call<OwnerDetail>('GET', `/admin/organisations/${id}?days=${days}`),
    setQuota: (id: string, quota: number | null) => call<Bundle>('PATCH', `/admin/organisations/${id}`, { monthly_quota: quota }),
    rules: () => call<{ rules: DatasetRule[] }>('GET', '/admin/rules'),
    withhold: (datasetId: string, orgId: string, reason: string) => call<object>('PUT', '/admin/rules', { dataset_id: datasetId, org_id: orgId, reason }),
    restore: (datasetId: string, orgId: string) => call<object>('DELETE', '/admin/rules', { dataset_id: datasetId, org_id: orgId }),
    suspendOrganisation: (id: string, suspend: boolean) => call<Bundle>('POST', `/admin/organisations/${id}/${suspend ? 'suspend' : 'unsuspend'}`, {}),
    suspendKey: (id: string, suspend: boolean, reason?: string) =>
      call<{ key: ApiKey }>('POST', `/admin/keys/${id}/${suspend ? 'suspend' : 'unsuspend'}`, reason ? { reason } : {}),
  },
}
