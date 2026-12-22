# Tool-Genesis suite

A second benchmark suite (`npm run bench -- --suite tool-genesis`), built from a public tool-creation benchmark so that its scores are comparable with those the Tool-Genesis paper reports. It does not replace the core tasks.

**Source.** [Tool-Genesis: A Task-Driven Tool Creation Benchmark for Self-Evolving Language Agent](https://arxiv.org/abs/2603.05578) (2026), whose data is [Tool-Genesis/Tool-Genesis](https://github.com/Tool-Genesis/Tool-Genesis) `data/tool_genesis_v3.json`, used at commit `ee7374a`. Its code and data are Apache-2.0; the license is in `LICENSE` here. Tool-Genesis has 86 MCP servers, each with a requirement, tool definitions and unit tests recorded from the real server.

It was chosen because it matches Apps Agent's job: build working tools from a written requirement, judged by held-out unit tests.

## What is kept from Tool-Genesis, and what differs

| | Tool-Genesis | This suite |
|---|---|---|
| Servers | 86 | 8 of the 24 that need no external API and run locally (sandbox L0/L1): the stateless ones whose recorded answers are reproducible (see below) |
| Setting | Direct and Code-Agent; Oracle (schema given) and Cascaded | Both, one task each: Oracle (`tg-<server>`) gets the requirement plus the tool definitions; Cascaded (`tg-<server>-cascaded`) gets the requirement only and designs the tools |
| Output | An MCP server | A dsh plugin registering the same tools |
| Unit tests | All recorded calls | Up to 8 distinct calls per tool; calls whose answer depends on the clock are dropped (servers whose answers depend on chance are left out whole), as are calls whose arguments are not an object |
| Running a test | An MCP client calls the server | `check.mjs`, through `lib/units.js`, calls the installed tool through dsh's tool service, with no model, so dsh validates arguments and output as for a model's call |
| Cascaded matching | Normalised names, then embedding similarity with optimal assignment over a threshold; arguments the same way; unmatched arguments dropped | A model maps the agent's tools and arguments onto the reference (`model-map.mjs`, `--map-model`; without it the bench uses the check model when that is Anthropic's, else word overlap, while `recheck.mjs` maps with a model unless `MAP_MODEL=words`; answers are cached beside the runs, outside git). If that call fails, the fallback is normalised names, then word overlap of names, descriptions and argument names, greedy assignment over a threshold (Tool-Genesis's own fallback); unmatched arguments paired in schema order when their types agree; unmatched arguments dropped. Tests of a reference tool nothing matched count as failed (Tool-Genesis skips them) |
| Scores | L1 compliance and execution, L2 schema F1, L3 UT_hard and UT_soft, L4 downstream success rate (a proxy agent, LLM-judged) | UT_hard and the key-path half of UT_soft ("struct F1"), ported from their `l2_semantic_correctness.py`; plus a stricter **values** check that decides pass. L4 is not run. |

**The values check** (`score.mjs`). Each answer value in the reference output (numbers and short strings) must appear in the tool's output, leaving out values that only echo the arguments. Numbers match to the reference's precision or 5 significant digits, since references round their constants (cooking-units-converter uses 28.3495 g per ounce); a whole number of 7 to 14 digits must match exactly, or a wrong ISBN check digit would pass. One token of letters and digits (`#bf0040`, `080442957X`) is compared as text, and a string is also searched for unescaped in the result's strings. An expected error must be an error: a thrown error, an error message in a field, a result shaped like a failure (`ok: false`, `success: false`, a non-empty `error` string), or a bare `{code, message}` with a string code. Key names and wording don't count, since the agent was never told them. A task passes when the bundle loads, every listed tool is registered, and at least 80% of its tests pass. Every reference output passes against itself (`test/tool-genesis.test.mjs`).

**Rebuild:** `node bench/tool-genesis/build.mjs <tool_genesis_v3.json>` writes `bench/tasks-tool-genesis.yml` and records the data file's sha256 in its header. The task file is generated: change `build.mjs` and rebuild rather than editing it.

| Server | Level (Oracle / Cascaded) | Split | Tools | Tests |
|---|---|---|---|---|
| math-operations-server | easy / medium | train | 2 | 16 |
| myfirstmcp | easy / medium | train | 2 | 16 |
| calculator-service | easy / medium | train | 1 | 8 |
| advanced-calculator-server | hard / hard | train | 17 | 136 |
| cooking-units-converter | medium / hard | train | 3 | 24 |
| time-mcp-server | medium / hard | val | 6 (2 tested) | 10 |
| bazi-calculator | hard / hard | test | 5 (3 tested) | 18 |
| calculate-server | hard / hard | test | 1 | 8 |

**Which servers.** Of the 24 local servers, the rest are left out because their recorded answers cannot be reproduced: they read the clock or chance (datetime-context-provider, pymcp), call an online service anyway (ygo-chinese-card-database, n8n-workflow-builder), or are stateful (drawing-tool, memory-bank, think-tool and others). Tool-Genesis restarts a stateful server before each test, but its answers were recorded mid-session (`thoughtHistoryLength: 5`, round IDs), and its own lenient score tolerates that; the values check here cannot.

**Split.** By whole server, both settings together, for prompt tuning (`optimize/`), with the rule for each split in [`bench/README.md`](../README.md). Tool-Genesis's own `split_tasks.py` splits within each server (its examples and unit tests 70/30), which would put the same requirement on both sides, so it is not used. More servers in this format are in `bench/spec/`.

**Leaks.** These tasks are public, so the leak audit also flags any tool call that names Tool-Genesis, and any tool result that shows recorded unit-test output.
