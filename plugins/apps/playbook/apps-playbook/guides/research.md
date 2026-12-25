---
title: Researching an outside service
use_when: a connector must be built and its brief is not yet written, or a part of a brief has no source read behind it
checked: 2026-12-25
dsh: '>=0.2.2-rc.3 <0.3.0'
sources:
  - "How `apps_plan` checks a brief, in this plugin's own code and tests (`src/plan.ts`, `test/plan.test.mjs`). Marked [apps-agent]."
  - "Live Apps Agent sessions researching services (HubSpot, a speech service, documentation sites that draw their pages in the browser, a reference whose prose writes an enum's value in capitals). Marked [session]."
  - "The HTTP and OAuth standards that say where a service puts these facts: RFC 9110 (status codes 401 and 403, the `Retry-After` header), RFC 6585 (status 429), RFC 6750 (Bearer tokens), RFC 6749 (OAuth 2.0), RFC 8288 (the `Link` header, used for a next page). Cited from the maintainers' knowledge of them. Marked [rfc]."
  - "The llms.txt proposal (llmstxt.org): a site's `/llms.txt`, a Markdown index of the pages written for models to read, and `/llms-full.txt`, the whole documentation in one file. Marked [llms]."
  - "Activepieces (github.com/activepieces/activepieces) and n8n (github.com/n8n-io/n8n): their integrations' source, at the commits `integrations/index.json` names, read for what it shows of how a service is called, and their licenses (MIT outside Activepieces' enterprise folders; n8n's Sustainable Use License). Marked [integrations]."
  - "The decision of this plugin's maintainers. Marked [decided]."
---

Research here has one product: the brief of a connector, in `apps_plan`'s form, not a study of the service. Each part answers a question the build cannot go on without, and each comes from a source read in this session: `apps_plan` refuses a part with a source named but not read, or with none. This guide says where each answer usually lies and when to stop.

## Choose

1. The connector is in the library, or a pattern here covers the service: open that entry with `read`. Its brief and its `## Do` and `## Don't` are a source; name the entry's path in `sources`. Fetch a page only for what the entry does not say, or what its date makes doubtful. [decided]
2. Before the service's pages, call `apps_integrations` with the service and the operations the build needs. Where Activepieces or n8n has an integration, read its main file and auth file (and n8n's credential file) with `web_fetch`, and the file of one operation the build needs: working code that calls the service shows which operations exist, the auth header or the OAuth URLs and scopes, and how it pages and waits out a refusal. That tells you which reference pages to read and what to look for there; it is not the brief. Two to four files are enough; an integration that has none is no loss. [integrations] [decided]
3. Look for the service's machine-readable description early (*The description*, below): its address goes in `spec`, and where it can be read in parts it answers `service` in one read. [decided]
4. The documentation's host has an `/llms.txt` (fetch `https://<docs host>/llms.txt` once): it lists the reference pages, often as plain Markdown, with a line on what each holds. Fetch from it only the pages the brief's parts need, rather than finding them through the site's menus. Never fetch `/llms-full.txt`: it is the whole documentation in one file, far more than a brief needs. A miss costs one fetch; go on to 5. [llms] [decided]
5. Otherwise: the service's own reference pages, one per part, as under *Do*.

## Do

### The pages to look for, part by part

| Part | The question | Where the answer usually is | Stop when you have |
|---|---|---|---|
| `service` | Which operations does this build need, and what does each take and give? | The API reference page of the one resource the request names (contacts, messages, files) | For each operation: method, path, required fields and where each travels (the address, a header, the body), the shape of a success, and one refusal with its status and body |
| `auth` | How is a call let in, and what must the user create for that? | The page called Authentication, Authorization or Getting started; for OAuth, the scopes page | The method (a key, a Bearer token, OAuth 2.0 with which grant), the header or parameter it travels in, the scopes or permissions this build needs, and what the service answers to a wrong credential (401 or 403) [rfc] |
| `limits` | What will a normal run of this build hit? | The page called Rate limits, Usage limits or Quotas; the pagination section of the reference | The rate that applies to this credential, what a refused call looks like (429, and whether `Retry-After` is sent), the page size and how the next page is named (a cursor, an offset, a `Link` header), and what the build does about each: waits and sends the call again, or stops and reports [rfc] |
| `webhook` | Does the service call back, and how is such a call known to be genuine? | The page called Webhooks or Events | The events this build needs, the signature header and how it is computed, and what the service expects back and how soon. When the build only calls out, leave the part out |
| `stand_in` | What must a local fake answer for a trial to mean something? | The same reference pages: copy the success and the refusal you already found | The routes, one success and one refusal each, written from the pages and not from the plugin, and the credential it takes: anything else gets the refusal `auth` names |

