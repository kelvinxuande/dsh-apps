/**
 * The reasoning effort a benchmark run asks its route for (`--effort`), checked against the profile
 * before any run starts, so a wrong id fails in a second instead of after a run's time limit.
 *
 * Which ids exist is the route's to say, not the bench's: a pi-ai route offers the keys of its model's
 * `reasoningEfforts`, and dsh refuses an effort a model does not offer. A model a profile declares
 * itself offers none until they are written there. A route the profile does not declare is a built-in
 * one, whose levels come from the installed catalog: nothing here can say what it offers, so nothing
 * here refuses it.
 */

/**
 * Why `route` cannot be asked for `effort`, or undefined when it can.
 * `providers` is the `llm-pi-ai` row's `providers` map from the profile's patch, `where` how to name it.
 */
export function effortProblem(providers, route, effort, where) {
  const provider = (providers ?? {})[route?.provider]
  const entry = (provider?.models ?? []).find(m => m?.id === route?.model)
  const levels = entry?.reasoningEfforts
  if (levels && typeof levels === 'object') {
    const ids = Object.keys(levels)
    return ids.includes(effort) ? undefined : `${where} declares ${route.model} with the levels ${ids.join(', ')}, not ${effort}`
  }
  // A built-in route, or a model this profile does not name: its levels are the installed catalog's.
  if (!entry || !provider?.baseURL) return undefined
  return `${where} declares ${route.model} itself and gives it no reasoningEfforts, so dsh refuses every effort for it. Add the levels to that model entry, then run again`
}
