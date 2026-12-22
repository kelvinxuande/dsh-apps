/**
 * dsh-whitelabel, browser half. dsh loads it into its own web UI (Web and
 * Desktop) from this package's `dsh.client` declaration. See brand.tsx.
 */
import type { Context } from '@deepseek-ai/cordis'
import { registerBrand } from './brand.js'

export const name = 'dsh-whitelabel'
export const inject = ['slots']

export function apply(ctx: Context): void {
  registerBrand(ctx)
}