- When an operation starts work that is asked about later (a video being made, a voice being trained, a long recording), `service` gives every step: the call that starts it and what it returns to ask with, the call that asks, each state it can answer (waiting, running, done, failed) and where the result is then. `limits` says how often to ask and how long the work usually takes. `stand_in` answers "running" to the first ask and "done" after, and has one task that fails: a stand-in that is done at once never runs the connector's waiting. [decided]
- A refusal that says when to try again is a step of the operation, not its end. Where the service answers 429 or 503 with `Retry-After`, or a body carrying the seconds, `limits` says that the build waits that long and sends the same call again, how many times, and what it reports once those are spent; `stand_in` refuses one call of a paged read that way and answers it after the wait. Never write in `limits` that the build reports such a refusal: a read refused halfway then shows the user part of a folder, or a message in place of the result, for a wait of one second the service itself asked for. A limit with no stated wait (a quota for the day, a cost ceiling) is the other case: there `limits` says the build stops and reports, because trying again is what the service is refusing. [rfc] [decided]
- `stand_in` says that the stand-in takes one credential and refuses every other with what `auth` names, a missing one included. A stand-in that takes any credential cannot tell a call that carries the user's key from one that carries nothing of the sort, so every trial of it passes and the user's first real call is what finds the difference. [decided]
- When the build sends a file, `service` says how the file travels (the body itself, a multipart form, base64 in JSON, or a link the service fetches), and `limits` the kinds, size and length the service takes. [decided]
- Rest each part on the reference of the service itself. A blog post, a forum answer or a wrapper library's README describes someone's use of an old version; an integration's code (*Choose*, 2) only tells you what to look for in the reference. [decided] [integrations]
- Find a page with `web_search` when you do not know its address; the search result is not a source. Only a page you fetched with `web_fetch` (or read with `apps_page`, see *Fallback*), or an entry you opened with `read`, counts. [apps-agent]
- Name each source by the address exactly as you fetched it, with nothing after it, and say which parts it told you (`covers`). `apps_plan` keeps the address up to its first space, and refuses a source that matches no fetch. [apps-agent] [session]
- Name only the sources you used. Pages that told you nothing do not belong in the brief. [session]
- `service` and `auth` each need a source: `apps_plan` refuses a brief without one for each, and the research item is ticked only when both were read in this session. [apps-agent]
- Write each part as the build will use it: the two operations, not the whole API; the one limit that applies, not the table. [decided]
- Say how the fields nest only when the page shows it: an example request or answer, or a schema. A list of field names read as text has lost its indentation, and guessing which object a field sits in gives a connector and a stand-in that agree with each other and not with the service. When no example shows it, look for one (an SDK sample linked from the page), and if there is none say in `service` that the nesting is assumed, and in the report that the first real call will settle it. [session]
- Say where each value travels: in the address, in a header or in the body. Copy the first line of the page's example request into `service` when it has one (`POST /v1/items/query?fields=name&fields=owner`). A value named without its place is put in the body with the rest, the stand-in takes it there, and the service ignores it without an error. [session]
- Take an enum's value from the page that lists the enum's values, or from the machine-readable description, not from the prose that names it. A reference generated from the service's own definitions writes the value in capitals where it stands in a sentence (`when format is METADATA`) while the service takes it as the enum lists it (`format=metadata`), on the type's own page beside the operation's. The prose is the nearer of the two, so a value read there is sent in capitals, the stand-in written from the same prose takes it, every trial passes, and the service refuses the first real call. [session]
- Write an acceptance example only for what the brief says the service does. An example the service cannot give fails every trial. [decided]
- Note the version or date of the page when it shows one, in the part's own words ("v3", "as of 2026-10"). A later build can then tell whether to read again. [decided]

### The description

`spec` is the https address of the file in which the service describes its own API: an OpenAPI (Swagger) document, a Google discovery document or a GraphQL schema. `apps_plan` fetches it, and every trial holds what the build sends to it. The connector and its stand-in are both written from your reading of the pages, so a misreading passes between them; the description is the one witness that is not yours. [apps-agent]

