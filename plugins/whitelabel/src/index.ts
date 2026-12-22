/**
 * dsh-whitelabel, host half. Pure UI plugin: the empty apply exists so the
 * plugin has a row in the loader; the browser half (src/client/) ships via
 * exports["./client"], found through the package.json dsh.client declaration.
 */
export const name = 'dsh-whitelabel'

export function apply(): void {}
