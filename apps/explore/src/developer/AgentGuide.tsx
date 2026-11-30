// "Copy for your AI agent": the whole API as one Markdown page (/v1/llms.txt),
// ready to paste into Claude, ChatGPT, Cursor or any coding agent.

import { useState } from 'react'
import { withBase } from '../base'

type State = 'idle' | 'working' | 'copied' | 'failed'

export function AgentGuide({ apiBase }: { apiBase?: string }) {
  const [state, setState] = useState<State>('idle')
  // The public address to hand to an agent; the copy itself is fetched from this origin.
  const publicUrl = `${apiBase ?? 'https://api.developing-country.org/v1'}/llms.txt`

  const copy = async () => {
    setState('working')
    try {
      const response = await fetch(withBase('/v1/llms.txt'))
      if (!response.ok) throw new Error(String(response.status))
      await navigator.clipboard.writeText(await response.text())
      setState('copied')
    } catch {
      setState('failed')
    }
  }

  return (
    <aside className="dev-agent" aria-label="For AI coding agents">
      <div>
        <strong>Building with an AI agent?</strong>
        <p className="dev-hint">
          Copy the whole API as one Markdown page and paste it into Claude, ChatGPT or Cursor, or point the agent at <code>{publicUrl}</code>. It has every endpoint, the response shapes, the error codes and the list of datasets.
        </p>
        {state === 'failed' && <p className="dev-hint" role="alert">Could not copy. Open the Markdown page and copy it from there.</p>}
      </div>
      <div className="dev-row">
        <button type="button" className="dev-button" onClick={() => void copy()} disabled={state === 'working'}>
          {state === 'copied' ? 'Copied' : state === 'working' ? 'Copying…' : 'Copy for your AI agent'}
        </button>
        <a className="dev-button dev-button--quiet" href={withBase('/v1/llms.txt')} target="_blank" rel="noreferrer">Open as Markdown</a>
      </div>
    </aside>
  )
}
