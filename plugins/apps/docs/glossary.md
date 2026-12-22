# Glossary

"dsh", "the Harness" and "DeepSeek Harness" are one product; "Desktop" is its Mac app. Four different things have similar names: a tool, a plugin, a bundle and a connector. Each word below means one thing throughout this plugin's docs, prompts and code, except the three named at the end.

| Word | Means | Example |
|---|---|---|
| **Tool** | A function the model calls. It is dsh's word, and the smallest piece | `apps_trial`; `bash`; `create_contact`, defined by a connector |
| **Plugin** | A dsh package: code that dsh loads. Anything Apps Agent builds is one or more plugins | dsh-apps itself; a HubSpot connector |
| **Bundle** | A plugin as a folder on disk that is checked, trialled, fingerprinted and installed. The same thing as a plugin, seen as what the gate handles | `connectors/hubspot/` |
| **Role** | What a bundle is to a build: `connector`, `app` or `plugin`. Given in `apps_plan`; it decides the bundle's shelf in the library and its items in the checklist | below |
| **Connector** (a role) | A bundle bound to one outside service. It usually defines several tools, and may provide a service to apps | HubSpot: the tools `create_contact` and `find_contact` |
| **App** (a role) | A bundle the end user acts on: a screen, its logic, a tool for the same operation, and a mode when it needs one. It uses connectors and never contains them | a lead-capture panel |
| **Plugin** (a role) | A single bundle that is neither: built alone, with no research, and with no wait for a yes unless it has acceptance examples | a word-count tool |
| **Kind** (of scaffold) | The template `apps_scaffold` starts a bundle from: `tool`, `app`, `ui`, `mcp`, `mcp-server`, `mode`. It says how the bundle is made, not what it is for | a connector starts from kind `tool` |
| **Kind** (of trial) | How `apps_trial` proves a bundle: `task`, `mode`, `app`, `boot` | a connector is proven by kind `task`, or `app` when it ships its own key form |
| **Entry** | The page beside a bundle in the library, or a template or pattern in the playbook: when to use it, what it needs, and the trial that proved it | `connectors/hubspot.md` |
| **Brief** | What Apps Agent found out about one outside service before the plan, each part with its source. Part of the plan | a connector's sign-in method and the page that says so |
| **Acceptance example** | An input and the result the user expects, agreed in the plan. Trials are held to them | "a 3-minute recording → a transcript with both speakers" |
| **Stand-in** | A small local server a trial uses in place of the real service. It lies beside the bundle, never in it | `connectors/hubspot.stand-in.mjs` |
| **Broken twin** (or broken copy) | A copy of a bundle broken on purpose, on which the same trial must fail: the proof that the trial can tell | a connector that never fetches the second page |
| **Fingerprint** | A hash of a bundle's files. A trial records it, and the gate installs only the folder that still has it | `9f2c…` (64 hex characters) |
| **Phase** and **stage** | A phase is a group of items in the checklist Apps Agent works through; a stage is a span of a finished run record (`discover`, `plan`, `build`) | |

Three words do double duty, and the context says which: **plugin** (any dsh package, or the role of a single one), **app** (a role, a scaffold kind and a trial kind) and **mode** (a scaffold kind and a trial kind; also what Apps Agent itself is).
