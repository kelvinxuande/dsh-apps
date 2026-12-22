// Broken on purpose: lists stop after the first page. Built from the service's own reference
// (bench/integration/reference-plugin.mjs); its dependencies resolve from plugins/apps.
import * as service from '../../../../bench/integration/services/slack-messaging.mjs'
import { referencePlugin } from '../../../../bench/integration/reference-plugin.mjs'

export const { name, inject, Config, apply } = referencePlugin(service, { name: 'slack-one-page', flaws: { onePage: true } })
