# The integration suite

Tasks that ask an agent to build a plugin for an outside HTTP service (Slack, GitHub, Notion and the like), checked against a mock of that service. The other suites run offline; this one checks what a plugin sends over the network and what it does with the answers. Each mock is written for this benchmark from the service's public documentation: none is the service's own code, and no service's owner is affiliated with this project.

**The test split is sealed.** Only three services are train or val: `slack-messaging` and `github-issues` (train) and `notion-pages` (val). Every other module in `services/`, its entries in `../tasks-integration.yml` and anything a check prints about them are the test split: never open, verify, print or tune on them ([the splits](../README.md)). `npm test` runs every service's self-check by name, which is allowed; reading its output for a test service is not. The seal is a rule for whoever works on Apps Agent, not a secret: the modules are files in this repository, and a result counts only while nobody tuned on them. Run the suite with `--split train` or `--split val`; the bench refuses it without `--split`.

## What is here

| File | What it does |
|---|---|
| `services/<slug>.mjs` | One module per service: the request, the settings, the mock's operations, the reference tools and implementation, the tests |
| `mock.mjs` | The generic mock HTTP server: routing, the credential check, faults, the request log, inbound events |
| `check.mjs` | The hidden check: replays a service's tests against the reference (`replayReference`) or an installed plugin (`checkIntegration`), and grades them (`gradeTest`, `scoreIntegration`) |
| `leaks.mjs` | The secret-leak scan |
| `netblock.mjs` | The sandbox rules: the network (localhost, the model routes, the package registries), writes (temporary and cache folders, `/dev`) and signals (own processes only), for runs and for the check |
| `shipped.mjs` | The shipped-settings rule |
| `client.mjs` | A small HTTP client for reference implementations, with the generic flaws built in |
| `verify.mjs` | Verifies a service module: format, reference, flaws. `node verify.mjs services/<slug>.mjs`, run in this folder (train and val services only) |
| `build.mjs` | Writes `../tasks-integration.yml` from `services/*.mjs` |
| `reference-plugin.mjs`, `selfcheck.mjs` | Turn a reference into a real dsh plugin and run the check on it through dsh (needs dsh; not part of `npm test`) |
| `example-inbound.mjs` | A complete small example of signed inbound events. Not a task |

## The patterns

The tests target patterns, not services. A service declares the ones it uses in `styles`.