- Look in this order, three tries in all: a link on the reference's home page ("OpenAPI", "Swagger", "Download the spec"); the documentation's `/llms.txt`; the service's own organisation on GitHub (a repository called `openapi`, `rest-api-description` or `api-specs`, or the schema file of its GraphQL SDK). [decided]
- A Google API has one at `https://<api>.googleapis.com/$discovery/rest?version=<version>`. [session]
- Give the address of the file, not of a page about it. For a file on GitHub the address of its page there will do. [apps-agent]
- Do not read a large description whole: `apps_plan` fetches it by itself. Name it in `sources` only when you read it. [decided]
- One written by someone else (a client library's author, a directory of APIs) is not the service's own. [decided]
- When there is none, or `apps_plan` cannot use it, write "None found:" and where you looked. The requests are then held only to the examples of the pages you read. [apps-agent]

### When to stop

- When the Harness offers no `web_search`, ask the user for the reference page's address before reading anything: an address you compose is a guess, and such a site answers a guess with an empty page. [session]
- When the reference page is not found in three tries, ask the user for its address. They often have it open. Ten reads in one turn with no plan is the limit: further reads are refused until the user has answered. Guessing on finds another product's pages, and a stand-in written from them passes every trial. [session]
- The documentation of a sister product, of another region's edition of the service, or of an SDK for an older version is not a source for this service, however alike the names. Their addresses, credentials and field names differ. [session]
- Stop when every part the build needs is written and `service` and `auth` are marked as read. [session]
- One page per part is the aim; a second only when the first does not answer the *Stop when you have* column. [decided]
- Do not research what dsh provides (settings, secrets, storage, screens): that is the `dsh-doc` skill and `cordis_inspect_query`, and it is not part of a brief. [decided]

## Don't

- Don't leave a part without a source. Every part you write (`limits`, `webhook` and `stand_in` as much as `service` and `auth`) is covered by a page you name, usually the one the part came from; the stand-in's answers come from the reference page of each operation, so that page covers it. When no page tells `limits` or `webhook`, begin it with "None found:" and say what you will assume; the full plan marks it as an assumption. No other part may be "None found": `apps_plan` refuses it. [apps-agent]
- Don't fetch the service's real API address to see what it answers, and never name it as a source: the fetch itself is refused, and `apps_plan` refuses a brief whose source is a service's own API address. Such an address is told by its shape (a host that begins `api.`, a path that begins with a version or holds `api/v3`) and, once a brief is written, by the brief: any address under one that its `service` or `auth` names. So write the base address the connector will call in `service`. A documentation host or path, or an OpenAPI description, is never taken for one. A call with no credential shows one refusal at best, and it is a call to someone's production service; the reference page says the same. [session]
- Don't put a credential, an account id or anything of the user's in a brief or a source address. Name the setting. A brief is written into the library, which is shared. [decided]
- Don't keep reading to be sure. What the pages leave open, the trial against the stand-in and the user's first real call will settle; say what is open in `limits` or `webhook`. [decided]
- Don't copy an integration's code, into the bundle or the brief, and don't install or import its packages: Activepieces and n8n are read, never run or copied (n8n's license does not allow it, and `apps_check` refuses a bundle that depends on either). Write the connector's calls yourself from the brief. [integrations] [decided]
- Don't take an integration's file as the source of a part. It shows what one project's code sends, which may be out of date, partial or wrong: name it in `sources` only beside a page of the service's own reference that covers the same part, since `apps_plan` refuses a part an integration alone covers. Where the two differ, the reference wins, and say so in the part. [integrations] [apps-agent]
- Don't copy a page into the brief. Its address is the record; the brief holds what the build needs from it. [decided]

## Fallback

- **A page comes back with its menus and no body** (the site draws it in the browser): read the same address with `apps_page`, once, for an address you were given or followed a link to (such a site answers an empty frame for an address it has no page at, so a guessed address proves nothing), which returns the text the page carries in its own data, and counts as a source read. Do not go looking for the same facts in SDK sources, mirrors or other sites first: they take many fetches and hold less than the page. When `apps_page` finds nothing either, ask the user to save the page as a file in the working directory. [session]
- **No network, or the pages will not load:** do not write the brief from what you know. If the library or this playbook has an entry for the service, open it with `read` and name its path. Otherwise end your turn and ask the user for the reference page as a saved file in the working directory; then open it with `read` and name its path as the source. [apps-agent]
- **The reference is behind a login:** ask the user for the pages or an exported description, and place them in the working directory; open them with `read` and name their paths. [decided]
- **The user has notes of their own from using the service** (what it refused, what the documentation gets wrong): ask for them as a file in the working directory, open it with `read` and name its path as a source for the parts it tells. Where the notes record what the service did and a page says otherwise, the notes win; say so in the part. [decided]
- **The service is not public yet, or its pages are not:** the same. Build from what the user gives, name it, and do not put what they gave into the brief beyond what the build needs: a brief is kept in the library, which is shared. [decided]
- **The user's request is all there is about the service** (theirs, not built or not reachable yet, with no page and no file): name the request as the source, `at: "request"` with `quote` holding their words that tell each part, copied exactly. `apps_plan` checks the quote against what they wrote, and the plan tells them which parts rest on their words alone. Never write such a description into a file of your own and name the file: a file this session wrote is not a source. A public service is read from its documentation, never from the request. [decided]
- **Two pages disagree:** take the reference over the guide, and the newer over the older, and say so in the part. [decided]

## Prove it

A guide has no trial. What shows a brief was right is the build it led to: the connector's trial against a stand-in written from the brief, its broken copy failing, and the report's line on whether any trial met the real service. When a build finds a brief wrong (a limit that was not the one that applied, a signature computed differently), correct it through `apps_plan` and write a pattern that names the service and what the page did not say.
