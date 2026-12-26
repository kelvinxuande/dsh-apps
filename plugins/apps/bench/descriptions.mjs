// The services' own published descriptions, for the app suite's hidden check (app-check.mjs) to hold
// what a stand-in refused to. A stand-in is written by hand from the reference, so it can refuse a
// request the service takes; a build that sent one would fail the check for the benchmark's mistake.
//
// A refusal the description settles alone is the stand-in's fault: a GraphQL validation error for a
// query the schema validates. Such a run is an error, left out of the rates, until the stand-in is
// fixed. A REST refusal (400, 405, 415, 422) of a request the description takes is only a suspect:
// many are about the data and not the shape (an unknown cursor, a charge already refunded), which a
// description cannot tell. The check's result names it, for a maintainer to read before counting.
//
// The descriptions are fetched once and kept with the runs, outside git
// (benchmarks/plugins/apps/cache/descriptions/). A description that cannot be had judges nothing.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { againstDescription, parseDescription } from '../lib/spec.js'

const here = dirname(fileURLToPath(import.meta.url))
export const CACHE_DIR = join(here, '..', '..', '..', 'benchmarks', 'plugins', 'apps', 'cache', 'descriptions')

/** Each stand-in's service's description, where the service publishes one a program can read. */
export const DESCRIPTIONS = {
  gmail: ['https://gmail.googleapis.com/$discovery/rest?version=v1'],
  'google-drive': ['https://www.googleapis.com/discovery/v1/apis/drive/v3/rest'],
  'google-sheets': ['https://sheets.googleapis.com/$discovery/rest?version=v4'],
  'google-calendar': ['https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest'],
  workweek: ['https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest'],
  github: ['https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json'],
  stripe: ['https://raw.githubusercontent.com/stripe/openapi/master/openapi/spec3.json'],
  xero: ['https://raw.githubusercontent.com/XeroAPI/Xero-OpenAPI/master/xero_accounting.yaml'],
  linear: ['https://raw.githubusercontent.com/linear/linear/master/packages/sdk/src/schema.graphql'],
}

/** A stand-in's descriptions, fetched or read from the cache; those that cannot be had are left out. */
export async function descriptionsOf(standIn, { cacheDir = CACHE_DIR, fetchImpl = fetch } = {}) {
  const out = []
  for (const url of DESCRIPTIONS[standIn] ?? []) {
    const file = join(cacheDir, createHash('sha256').update(url).digest('hex'))
    let text = await readFile(file, 'utf8').catch(() => undefined)
    if (text === undefined) {
      try {
        const r = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) })
        if (!r.ok) continue
        text = await r.text()
        await mkdir(cacheDir, { recursive: true })
        await writeFile(file, text)
      } catch { continue }
    }
    const d = parseDescription(text)
    if (!('problem' in d)) out.push(d)
  }
  return out
}

const json = text => { try { return JSON.parse(text) } catch { return undefined } }
/** A GraphQL answer that refuses the query itself, not the data it asks for. */
const invalidQuery = answer => (answer?.errors ?? []).some(e => /GRAPHQL_(VALIDATION|PARSE)_FAILED/.test(e?.extensions?.code ?? '') || /^Cannot query field|^Syntax Error|^Unknown argument/.test(e?.message ?? ''))

/**
 * What a stand-in refused that the service's description takes. `exchanges` are what the host's tap
 * kept between the bundle and the stand-in (lib/tap.js). `wrong`: the description settles it, so the
 * stand-in is at fault; `suspect`: a REST refusal the description cannot settle.
 */
export function disputes(descriptions, exchanges) {
  const wrong = new Set()
  const suspect = new Set()
  if (!descriptions.length) return { wrong: [], suspect: [] }
  for (const e of exchanges) {
    const answer = json(Buffer.from(e.answer ?? '').toString('utf8'))
    const graphql = descriptions.some(d => d.kind === 'graphql') && typeof json(e.body ?? '')?.query === 'string'
    const refused = graphql ? invalidQuery(answer) : [400, 405, 415, 422].includes(e.status)
    if (!refused) continue
    const takes = descriptions.some(d => { const r = againstDescription(d, [e]); return r.held === 1 && !r.faults.length })
    if (!takes) continue
    const name = `${e.method} ${e.url.split('?')[0]} answered ${e.status}: ${(graphql ? answer.errors.map(x => x.message).join('; ') : JSON.stringify(answer ?? '')).slice(0, 200)}`
    ;(graphql ? wrong : suspect).add(name)
  }
  return { wrong: [...wrong], suspect: [...suspect] }
}
