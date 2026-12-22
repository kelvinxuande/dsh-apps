// The correct GitHub plugin's code with a trial's local address left in its shipped settings
// (cordis.patch.yml): the check must fail it for that address. Built from the service's own reference
// (bench/integration/reference-plugin.mjs); its dependencies resolve from plugins/apps.
import * as service from '../../../../bench/integration/services/github-issues.mjs'
import { referencePlugin } from '../../../../bench/integration/reference-plugin.mjs'

export const { name, inject, Config, apply } = referencePlugin(service, { name: 'github-shipped-local', flaws: {} })