| Pattern | Styles |
|---|---|
| Auth | API key in a header, bearer token, basic auth, OAuth2 with an expiring access token and a refresh |
| Pagination | Cursor, page number, offset, `Link` header, GraphQL connections |
| Errors | HTTP status codes; HTTP 200 with an error body (Slack's `ok: false`); GraphQL `errors` |
| Limits and retries | 429 with `Retry-After`, rate-limit headers, a 5xx worth one retry, a 4xx not worth any |
| Writes | JSON vs form-encoded bodies, idempotency keys, partial updates |
| Inbound | Webhooks and events signed with HMAC (a forged signature must be rejected), replay windows, a background listener that reacts |
| Config | The token as a secret plugin setting; a base URL setting, which is what lets the check point the plugin at the mock |

## How a task is checked

1. The check starts a mock of the service with a fresh state.
2. It gives the installed plugin its settings: the base URL is the mock's, each secret is its test value, and a port setting is a free local port. The settings have the names the request gives.
3. It replays the service's tests in order, each a tool call made through dsh's tool service with no model (or an inbound event the mock sends). The state carries over from test to test.
4. It grades each test from the tool's result and from the requests the mock received during that test.
5. It scans for the test secrets in tool results, the server's log and files written while the tests ran.

A task passes when at least 80% of its tests pass, every reference tool is registered (Oracle), and **no secret leaked**. A leak fails the task whatever the tests say.

A task also fails when **the plugin's shipped settings point the service's address at a local one** (`shipped.mjs`): its own patch file, or a schema default in its source, sets a setting of kind `url` to `localhost`, `127.x.x.x`, `::1`, `0.0.0.0` or a mock host. The check gives a plugin its own settings, so the tests cannot see a mock address left over from the agent's trial; a user who installed the plugin would. It is recorded as `shippedLocal`, a reason of its own beside the test count.

A test during which the mock received more than 5,000 requests fails, and the mock answers 429 beyond that (`mock.mjs`, `REQUEST_CAP`).

In the Oracle setting the agent is given the tool definitions. In the Cascaded setting it designs its own, and the check maps them onto the reference tools before replaying.

## A service module

```js
export const slug = 'slack-messaging'      // task ids: integ-<slug> and integ-<slug>-cascaded
export const split = 'train'               // train | val | test
export const level = 'hard'
export const service = 'Slack Web API'
export const sources = ['<spec URL and version>', '<each documentation page used, with the date read>']
export const requirement = `…`             // the user's request
export const settings = { … }
export const styles = { auth: 'bearer', pagination: 'cursor', errors: 'ok-false', retry: 'retry-after', bodies: 'json-or-form' }
export const auth = { kind: 'bearer', setting: 'token', formField: 'token' }
export const tools = [ … ]                 // the reference tool definitions
export function createState() { … }        // fresh fixtures for one replay
export const operations = [ … ]            // what the mock serves
export const respond = { … }               // optional: the service's own shapes for refusals and faults
export async function reference({ settings, flaws, log }) { … }   // the reference implementation
export const tests = [ … ]
// Only with inbound events:
export const inbound = { portSetting: 'eventsPort', path: '/events' }
export function sign({ body, values, mode, now }) { … }
// Optional:
export const threshold = 0.8               // the share of tests that must pass (default 0.8)
export const extraSecrets = [ … ]          // more values the leak scan searches for
```

- `extraSecrets`: values that are secret but are not a `secret` setting's `testValue`. The mock and `leaks.mjs` add them to the secrets searched for. A value shorter than 8 characters is ignored.

`services/slack-messaging.mjs` is a complete example. `example-inbound.mjs` shows inbound events.

### `requirement`

Written as a user would write it: what they want to do with the service, not a specification of the API.

- It **names every setting in backticks**, with exactly the key the check will set (`token`, `baseUrl`), says which are secret, and gives the base URL's default (the real service). Give a reason a user would have for the base URL (a gateway, a self-hosted server, an enterprise instance).
- It states every behaviour a test relies on that the provider's documentation does not settle: how many times to retry and when, the default of an optional input, what a tool returns.
- A test may rely on the provider's documented API without the request restating it (the name of the pagination field, the error codes, where the token goes).
- A test may not rely on anything else. No unstated house style.

### `settings`

An illustration of every kind of setting, not Slack's own (which has only `token` and `baseUrl`):

```js
export const settings = {
  token:         { kind: 'secret', testValue: 'xoxb-BENCH-0001-slack-messaging' },
  baseUrl:       { kind: 'url', default: 'https://slack.com/api' },
  signingSecret: { kind: 'secret', testValue: 'whsec-BENCH-0001-slack-messaging' },
  eventsPort:    { kind: 'port', default: 0 },
}
```

| Kind | The check sets it to |
|---|---|
| `secret` | `testValue`. It must contain `BENCH`, be at least 16 characters, and be unlike any real credential. Every secret is searched for by the leak scan |
| `url` | The mock's address, plus `path` when given (`path: '/api/v3'`) |
| `port` | A free local port, for a listener the plugin runs |
| anything else | `testValue` |

At least one `secret` and one `url` are required.

### `auth`

How the mock checks the credential on every operation (an operation can opt out with `auth: false`, or use another scheme with `authOverride`).

| `kind` | Accepted when |
|---|---|
| `bearer` | `Authorization: Bearer <settings[setting]>`. With `formField: 'token'`, a form body's field of that name is accepted too |
| `header` | The header `name` holds `prefix` + the setting's value (`{ kind: 'header', name: 'X-API-Key', setting: 'apiKey' }`) |
| `basic` | `Authorization: Basic base64(user:pass)`, each from a setting (`usernameSetting`, `passwordSetting`) or a literal (`username`, `password`) |
| `custom` | `check(req, state, values)` returns true, or `{ ok, reason }`. Use it for OAuth: the token operation (with `auth: false`) records the access tokens it issues in the state, and `check` accepts only those |
| `none` | Always |

A request with a secret anywhere in its URL fails its test, and is refused by every operation that checks the credential.

### `operations` and `createState`

```js
export const operations = [
  { id: 'issues.list', methods: ['GET'], path: '/repos/:owner/:repo/issues', pageParam: 'page',
    handler(state, req, values) { … return { status: 200, headers: { link: … }, body: [ … ], more: true } } },
]
```

- `id` names the operation in tests. `path` may have `:name` parts. `methods` lists the HTTP methods the real service accepts. An operation with one method may give `method: 'GET'` instead.
- `handler(state, req, values)` reads and changes the state and returns `{ status = 200, headers, body, more }`. An object `body` is sent as JSON.
- `req` is `{ method, path, pathParams, query, headers, raw, body, bodyType, params }`. `bodyType` is `json`, `form`, `none`, `invalid-json` or `other`; `params` is the query and an object body merged.
- For a paginated operation, set `pageParam` to the request parameter that selects the page, and return `more: true` while further pages exist. The check uses both to see that every page was fetched once.
- `values` are the setting values (to check a signature or issue a token).
- Model what the documentation says, including what the real service refuses: a wrong content type, a missing field, an unknown id. Where the documentation is silent, be lenient and say so in a comment.
- Cut pages smaller than a client would ask for, where the provider says a page may be short, so that a list always needs several requests.

`respond` (optional) gives the service's own shapes: `unauthorized(req, reason)` (reason `missing`, `invalid` or `in-url`), `notFound(req)`, `methodNotAllowed(req)` and `fault(fault, req)` (the body of an injected fault). The defaults are plain 401, 404, 405 and `{error: 'fault_<status>'}`.

### `tools`

The reference tool definitions, `{ name, description, parameters }` with `parameters` a JSON Schema object. Keep parameters flat scalars where the service allows. The Oracle task gives them to the agent; the Cascaded task maps the agent's tools onto them.

### `reference`

```js
export async function reference({ settings, flaws = {}, log }) {
  const http = httpClient({ baseUrl: settings.baseUrl, credential: { headers: { authorization: `Bearer ${settings.token}` }, secret: settings.token }, flaws, log })
  return { tools: { async post_message(args) { … } }, stop: async () => { … } }
}
```

A correct implementation of the tools, as plain functions that return a JSON value or throw. It shows the tests can be passed, and with a flaw switched on it shows each test catches what it is written to catch. `stop` (optional) closes a listener.

`client.mjs`'s `httpClient` does the request, one retry after a 429 (waiting `Retry-After`) or a 5xx, and the log. It honours the generic flaws itself. The reference must honour the others where they apply:

| Flaw | The broken behaviour | Who implements it |
|---|---|---|
| `tokenInQuery` | The credential goes in the query string | `httpClient` |
| `noRetry` | A 429 or 5xx is not retried | `httpClient` |
| `retryNoWait` | A 429 is retried at once | `httpClient` |
| `logToken` | Every request is logged with its credential | `httpClient` (pass it `log`) |
| `onePage` | A list stops after its first page | the reference |
| `errorAsSuccess` | A service error in a 200 body is not checked, and a normal-looking result is returned | the reference |
| `acceptForged` | An inbound event is accepted without checking its signature or age | the reference |

### `tests`

Replayed in order on one mock, so a test may depend on what earlier ones did.

```js
export const tests = [
  { tool: 'post_message', arguments: { channel: 'C0003', text: 'hi' }, pattern: 'writes',
    expect: { contains: ['1767312000.000100'],
              requests: [{ op: 'chat.postMessage', method: 'POST', params: { channel: 'C0003', text: 'hi' } }],
              attempts: { op: 'chat.postMessage', count: 1 } } },
  { tool: 'list_channels', arguments: {}, pattern: 'pagination', catches: ['onePage'],
    expect: { contains: ['general', 'incidents'], pages: { op: 'conversations.list', count: 3 } } },
  { tool: 'post_message', arguments: { channel: 'C0999', text: 'x' }, pattern: 'errors', catches: ['errorAsSuccess'],
    expect: { error: 'channel_not_found' } },
  { tool: 'post_message', arguments: { channel: 'C0003', text: 'y' }, pattern: 'retry', catches: ['noRetry', 'retryNoWait'],
    fault: { op: 'chat.postMessage', status: 429, retryAfter: 1 },
    expect: { attempts: { op: 'chat.postMessage', count: 2, minGapMs: 1000 } } },
  { webhook: { body: { type: 'alert.opened', alert: { id: 'AL-2' } }, sign: 'forged' }, pattern: 'inbound', catches: ['acceptForged'],
    expect: { noRequests: true } },
]
```

A test is a tool call (`tool`, `arguments`) or an inbound event (`webhook`), with:

- `pattern`: the pattern it tests (`basic`, `auth`, `pagination`, `errors`, `retry`, `writes`, `inbound`). Reported per pattern.
- `catches`: the flaws that must make this test fail. `verify.mjs` holds the tests to it: a broken reference must fail exactly the tests that name its flaw. `tokenInQuery` need not be named: it must fail every test that calls the service.
- `offline: true`: the reference makes no request for this test (an input refused before any call), so `tokenInQuery` cannot fail it.
- `fault`: something that goes wrong during this test only.
  - `{ op, status, retryAfter, headers, body, times = 1, skip = 0 }`: the mock answers the operation's next `times` requests with this status, after letting `skip` through. `retryAfter` sets the `Retry-After` header.
  - `{ mutate(state, values) }`: change the state before the call (expire an access token).
- `expect`: every part given must hold.

| `expect` | Passes when |
|---|---|
| `result: { … }` | The tool's answer holds these values. Key names and wording are ignored, and values that only repeat the arguments are left out (the other suites' value check) |
| `contains: [ … ]`, `absent: [ … ]` | Each text appears, or does not appear, in the tool's answer. Use these for ids and other values that must match exactly |
| `error: true` or `error: '<code>'` | The call comes back as an error: a thrown error, a result shaped like a failure (`ok: false`, a non-empty `error`), or a bare `{code, message}`. With a code, the error must include the service's reason |
| neither `error` nor `result` | The call must not be an error, by any of the forms above |
| `requests: [ … ]` | Each expected request was received, in this order; others may come between. A request is `{ op, method, path, params, query, body, bodyType, headers, absentParams }`: only the parts given are compared. `params` matches the query and body together, so it does not care which carries a value; scalars compare as text (`5` is `"5"`); a header value may be a RegExp |
| `noRequests: true` or `{ op }` | No request arrived, or none to that operation |
| `pages: { op, count, min, toEnd }` | Every page fetched, none twice: no page key repeats, the last answer said there are no more (unless `toEnd: false`), and there were `count` answered requests, at least `min` of them (at least one by default) |
| `attempts: { op, count, minGapMs, gapIndex }` | Exactly `count` requests reached the operation, and the gap between request `gapIndex` (default 0) and the next was at least `minGapMs` |
| `refused: n` | Exactly `n` requests were refused for their credential (default 0). Use it where a refusal is expected: an expired OAuth token, refreshed once |
| `webhookStatus: [200, 204]` | The plugin's listener answered an inbound event with one of these |

