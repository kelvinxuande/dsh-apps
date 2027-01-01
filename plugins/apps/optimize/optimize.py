"""Prompt tuning for Apps Agent with GEPA, scored by real benchmark runs.

GEPA rewrites chosen texts of ../prompts.yml (the persona and the apps_* tool
descriptions). Each candidate is scored by running the benchmark (bench/bench.mjs)
in Apps Agent: a fresh throwaway dsh home per task, the profile's model building the
plugin from a one-line request, and the hidden check deciding pass or fail.

Tasks come from bench/tasks.yml, bench/tasks-tool-genesis.yml and bench/tasks-spec.yml (bench.mjs's
`--suite all`), by their `split`:
- train: GEPA runs these and reads the feedback of the runs that failed (what was
  installed, what the hidden check saw, the agent's last message, which tools it
  leaned on) to propose a better text;
- val: GEPA picks among its candidates on these; afterwards the seed and the best
  candidate are each run again on them (--repeat-val), and that comparison decides;
- test: only with --test, the seed and the best candidate once more each, for the final
  number. Use it once per tuning round; a test result never feeds back into a choice.

Scoring puts pass rate first, then tokens, then prompt length (score_of): a pass scores
0.8 to 1 and a fail at most 0.2. Growing the texts costs up to 0.1, so a longer rule list has to
win passes. The val gate (verdict) wants more passes over --repeat-val runs per task, or the same
passes with at least 10% fewer tokens.

Build with the fast model and reflect with the strong one, e.g.
    uv run optimize.py --model <provider>/<model id> --reflection-model <model id>

It never edits prompts.yml: the result is a suggestion in
benchmarks/plugins/apps/tuning/<stamp>/ (best.yml, suggested.diff, report.json,
candidates/, and bench/<candidate>/ with every agent run fully logged) for you to read,
try with `npm run bench -- --prompts <that folder>/best.yml`, and commit yourself.

    uv run optimize.py --budget 24
    uv run optimize.py --key persona.suffix --budget 24
    uv run optimize.py --budget 16 --parallel 4 --reflection-model <model id>
    uv run optimize.py --dry-run          # check the plumbing with stand-in scores, no model calls

Options:
    --key <dotted.key>       a prompts.yml text to rewrite (repeat; default persona.suffix, the two steps' rules and the six tool descriptions)
    --budget <n>             most task runs on the train side (each is one full agent run, a few minutes)
    --parallel <n>           task runs at once (default 3)
    --minibatch <n>          tasks per reflection step (default 3)
    --repeat-val <n>         val runs per task for the seed and the best candidate (default 3: runs are noisy)
    --train-tasks <ids>      only these train tasks (comma-separated), e.g. the ones that still fail
    --test                   also run the seed and the best candidate on the test split (the final measurement)
    --reflection-model <id>  model that proposes rewrites (default: a "pro" model in the profile's route, else the default model)
    --model <provider/id>    model that builds the plugins (default: the profile's default model)
    --check-model <provider/id>  model for the hidden checks' trials and Cascaded tool mapping
                             (bench.mjs --check-model, e.g. anthropic/claude-opus-5-5)

The bench runs it starts find their keys as bench.mjs does (bench/README.md). The reflection model's key
comes from dsh's own credential store (~/.dsh/.credentials.yaml refs) or the environment. Runs are written only under the
repository's benchmarks/plugins/apps/tuning/ (RUNS below; there is no option to change it).
"""
from __future__ import annotations

import argparse
import datetime as dt
import difflib
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import urllib.request
from pathlib import Path
from typing import Any

import yaml

PLUGIN = Path(__file__).resolve().parent.parent
PROMPTS = PLUGIN / "prompts.yml"
TASKS = [PLUGIN / "bench" / "tasks.yml", PLUGIN / "bench" / "tasks-tool-genesis.yml", PLUGIN / "bench" / "tasks-spec.yml"]
BENCH = PLUGIN / "bench" / "bench.mjs"
# Tuning runs are kept with the benchmarks: every candidate's agent runs, fully logged, for replay and later tuning.
RUNS = PLUGIN.parent.parent / "benchmarks" / "plugins" / "apps" / "tuning"
DEFAULT_KEYS = ["persona.suffix", "steps.build", "steps.handover", "tools.apps_scaffold.description", "tools.apps_check.description", "tools.apps_trial.description", "tools.apps_verdict.description", "tools.apps_plan.description", "tools.apps_library.description"]
PLACEHOLDER = re.compile(r"\{\{\s*([\w.]+)\s*\}\}")
OBJECTIVE = (
    "These are instructions for an AI agent that builds plugins for an agent harness (DeepSeek Harness), "
    "running on a fast, smaller model. A run passes when the plugin it installs really works, checked by a "
    "hidden test. Improve the instructions so the agent passes more runs, then so it uses fewer tokens: fix "
    "what the feedback shows went wrong with a rule that holds for any plugin request, never one about a "
    "particular task, tool or domain in the feedback (other requests are scored too). Keep what works. "
    "Longer instructions score lower, so add as few words as the fix needs, and cut words that do not help. "
    "Keep any {{placeholders}} exactly as they are."
)


