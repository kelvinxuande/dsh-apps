// The Tool-Genesis suite's hidden check for one installed bundle, shared by bench.mjs and
// recheck.mjs. Oracle tasks call the reference tool names directly. Cascaded tasks (the agent
// chose its own names and parameters) first list what the bundle registered, map it onto the
// reference tools, and replay the tests through that mapping. The mapper is `mapper` when given
// (model-map.mjs: a model decides, as Tool-Genesis does), else score.mjs mapSchema (word overlap).
import { runUnits } from '../../lib/units.js'
import { scoreTask, mapSchema, mappedCalls } from './score.mjs'

let baseline
/** Tool names a profile registers with no bundle installed (dsh's own), found once per process. */
export function profileOwnTools(dsh, baseEnv) {
  baseline ??= runUnits({ dsh, calls: [], baseEnv, discover: () => ({ calls: [] }) }).then(r => {
    if (!r.definitions) throw new Error(`could not list the profile's own tools: ${r.setupError ?? 'no definitions'}`)
    return new Set(r.definitions.map(d => d.name))
  })
  return baseline
}

export async function checkUnits({ dir, dsh, units, baseEnv, mapper }) {
  const tests = units.tests
  const threshold = units.threshold ?? 0.8
  if (units.setting !== 'cascaded') {
    const r = await runUnits({ dir, dsh, calls: tests.map(t => ({ tool: t.tool, arguments: t.arguments })), tools: units.tools, baseEnv })
    return { unitRun: r, score: scoreTask(tests, r, units.tools, threshold) }
  }
  const own = await profileOwnTools(dsh, baseEnv)
  let mapping
  const r = await runUnits({
    dir, dsh, calls: [], baseEnv,
    discover: async defs => {
      const pred = defs.filter(d => !own.has(d.name)).map(d => ({ name: d.name, description: d.description, parameters: d.parameters }))
      mapping = mapper ? await mapper(pred, units.reference) : { ...mapSchema(pred, units.reference), mapper: 'words' }
      const calls = mappedCalls(tests, mapping)
      return { calls, tools: [...new Set(calls.map(c => c.tool).filter(n => !n.startsWith('__unmapped__')))], mapping }
    },
  })
  // No tool list to require: the agent named its own tools. Tests of reference tools that
  // nothing matched count as failed.
  const score = scoreTask(tests, r, [], threshold)
  return { unitRun: r, score: { ...score, mapping: mapping && { toolMap: mapping.toolMap, argMap: mapping.argMap, argInvert: mapping.argInvert, toolF1: mapping.toolF1, argF1: mapping.argF1, unmatchedPred: mapping.unmatchedPred, mapper: mapping.mapper, mapperModel: mapping.mapperModel, mapperError: mapping.mapperError, cacheKey: mapping.cacheKey } } }
}
