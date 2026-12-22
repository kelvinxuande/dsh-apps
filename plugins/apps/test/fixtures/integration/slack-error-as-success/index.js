// Broken on purpose: an ok: false answer is returned as a success. Built from the service's own reference
// (bench/integration/reference-plugin.mjs); its dependencies resolve from plugins/apps.
import * as service from '../../../../bench/integration/services/slack-messaging.mjs'
import { referencePlugin } from '../../../../bench/integration/reference-plugin.mjs'

export const { name, inject, Config, apply } = referencePlugin(service, { name: 'slack-error-as-success', flaws: { errorAsSuccess: true } })
