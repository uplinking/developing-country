// The API reference, rendered from the OpenAPI document the Worker generates
// from its own route table (/v1/openapi.json). Nothing here is hand-kept: a
// new route or parameter shows up on this page by itself.

import { Fragment, useEffect, useState, type ReactNode } from 'react'
import { withBase } from '../base'
import { AgentGuide } from './AgentGuide'
import { TryIt } from './TryIt'

interface Schema {
  $ref?: string
  type?: string | string[]
  enum?: string[]
  description?: string
  properties?: Record<string, Schema>
  required?: string[]
  items?: Schema
  allOf?: Schema[]
  anyOf?: Schema[]
  default?: string | number
  minimum?: number
  maximum?: number
}

interface Parameter {
  name: string
  in: string
  required: boolean
  description: string
  schema: Schema
  example?: string | number
}

interface Operation {
  operationId: string
  summary: string
  description: string
  security?: unknown[]
  parameters: Parameter[]
  responses: Record<string, { description: string; content?: Record<string, { schema: Schema }> }>
}

interface OpenApi {
  info: { title: string; version: string; description: string }
  servers: Array<{ url: string }>
  paths: Record<string, { get: Operation }>
  components: { schemas: Record<string, Schema> }
}

/** Minimal inline formatting for the document's own prose: `code` and **bold**. */
function inline(text: string): ReactNode {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, index) => {
    if (part.startsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>
    if (part.startsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>
    return <Fragment key={index}>{part}</Fragment>
  })
}

const refName = (schema: Schema): string | null => schema.$ref?.split('/').at(-1) ?? null

function typeLabel(schema: Schema): ReactNode {
  const name = refName(schema)
  if (name) return <a href={`#schema-${name}`}>{name}</a>
  if (schema.anyOf) return schema.anyOf.map((part, index) => <Fragment key={index}>{index > 0 && ' or '}{typeLabel(part)}</Fragment>)
  if (schema.allOf) return schema.allOf.map((part, index) => <Fragment key={index}>{index > 0 && ' + '}{typeLabel(part)}</Fragment>)
  if (schema.type === 'array' && schema.items) return <>list of {typeLabel(schema.items)}</>
  if (schema.enum) return schema.enum.map((value) => `"${value}"`).join(' | ')
  return Array.isArray(schema.type) ? schema.type.join(' | ') : schema.type ?? 'object'
}

/** Properties of an object schema, following allOf one level down. */
function propertiesOf(schema: Schema, all: Record<string, Schema>): Array<[string, Schema, boolean]> {
  const resolved = refName(schema) ? all[refName(schema)!]! : schema
  const own = Object.entries(resolved.properties ?? {}).map(([name, sub]): [string, Schema, boolean] => [name, sub, resolved.required?.includes(name) ?? false])
  return [...(resolved.allOf ?? []).flatMap((part) => propertiesOf(part, all)), ...own]
}