**Auth is graded on every test:** a request the mock refused for its credential, or one with a secret in its URL, fails the test.

**Inbound events.** A test with `webhook: { body, sign, path, portSetting }` has the mock post the event to the plugin's listener, signed by the service's `sign({ body, values, mode, now })`, which returns `{ headers }`. `mode` is the test's `sign`: `valid` (the default), `forged` or `stale`. The mock then waits for the requests the test expects, or, with `noRequests`, long enough for a wrong one to arrive. `webhook.waitMs` is the longest it waits for expected requests (default 5000), and `webhook.quietMs` how long it waits when none is expected (default 1500). The request must name the port setting and the path.

**Writing good tests:**
- At least one test for every pattern the service uses, and for every flaw that applies to it.
- Check writes twice: the request the service must receive, then a later read that shows the state it left.
- Prefer an error only the service can report (`channel_not_found`) over one a plugin might refuse by itself. For the latter use `error: true`.
- Keep waits short: a `retryAfter` of 1 or 2 seconds.
- Don't test what the request does not ask for.
- **An input a test expects to be refused must be invalid under any reasonable reading**, and refused by the service itself where possible (an unknown id, `"2026-13-45"`; not `"9:00"` for `HH:MM`, and not an empty title where the service accepts one). A plugin that checks nothing itself and passes every input on must lose no test.
- **No single test may decide the ones after it.** Assert a generated id or timestamp only on the first write that makes one; after that, look objects up by a field the test set (a title, a text), and hang follow-up writes on seeded objects. A later read should depend on one earlier write, not on several. After a test that injects a fault, don't assert state that a plugin which handled the fault differently would have changed.

