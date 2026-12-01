import { CANONICAL_EXPLORER_ORIGIN } from './explorer'

/** Which assistant's mark a button carries. */
export type AssistantLogoName = 'claude' | 'openai'

/** The connector's MCP server, the address every assistant connects to. */
export const MCP_SERVER_URL = `${CANONICAL_EXPLORER_ORIGIN}/mcp`
/** The name the connector goes by inside each assistant. */
const CONNECTOR_NAME = 'developing-country.org'

/**
 * Buttons that open the connector straight in each assistant, plus one for any other MCP client.
 *
 * How we show them, following each maker's guidance:
 * - Wording: "Connect to Claude" is the button wording Anthropic's connector docs use for a link
 *   from your own site (claude.com/docs/connectors/building/directory-vs-custom). For ChatGPT we
 *   say "Use in ChatGPT": OpenAI asks that a plugin never imply it is made or endorsed by OpenAI
 *   (developers.openai.com/apps-sdk/app-submission-guidelines), so no "official" or "partner".
 * - Names as plain text, spelled as the makers spell them: Claude, ChatGPT. Each of those two
 *   buttons carries its assistant's mark (Claude, OpenAI) in place of the arrow, drawn in the
 *   button's own colour; no brand colours, so the buttons still wear our own style.
 * - All get the same weight and the same width, one above the other; none is the "main" one.
 * - The Claude and ChatGPT buttons open in a new tab, on the maker's own site, where the person
 *   confirms before anything is added. "Any MCP client" stays on our sites: it opens the
 *   explorer's connect dialog on its "Other" steps, which has the address and a copy button.
 */
export const ASSISTANT_LINKS: ReadonlyArray<{
  label: string
  href: string
  external: boolean
  logo?: AssistantLogoName
}> = [
  {
    label: 'Connect to Claude',
    // Opens Claude's "Add custom connector" dialog with our name and address filled in. Once the
    // directory listing is live, its permanent claude.ai/directory/connectors/<slug> link goes here.
    href: `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=${encodeURIComponent(CONNECTOR_NAME)}&connectorUrl=${encodeURIComponent(MCP_SERVER_URL)}`,
    external: true,
    logo: 'claude',
  },
  {
    label: 'Use in ChatGPT',
    // The published plugin's own page in ChatGPT.
    href: 'https://chatgpt.com/plugins/plugin_asdk_app_6af1a2bd1cd881919f981b8289d2c07f',
    external: true,
    logo: 'openai',
  },
  {
    label: 'Any MCP client',
    // `connect=other` opens the explorer's connect dialog with "Other" picked (McpConnect.tsx).
    href: `${CANONICAL_EXPLORER_ORIGIN}/?connect=other`,
    external: false,
  },
]
