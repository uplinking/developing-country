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
  api_base: string
  limits: {
    per_minute: Record<EnvironmentKind, number>
    environments: number
    keys_per_environment: number
    rotation_grace_hours: number
  }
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
  register: (name: string, website: string) => call<Bundle>('POST', '/organisation', { name, website }),
  updateOrganisation: (patch: { name?: string; website?: string }) => call<Bundle>('PATCH', '/organisation', patch),
  addEnvironment: (name: string, kind: EnvironmentKind) => call<Bundle>('POST', '/environments', { name, kind }),
  createKey: (environmentId: string, name: string, allowedOrigins: string[]) =>
    call<{ key: ApiKey; secret: string }>('POST', '/keys', { environment_id: environmentId, name, allowed_origins: allowedOrigins }),
  updateKey: (id: string, patch: { name?: string; allowed_origins?: string[] }) => call<{ key: ApiKey }>('PATCH', `/keys/${id}`, patch),
  rotateKey: (id: string) => call<{ key: ApiKey; secret: string; retiring: ApiKey }>('POST', `/keys/${id}/rotate`, {}),
  revokeKey: (id: string) => call<{ key: ApiKey }>('POST', `/keys/${id}/revoke`, {}),
  usage: (days: number) => call<Usage>('GET', `/usage?days=${days}`),
  owner: {
    overview: (days: number) => call<OwnerOverview>('GET', `/admin/organisations?days=${days}`),
    organisation: (id: string, days: number) => call<OwnerDetail>('GET', `/admin/organisations/${id}?days=${days}`),
    suspendOrganisation: (id: string, suspend: boolean) => call<Bundle>('POST', `/admin/organisations/${id}/${suspend ? 'suspend' : 'unsuspend'}`, {}),
    suspendKey: (id: string, suspend: boolean, reason?: string) =>
      call<{ key: ApiKey }>('POST', `/admin/keys/${id}/${suspend ? 'suspend' : 'unsuspend'}`, reason ? { reason } : {}),
  },
}