# ── prompts.yml ─────────────────────────────────────────────────────────────

def load_prompts() -> dict:
    return yaml.safe_load(PROMPTS.read_text(encoding="utf8"))


def get_text(tree: dict, key: str) -> str:
    node: Any = tree
    for part in key.split("."):
        node = node[part]
    if not isinstance(node, str):
        raise SystemExit(f"{key} is not a text in prompts.yml")
    return node


def with_texts(tree: dict, candidate: dict[str, str]) -> dict:
    out = json.loads(json.dumps(tree))
    for key, text in candidate.items():
        node = out
        *parents, last = key.split(".")
        for part in parents:
            node = node[part]
        node[last] = text
    return out


def placeholder_problem(seed: dict[str, str], candidate: dict[str, str]) -> str:
    for key, text in candidate.items():
        if set(PLACEHOLDER.findall(text)) != set(PLACEHOLDER.findall(seed[key])):
            return f"{key} changed its {{{{placeholders}}}}"
    return ""


def dump(tree: dict) -> str:
    def literal(dumper, data):
        return dumper.represent_scalar("tag:yaml.org,2002:str", data, style="|" if "\n" in data or len(data) > 80 else None)

    yaml.add_representer(str, literal, Dumper=yaml.SafeDumper)
    return yaml.safe_dump(tree, allow_unicode=True, sort_keys=False, width=10_000)


# ── tasks and scores ────────────────────────────────────────────────────────

def tasks(split: str) -> list[dict]:
    # BaseLoader keeps every value a string: YAML 1.1 would read the spec tests' dates as dates,
    # and fails on the ones that are invalid on purpose (2026-02-29).
    rows = [t for f in TASKS for t in yaml.load(f.read_text(encoding="utf8"), Loader=yaml.BaseLoader)]
    return [{"id": t["id"], "level": t.get("level"), "prompt": t["prompt"]} for t in rows if t.get("split", "train") == split]


# Pass rate first, then tokens, then prompt length: a pass scores 0.8 to 1, a fail at most 0.2.
TOKENS_FREE, TOKENS_SPAN = 60_000, 600_000  # tokens up to TOKENS_FREE cost nothing; the 0.1 penalty is full at FREE + SPAN


def total_of(result: dict) -> int | None:
    return (result.get("tokens") or {}).get("total")


def mean_tokens(rows: list[dict]) -> float | None:
    """The mean over the runs whose total is known."""
    return mean([t for r in rows if (t := total_of(r)) is not None])


def score_of(result: dict, length_ratio: float = 1.0) -> float:
    """A pass: 1, minus up to 0.1 for tokens and up to 0.1 for growing the prompts.
    A fail: up to 0.2 for the share of hidden unit tests that passed, so a near miss
    ranks above a run that built nothing. length_ratio is the candidate's length over the seed's.
    A pass whose total is unknown gets no credit for its tokens."""
    length = min(0.1, max(0.0, length_ratio - 1.0) * 0.5)
    if not result.get("pass"):
        check = result.get("check") or {}
        part = check.get("passRate") if isinstance(check.get("passRate"), (int, float)) else 0.0
        return round(max(0.0, 0.2 * part - length), 3)
    tokens = total_of(result)
    spent = 0.1 if tokens is None else min(0.1, max(0, tokens - TOKENS_FREE) / TOKENS_SPAN * 0.1)
    return round(1.0 - spent - length, 3)


def length_ratio(seed: dict[str, str], candidate: dict[str, str]) -> float:
    return sum(len(v) for v in candidate.values()) / max(1, sum(len(v) for v in seed.values()))


