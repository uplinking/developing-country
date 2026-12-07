import { publishedEntries } from '../lib/cmsCollections'
import { articleFields } from '../lib/content'
import { llmsTxt } from '../lib/llmsTxt'

export const prerender = false

export async function GET() {
  const articles = await publishedEntries('articles')
  const body = llmsTxt(articles.map((entry) => ({ id: entry.id, data: articleFields(entry.data) })))
  return new Response(body, {
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
  })
}