function Properties({ schema, all }: { schema: Schema; all: Record<string, Schema> }) {
  const rows = propertiesOf(schema, all)
  if (rows.length === 0) return null
  return (
    <div className="dev-table-wrap">
      <table className="dev-table">
        <thead><tr><th scope="col">Member</th><th scope="col">Type</th><th scope="col">Notes</th></tr></thead>
        <tbody>
          {rows.map(([name, sub, required]) => (
            <tr key={name}>
              <th scope="row"><code>{name}</code></th>
              <td>{typeLabel(sub)}</td>
              <td>{required ? '' : 'Optional. '}{sub.description ? inline(sub.description) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function example(base: string, path: string, operation: Operation): string {
  const concrete = path.replace('{id}', 'ccpi-monthly')
  const query = operation.parameters.filter((parameter) => parameter.in === 'query' && parameter.example !== undefined).slice(0, 2)
    .map((parameter) => (parameter.name === '{field}' ? String(parameter.example) : `${parameter.name}=${parameter.example}`)).join('&')
  const key = operation.security?.length === 0 ? '' : ' -H "Authorization: Bearer $DC_API_KEY"'
  return `curl${key} "${base}${concrete}${query ? `?${query}` : ''}"`
}

export function Reference() {
  const [document_, setDocument] = useState<OpenApi | null>(null)
  const [error, setError] = useState(false)
  const [changelog, setChangelog] = useState<Array<{ date: string; kind: string; summary: string }>>([])

  useEffect(() => {
    fetch(withBase('/v1/changelog')).then((response) => response.json()).then((json: { data: typeof changelog }) => setChangelog(json.data), () => setChangelog([]))
  }, [])

  useEffect(() => {
    fetch(withBase('/v1/openapi.json')).then((response) => response.json()).then((json: OpenApi) => setDocument(json), () => setError(true))
  }, [])

  // The page is rendered after load, so honour #anchors (problem links land here) once it exists.
  useEffect(() => {
    if (!document_ || !window.location.hash) return
    document.getElementById(window.location.hash.slice(1))?.scrollIntoView()
  }, [document_])

  if (error) return <p className="dev-error" role="alert">The reference could not be loaded. The OpenAPI document is at /v1/openapi.json.</p>
  if (!document_) return <p className="dev-empty" aria-busy="true">Loading…</p>

  const schemas = document_.components.schemas
  const base = document_.servers[0]!.url
  const problemCodes = schemas.Problem?.properties?.code?.enum ?? []
  return (
    <div className="dev-reference">
      <nav className="dev-toc" aria-label="On this page">
        <p className="dev-kicker">On this page</p>
        <a href="#overview">Overview</a>
        {Object.entries(document_.paths).map(([path, item]) => <a key={path} href={`#${item.get.operationId}`}>{item.get.summary}</a>)}
        <a href="#try">Try a call</a>
        <a href="#errors">Errors</a>
        <a href="#changelog">Changelog</a>
        <a href="#schemas">Response shapes</a>
        <a href={withBase('/v1/openapi.json')}>OpenAPI 3.1 document</a>
        <a href={withBase('/v1/llms.txt')}>Markdown for AI agents</a>
      </nav>
      <div className="dev-prose">
        <section id="overview">
          <h1>{document_.info.title}</h1>
          <p>Base address: <code>{base}</code></p>
          <AgentGuide apiBase={`${base}/v1`} />
          {document_.info.description.split('\n\n').map((paragraph, index) => <p key={index}>{inline(paragraph)}</p>)}
          <p>Lists come back as <code>{'{ data, meta, links }'}</code>: <code>data</code> is the page of results, <code>meta</code> counts them (<code>total</code>, <code>returned</code>, <code>limit</code>, <code>offset</code>) and <code>links.next</code> is the address of the next page, or <code>null</code> on the last one.</p>
        </section>

        {Object.entries(document_.paths).map(([path, item]) => {
          const operation = item.get
          const ok = operation.responses['200']?.content ?? {}
          return (
            <section key={path} id={operation.operationId} className="dev-operation">
              <h2>{operation.summary}</h2>
              <p className="dev-route"><span>GET</span> <code>{path}</code>{operation.security?.length === 0 && <span className="dev-badge">No key needed</span>}</p>
              <p>{inline(operation.description)}</p>
              <pre><code>{example(base, path, operation)}</code></pre>
              {operation.parameters.length > 0 && (
                <div className="dev-table-wrap">
                  <table className="dev-table">
                    <thead><tr><th scope="col">Parameter</th><th scope="col">In</th><th scope="col">Meaning</th></tr></thead>
                    <tbody>
                      {operation.parameters.map((parameter) => (
                        <tr key={parameter.name}>
                          <th scope="row"><code>{parameter.name}</code>{parameter.required && <span className="dev-hint"> required</span>}</th>
                          <td>{parameter.in}</td>
                          <td>{inline(parameter.description)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <p className="dev-hint">
                Returns {Object.entries(ok).map(([media, content], index) => (
                  <Fragment key={media}>{index > 0 && ', or '}<code>{media}</code>{refName(content.schema) && <> (<a href={`#schema-${refName(content.schema)}`}>{refName(content.schema)}</a>)</>}</Fragment>
                ))}. Other statuses: {Object.keys(operation.responses).filter((status) => status !== '200').join(', ')}.
              </p>
            </section>
          )
        })}

        <TryIt
          examples={[
            { label: 'List datasets', path: '/v1/datasets?limit=3' },
            { label: 'Describe one', path: '/v1/datasets/ccpi-monthly' },
            { label: 'Rows', path: '/v1/datasets/ccpi-monthly/rows?limit=3&sort=-period' },
            { label: 'Totals', path: '/v1/datasets/ccpi-monthly/aggregate?count=true&mean=headline_index' },
            { label: 'Map features', path: '/v1/datasets/metro/features?near=79.85,6.93&limit=3&geometry=false' },
            { label: 'What changed', path: '/v1/changes?limit=3' },
          ]}
        />

        <section id="errors">
          <h2>Errors</h2>
          <p>Every error is an <a href="https://www.rfc-editor.org/rfc/rfc9457.html" rel="noreferrer noopener">RFC 9457</a> problem document (<code>application/problem+json</code>). Decide what to do from <code>code</code>, which never changes; <code>detail</code> is written for a person. Quote <code>request_id</code> if you write to us.</p>
          <pre><code>{`{
  "type": "…/developers/reference#problem-rate_limited",
  "title": "Too many requests",
  "status": 429,
  "detail": "This key is limited to 120 calls every 60 seconds. Wait and retry.",
  "instance": "/v1/datasets",
  "code": "rate_limited",
  "request_id": "8f2c…"
}`}</code></pre>
          <ul className="dev-codes">
            {problemCodes.map((code) => <li key={code} id={`problem-${code}`}><code>{code}</code></li>)}
          </ul>
        </section>

        <section id="changelog">
          <h2>Changelog</h2>
          <p>Every change a client could notice. A breaking change gets a new version path; a route is marked deprecated, with <code>Deprecation</code> and <code>Sunset</code> headers, at least six months before it is removed. To follow refreshed data rather than API changes, use <code>/v1/changes</code> or the feed at <a href={withBase('/v1/changes.atom')}><code>/v1/changes.atom</code></a>.</p>
          <ul className="dev-changelog">
            {changelog.map((entry) => <li key={entry.date + entry.summary}><time>{entry.date}</time> <span className="dev-badge">{entry.kind}</span> {inline(entry.summary)}</li>)}
          </ul>
        </section>

        <section id="schemas">
          <h2>Response shapes</h2>
          {Object.entries(schemas).map(([name, schema]) => (
            <div key={name} id={`schema-${name}`} className="dev-schema">
              <h3>{name}</h3>
              {schema.description && <p>{inline(schema.description)}</p>}
              <Properties schema={schema} all={schemas} />
            </div>
          ))}
        </section>
      </div>
    </div>
  )
}
