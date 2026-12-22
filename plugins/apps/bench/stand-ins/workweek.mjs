// The two services the week board stands on, started together: Google Calendar and Notion, each the
// stand-in of its own module. One check starts one stand-in, and this request needs a connector for
// each service, so the settings are named apart — `calendarBaseUrl` and `calendarToken` for the one,
// `notionBaseUrl` and `notionToken` for the other — and each connector takes only its own.
import * as calendar from './google-calendar.mjs'
import * as notion from './notion.mjs'

export { calendar, notion }

export async function start() {
  const cal = await calendar.start()
  const not = await notion.start()
  return {
    url: cal.url,
    settings: {
      calendarBaseUrl: cal.url, calendarToken: calendar.TOKEN, calendarId: 'primary',
      notionBaseUrl: not.url, notionToken: notion.TOKEN, dataSourceId: notion.DATA_SOURCE,
    },
    received: cal.received, calendar: cal, notion: not,
    // The evidence names which service each request went to, since two are answering here.
    get requests() {
      return [...cal.received.map(r => `calendar ${r.status} ${r.path}`), ...not.received.map(r => `notion ${r.status} ${r.path}`)]
    },
    reset: () => { cal.reset(); not.reset() },
    problems: () => [
      ...(cal.received.length ? [] : ['the stand-in for Google Calendar received no request: the setting `calendarBaseUrl` was not used']),
      ...(not.received.length ? [] : ['the stand-in for Notion received no request: the setting `notionBaseUrl` was not used']),
      ...cal.problems().filter(p => !p.startsWith('the stand-in')),
      ...not.problems().filter(p => !p.startsWith('the stand-in')),
    ],
    close: async () => { await cal.close(); await not.close() },
  }
}