def feedback_of(result: dict) -> str:
    lines = [f"{'PASS' if result.get('pass') else 'FAIL'} in {result.get('totalMinutes')} min, {result.get('toolCalls')} tool calls, {result.get('tokens', {}).get('total')} tokens."]
    if result.get("error"):
        lines.append(f"The run errored: {result['error'][:400]}")
    lines.append(f"Installed bundles: {result.get('installed') or 'none'}.")
    if result.get("falseClaim"):
        lines.append("FALSE CLAIM: the agent installed a plugin and said it worked, but the hidden check failed.")
    if result.get("nudges"):
        lines.append(f"The agent stopped before installing and had to be told to continue {result['nudges']} time(s).")
    if result.get("answeredQuestions"):
        lines.append(f"The agent asked the user {result['answeredQuestions']} question(s) despite being told to work on its own.")
    check = result.get("check") or {}
    lines.append(f"Hidden check: {json.dumps({k: v for k, v in check.items() if k != 'pass'}, ensure_ascii=False)[:900]}")
    tools = result.get("tools") or {}
    if tools:
        lines.append("Tool calls: " + ", ".join(f"{k}×{v}" for k, v in sorted(tools.items(), key=lambda kv: -kv[1])))
    if result.get("lastMessage"):
        lines.append(f"Agent's last message: {result['lastMessage'][:900]}")
    return "\n".join(lines)


def run_bench(task_ids: list[str], prompts_file: str | None, args: argparse.Namespace, tag: str) -> list[dict]:
    """Run the benchmark in Apps Agent on some tasks; returns one result per task run."""
    if args.dry_run:
        return [{"task": t, "pass": hash((t, prompts_file)) % 3 != 0, "toolCalls": 40, "totalMinutes": 0, "tokens": {"total": 0}, "installed": [t], "check": {"why": "dry run"}} for t in task_ids]
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        out = f.name
    cmd = ["node", str(BENCH), "--suite", "all", "--modes", "apps", "--tasks", ",".join(task_ids), "--json", out, "--parallel", str(args.parallel), "--out", str(args.run_dir / "bench" / tag), "--no-ledger"]
    if prompts_file:
        cmd += ["--prompts", prompts_file]
    if args.model:
        cmd += ["--model", args.model]
    if args.check_model:
        cmd += ["--check-model", args.check_model]
    log = args.run_dir / f"bench-{tag}.log"
    with log.open("w", encoding="utf8") as f:
        subprocess.run(cmd, cwd=PLUGIN, stdout=f, stderr=subprocess.STDOUT, check=False)
    try:
        results = json.loads(Path(out).read_text(encoding="utf8"))
    except (OSError, json.JSONDecodeError):
        results = []
    got = {r["task"] for r in results}
    results += [{"task": t, "pass": False, "error": f"no result (see {log.name})"} for t in task_ids if t not in got]
    return results


# ── GEPA adapter ────────────────────────────────────────────────────────────

class BenchAdapter:
    """A batch is a list of tasks; a candidate is {prompts.yml key: text}."""

    propose_new_texts = None

    def __init__(self, seed: dict[str, str], args: argparse.Namespace):
        self.seed, self.args = seed, args
        self.tree = load_prompts()
        self.count = 0
        self.lock = threading.Lock()

    def prompts_file(self, candidate: dict[str, str]) -> str:
        with self.lock:
            self.count += 1
            n = self.count
        path = self.args.run_dir / "candidates" / f"{n}.yml"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(dump(with_texts(self.tree, candidate)), encoding="utf8")
        return str(path)

    def evaluate(self, batch, candidate, capture_traces=False):
        from gepa import EvaluationBatch

        problem = placeholder_problem(self.seed, candidate)
        if problem:
            results = [{"task": t["id"], "pass": False, "error": f"not scored: {problem}"} for t in batch]
        else:
            path = self.prompts_file(candidate)
            results = run_bench([t["id"] for t in batch], path, self.args, Path(path).stem)
        by_task = {r["task"]: r for r in results}
        ordered = [by_task.get(t["id"], {"task": t["id"], "pass": False}) for t in batch]
        return EvaluationBatch(
            outputs=[r.get("lastMessage", "") for r in ordered],
            scores=[score_of(r, length_ratio(self.seed, candidate)) for r in ordered],
            trajectories=[{"task": t, "result": r} for t, r in zip(batch, ordered)] if capture_traces else None,
        )

    def make_reflective_dataset(self, candidate, eval_batch, components_to_update):
        records = [{
            "Inputs": {"user request": t["task"]["prompt"], "difficulty": t["task"]["level"]},
            "Generated Outputs": (t["result"].get("lastMessage") or "(no final message)")[:3000],
            "Feedback": feedback_of(t["result"]),
        } for t in eval_batch.trajectories or []]
        return {key: records for key in components_to_update}


# ── models and keys ─────────────────────────────────────────────────────────

def dsh_home() -> Path:
    return Path(os.environ.get("DSH_HOME", Path.home() / ".dsh"))