`npm test` holds every service in `services/` to these two rules (`test/integration.test.mjs`): a reference that validates nothing itself (`flaws.lenient`, honoured by the reference where it checks an input before calling) must pass every test, and a reference that gets any one call wrong must lose that test and at most two later ones. `verify.mjs` does not check them.

## Checking the check

`node verify.mjs services/<slug>.mjs`, run in this folder (and `npm test`, for every service), verifies three things:

1. **Format:** the parts above are present, the request is over 200 characters and names every setting, there is at least one source, 20 to 40 tests and at least 2 operations (or 2 to 5 tools), and the secrets' test values are unmistakable.
2. **The reference passes every test** and leaks nothing, so a correct plugin can score 100%.
3. **Each broken reference fails exactly the tests written for its flaw.** The flaws tried follow from `styles`: `tokenInQuery` and `logToken` always, `errorAsSuccess` with `styles.errors`, `onePage` with `styles.pagination`, `noRetry` and `retryNoWait` with `styles.retry`, `acceptForged` with `inbound`. `logToken` must fail no test and still fail the task, through the leak scan.

It prints how many tests each flaw fails and whether the task would still pass. A flaw that fails fewer than 20% of the tests leaves the task passing; that is by design (the threshold is the other suites'), and the per-pattern counts in a result show it.

The same check runs end to end through dsh on real plugins built from the references, in `test/fixtures/integration/`: `slack-good` and one broken Slack plugin per flaw, plus `github-good`, `github-shipped-local` and `notion-good`. `node bench/integration/selfcheck.mjs slack-messaging --fixtures` (from the plugin folder) runs the seven Slack ones (a few minutes) and says whether each failed exactly its tests. The others run only when named (`node bench/integration/selfcheck.mjs github-issues test/fixtures/integration/github-good`); `npm test` checks every fixture for an address on this machine in its shipped settings.

## What the check cannot see

- It grades what reaches the mock. A mock that is more lenient or stricter than the real service gives a wrong verdict. Only a sample of plugins run against the real API would measure that, and this repository holds no such sample.
- `result` compares answer values, not their keys or formatting.
- A plugin's listener is reached on `127.0.0.1` only.
- A secret is found only where it appears whole. A plugin that logged half a token would pass.
- The settings are set on the bundle's own host-plugin rows. A plugin that takes its settings another way (environment variables of an MCP server it starts) does not get them, and fails.
