// Broken on purpose: a 429 is retried at once, ignoring Retry-After. Built from the service's own reference
// (bench/integration/reference-plugin.mjs); its dependencies resolve from plugins/apps.
import * as service from '../../../../bench/integration/services/slack-messaging.mjs'
import { referencePlugin } from '../../../../bench/integration/reference-plugin.mjs'

export const { name, inject, Config, apply } = referencePlugin(service, { name: 'slack-retry-no-wait', flaws: { retryNoWait: true } })