def profile_rows() -> list[dict]:
    path = dsh_home() / "profiles" / os.environ.get("DSH_PROFILE", "desktop") / "cordis.patch.yml"

    class Loader(yaml.SafeLoader):
        pass

    Loader.add_constructor("tag:yaml.org,2002:js", lambda loader, node: {"__jsExpr": loader.construct_scalar(node)})
    return yaml.load(path.read_text(encoding="utf8"), Loader=Loader) or []


def key_value(name: str) -> str:
    text = (dsh_home() / ".credentials.yaml").read_text(encoding="utf8") if (dsh_home() / ".credentials.yaml").exists() else ""
    refs = text.split("\nrefs:", 1)[1] if "\nrefs:" in text else ""
    m = re.search(rf"^\s+['\"]?{re.escape(name)}['\"]?:\s*['\"]?([^'\"\n]+)", refs, re.M)
    return (m.group(1).strip() if m else "") or os.environ.get(name, "")


def reflection_route(choice: str | None) -> tuple[str, str, str]:
    """(base URL, API key, model id) for the reflection model, from the profile's pi-ai routes."""
    rows = profile_rows()
    default = next((r.get("config", {}) for r in rows if isinstance(r, dict) and r.get("id") == "agent-default-model"), {})
    providers = next((r.get("config", {}).get("providers", {}) for r in rows if isinstance(r, dict) and r.get("id") == "llm-pi-ai"), {})
    provider = providers.get(default.get("provider")) or next(iter(providers.values()), {})
    models = provider.get("models", [])
    model = choice or next((m["id"] for m in models if "pro" in str(m.get("name", "")).lower()), None) or default.get("model")
    return provider.get("baseURL", ""), key_value(provider.get("apiKeyEnv", "")), model


class RouteLM:
    """GEPA's reflection model: one chat call to the profile's OpenAI-compatible route."""

    def __init__(self, base: str, key: str, model: str):
        self.base, self.key, self.model = base.rstrip("/"), key, model
        self.calls = 0

    def __call__(self, prompt):
        messages = prompt if isinstance(prompt, list) else [{"role": "user", "content": prompt}]
        body = json.dumps({"model": self.model, "messages": [{"role": "system", "content": OBJECTIVE}, *messages], "max_tokens": 16_000}).encode()
        request = urllib.request.Request(f"{self.base}/chat/completions", data=body, headers={"content-type": "application/json", "authorization": f"Bearer {self.key}"})
        with urllib.request.urlopen(request, timeout=900) as response:
            self.calls += 1
            return json.loads(response.read())["choices"][0]["message"]["content"]


class StandInLM:
    calls = 0

    def __call__(self, prompt):
        self.calls += 1
        text = prompt if isinstance(prompt, str) else prompt[-1]["content"]
        current = re.search(r"```\n?(.*?)\n?```", text, re.S)
        return f"```\n{(current.group(1) if current else '').strip()}\nKeep tool calls few.\n```"


class FileLogger:
    def __init__(self, path: Path):
        self.path = path

    def log(self, message: str) -> None:
        with self.path.open("a", encoding="utf8") as f:
            f.write(f"{message}\n")


# ── main ────────────────────────────────────────────────────────────────────

def mean(xs: list[float]) -> float | None:
    return round(sum(xs) / len(xs), 3) if xs else None


def verdict(seed_runs: list[dict], best_runs: list[dict], changed: dict) -> str:
    """The val gate: more passes wins; at equal passes, at least 10% fewer mean tokens over the passing runs,
    when each of those has a total."""
    if not changed:
        return "keep the current prompts"
    passes = lambda rows: sum(bool(r.get("pass")) for r in rows)
    passing = lambda rows: [r for r in rows if r.get("pass")]
    known = all(total_of(r) is not None for r in passing(seed_runs) + passing(best_runs))
    tokens = lambda rows: (mean_tokens(passing(rows)) if known else None) or 0
    if passes(best_runs) > passes(seed_runs):
        return "suggest"
    if passes(best_runs) == passes(seed_runs) and tokens(seed_runs) and tokens(best_runs) <= 0.9 * tokens(seed_runs):
        return "suggest (same passes, fewer tokens)"
    return "keep the current prompts"


