# Written-to-spec servers

More tasks in the Tool-Genesis suite's format (`../tool-genesis/README.md`), for the splits Tool-Genesis cannot fill: only 8 of its servers give reproducible outputs offline (the suite's *Which servers*), and train needs tasks with failures to learn from.

Each server in `servers/` is one module:

- `requirement`: written like a Tool-Genesis requirement (scope, then capabilities with their inputs). Unlike those, it states every convention the tests rely on: rounding, formats, the order checks run in, and which inputs are errors. A failure is then a real mistake, not a guess at an unstated habit of the reference.
- `tools`: the reference tool definitions. The Oracle task gives them to the agent, and the Cascaded task maps the agent's tools onto them.
- `impl`: the reference implementation. `build.mjs` runs it on each test's arguments, and its output (JSON, or `Error: <message>` when it throws) becomes the expected output.
- `tests`: the test arguments, a few per tool, written to hit each stated convention.
- `slug`: the server's name. Its tasks are `spec-<slug>` (Oracle) and `spec-<slug>-cascaded`, and its file is `servers/<slug>.mjs`.
- `level`: `easy`, `medium` or `hard`, for the Oracle task. The Cascaded task is always `hard`.
- `split`: `train`, `val` or `test`, for both tasks.
- `label`: the server's field (`Finance`, `Content Creation`), written to the task's `source.primary_label` as Tool-Genesis labels its servers.
- `edgePair()` (optional): returns two values, `[fg, bg]`, that replace the placeholders `__EDGE_FG__` and `__EDGE_BG__` in test arguments. It is for a test input that must be computed rather than written by hand (color-tools finds a color on white whose contrast ratio rounds to 4.50 but is below 4.5).
- `standard` and `createImpl()` are described below.

`node bench/spec/build.mjs` writes `bench/tasks-spec.yml` (`--suite spec`, and part of `--suite all`) and prints each task's split, tools and tests; toml-decode's reference needs `python3` 3.11 or later (`tomllib`). The check, the scoring and the 80% threshold are the Tool-Genesis suite's. `test/tool-genesis.test.mjs` checks three things:
- every reference output passes against itself;
- the recorded tests in `tasks-spec.yml` are the ones the servers give now;
- a tool that gets a stated convention wrong fails the test written for it.

| Server | Split | Rules come from | State |
|---|---|---|---|
| business-calendar | train | the request | |
| color-tools | train | the request | |
| cron-schedule | train | a standard | |
| day-count | train | a standard | |
| geo-calc | train | the request | |
| iso-week-dates | train | a standard | |
| jsonpath-query | train | a standard | |
| ledger | train | the request | yes |
| order-fulfilment | train | the request | yes |
| rrule-expand | train | a standard | |
| semver-precedence | train | a standard | |
| subscription-billing | train | the request | yes |
| tz-convert | train | a standard | |
| us-federal-holidays | train | a standard | |
| check-digits | val | the request | |
| csv-query | val | the request | |
| uri-resolve | val | a standard | |
| base-encoding | test | a standard | |
| date-arith | test | the request | |
| easter-dates | test | a standard | |
| library-loans | test | the request | yes |
| money-allocate | test | the request | |
| room-booking | test | the request | yes |
| toml-decode | test | a standard | |

A server's module is the one statement of its conventions and of what its tests check, and this file repeats none of it: a test-split server is only counted, so nobody working on Apps Agent has a reason to open its module.

**Written-to-standard servers** (`standard = true`). The servers written to spec state every rule, which makes them easier than a real request. These name a public standard and do not restate its rules, as a real request would. Their expected outputs come from the standard: the reference implements it, and uri-resolve's is checked against every example in RFC 3986 section 5.4 (`test/tool-genesis.test.mjs`).

**Servers with state** export `createImpl()` instead of a fixed `impl`, so each build or test pass starts from a fresh reference, as the check replays its tests in order on one running server.

The value check cannot grade every rule a requirement states. It compares answer values, so it does not tell an empty string from null (uri-resolve's empty query), or a number's formatting (ledger's JPY balance without decimals). It also leaves out values that only repeat the arguments, so a correct answer equal to its input cannot be graded (`http:g` resolves to `http:g`).
