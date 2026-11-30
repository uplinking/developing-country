import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { API_TERMS } from '../../shared/apiTerms'
import { TERMS_VERSION } from './limits'

test('docs/API_TERMS.md carries the same terms, and version, as the console', () => {
  const doc = readFileSync(new URL('../../../../../docs/API_TERMS.md', import.meta.url), 'utf8')
  expect(doc).toContain(`Version: ${TERMS_VERSION}`)
  API_TERMS.forEach((section, index) => {
    expect(doc).toContain(`## ${index + 1}. ${section.title}`)
    for (const paragraph of section.paragraphs) expect(doc).toContain(paragraph)
  })
})