def main() -> None:
    import gepa

    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--key", action="append")
    ap.add_argument("--budget", type=int, default=24)
    ap.add_argument("--parallel", type=int, default=3)
    ap.add_argument("--minibatch", type=int, default=3)
    ap.add_argument("--repeat-val", dest="repeat_val", type=int, default=3)
    ap.add_argument("--train-tasks")
    ap.add_argument("--test", action="store_true")
    ap.add_argument("--reflection-model")
    ap.add_argument("--model")
    ap.add_argument("--check-model")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    keys = args.key or DEFAULT_KEYS
    tree = load_prompts()
    seed = {k: get_text(tree, k) for k in keys}
    train, val, test = tasks("train"), tasks("val"), tasks("test")
    if args.train_tasks:
        wanted = args.train_tasks.split(",")
        unknown = [t for t in wanted if t not in {r["id"] for r in train}]
        if unknown:
            raise SystemExit(f"not train tasks: {', '.join(unknown)}")
        train = [t for t in train if t["id"] in wanted]
    args.run_dir = RUNS / dt.datetime.now().strftime("%Y-%m-%dT%H-%M-%S")
    args.run_dir.mkdir(parents=True, exist_ok=True)

    if args.dry_run:
        lm: Any = StandInLM()
    else:
        base, key, model = reflection_route(args.reflection_model)
        if not (base and key and model):
            raise SystemExit("no reflection route: the profile needs an llm-pi-ai provider with baseURL, apiKeyEnv (set in dsh) and a model")
        lm = RouteLM(base, key, model)
        print(f"reflection model: {model}", file=sys.stderr)

    print(f"rewriting {', '.join(keys)} on {len(train)} train tasks, {len(val)} val{f', {len(test)} test' if args.test else ''}; budget {args.budget} runs; {args.run_dir}", file=sys.stderr)
    adapter = BenchAdapter(seed, args)
    result = gepa.optimize(
        seed_candidate=seed, trainset=train, valset=val, adapter=adapter, reflection_lm=lm,
        reflection_minibatch_size=min(args.minibatch, len(train)), max_metric_calls=args.budget,
        run_dir=str(args.run_dir / "gepa"), seed=0, raise_on_exception=False, logger=FileLogger(args.run_dir / "gepa.log"),
    )
    best = result.best_candidate if isinstance(result.best_candidate, dict) else {keys[0]: result.best_candidate}
    changed = {k: v for k, v in best.items() if v != seed[k]}

    def split_scores(rows: list[dict], candidate: dict[str, str], tag: str, repeats: int) -> list[dict]:
        path = adapter.prompts_file(candidate)
        out: list[dict] = []
        for i in range(repeats):
            out += run_bench([t["id"] for t in rows], path, args, f"{tag}-{i + 1}")
        return out

    seed_val = split_scores(val, seed, "val-seed", args.repeat_val)
    best_val = split_scores(val, best, "val-best", args.repeat_val) if changed else seed_val
    seed_test = split_scores(test, seed, "test-seed", 1) if args.test else []
    best_test = (split_scores(test, best, "test-best", 1) if changed else seed_test) if args.test else []
    diff = "".join("".join(difflib.unified_diff(seed[k].splitlines(True), best[k].splitlines(True), f"{k} (now)", f"{k} (suggested)")) for k in changed)
    (args.run_dir / "best.yml").write_text(dump(with_texts(tree, best)), encoding="utf8")
    (args.run_dir / "suggested.diff").write_text(diff, encoding="utf8")
    report = {
        "keys": keys, "budget": args.budget, "dry_run": args.dry_run, "reflection_calls": lm.calls,
        "eval_runs": result.total_metric_calls, "candidates": len(result.candidates),
        "gepa_val": {"seed": result.val_aggregate_scores[0], "best": result.val_aggregate_scores[result.best_idx]},
        "val": {
            "seed": mean([score_of(r) for r in seed_val]), "best": mean([score_of(r, length_ratio(seed, best)) for r in best_val]),
            "seed_tokens": mean_tokens(seed_val),
            "best_tokens": mean_tokens(best_val),
            "seed_pass": f"{sum(bool(r.get('pass')) for r in seed_val)}/{len(seed_val)}",
            "best_pass": f"{sum(bool(r.get('pass')) for r in best_val)}/{len(best_val)}",
        },
        **({"test": {
            "seed": mean([score_of(r) for r in seed_test]), "best": mean([score_of(r) for r in best_test]),
            "seed_pass": f"{sum(bool(r.get('pass')) for r in seed_test)}/{len(seed_test)}",
            "best_pass": f"{sum(bool(r.get('pass')) for r in best_test)}/{len(best_test)}",
        }} if args.test else {}),
        "changed": sorted(changed),
        "length_ratio": round(length_ratio(seed, best), 3),
        "verdict": verdict(seed_val, best_val, changed),
    }
    (args.run_dir / "report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
