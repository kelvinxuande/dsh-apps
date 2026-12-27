import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function dependencies(dir) {
  const issues = []
  let lock
  try { lock = JSON.parse(await readFile(join(dir, 'package-lock.json'), 'utf8')) }
  catch { return ['missing or invalid lockfile'] }
  if (!lock.packages) return ['missing lockfile package map']
  for (const [path, pkg] of Object.entries(lock.packages)) {
    if (!path || pkg.link || !/^node_modules\//.test(path) || path.split('/').includes('..')) continue
    try {
      const actual = JSON.parse(await readFile(join(dir, path, 'package.json'), 'utf8'))
      if (actual.version !== pkg.version) issues.push(path + ': version mismatch')
    } catch { if (!pkg.optional) issues.push(path + ': missing or invalid') }
  }
  return issues
}
