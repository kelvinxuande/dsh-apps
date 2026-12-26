# The playbook's entry format

How an entry is written, and the rules for changing the playbook; the rest of the playbook is in `SKILL.md`.

## Frontmatter

Every entry, here and in the library, starts with this frontmatter:

```yaml
---
title: WhatsApp Cloud API
use_when: the app sends or receives WhatsApp messages   # the same words as its index row
status: proposed             # proposed | proven | stale | retired
evidence:                    # required for proven; one item per trial, each with its own twin
  - session: <session id>    # from the trial's `evidence:` line: .../runs/<session id>/trials/<n>
    trial: <n>               # the trial that passed
    fingerprint: <hex>       # the whole of its `bundle fingerprint:` line, never cut short
    twin:                    # the same trial on the broken copy (`SKILL.md`, *Broken twin*); in its place, `broken_copy: host` when that trial's result says it failed on a copy the host broke
      trial: <n>             # run after the passing trial, so its number is higher
      fingerprint: <hex>
      broke: the second page is never fetched
      failed_on: "expected text in the tool's result or the answer: NO"
proven_against: stand-in     # a proven connector: stand-in | real (real only when a passing trial called the service itself)
dsh: '>=0.2.2-rc.3 <0.3.0'   # the dsh versions it was checked on: a range, or one version
checked: 2026-11-30
target: baseline-widely      # every template, and an app with a screen (`SKILL.md`, *Browser target*)
---
```

The frontmatter is YAML: a value that holds ": " (`Ask HN: Who is hiring?`) or starts with a quote goes in quotes as a whole, or the entry does not parse, and `apps_library` and the install gate then read nothing in it.

- `proposed`: written from research, a plan or a trial without a broken twin. Say which in the body, and name the source. The `proposed` entry `apps_plan` makes for an agreed brief has the running dsh's version alone as its `dsh` (`dsh: "0.2.2-rc.3"`), which means that version only. Write the range at hand over.
- `proven`: `evidence` holds a passing `apps_trial` and its broken twin (or `broken_copy: host`, which the run record must bear out). A connector's entry also says what answered that trial, in `proven_against`: `real` only when a passing trial of the folder as it is called the service itself (`real`), else `stand-in`; the run record is checked, and `apps_library` shows which. The fingerprint must be the folder's as it is when you write the entry: a file changed or added after that trial makes the bundle unusable as it is, and `apps_plan` (no arguments) then shows the entry as not in order. Trial it again, or record it `proposed`. Write the session id and trial numbers, not the folder path: Apps Agent refuses any call that names its run-records folder. A boot trial shows only that a bundle loads, so an entry about what a screen does needs a kind `app` trial and its twin. Each `evidence` item carries its own `twin`: a passing trial that has none is named under `## Prove it`, not in `evidence`. The hand-over item of `apps_plan` reads the session's record and says when an item does not hold: no such trial, another fingerprint, or a twin that does not count (below). A template or a pattern has no folder of its own, so its `evidence` is that of the bundle whose trials showed it.
- `stale`: it was proven on a dsh version outside the range now running. Trial it again before relying on it. No tool writes this status: `apps_library` and the install gate go by the `dsh` range itself, so write `stale` when you find such an entry.
- `retired`: wrong or replaced. Say why and what replaces it.

## Body

The body, under these headings, in this order. Write rules, not an essay: short imperatives, each with its reason when the reason is not obvious. An app's entry gives the user's verdict, and each problem they reported, in its opening lines above `## Plan`.

| Heading | Holds |
|---|---|
| `## Brief` | Connectors only: the brief the user agreed to, between two marker lines. `apps_plan` writes it when the user agrees to the plan (under the frontmatter, or below the opening lines of an entry it makes) and replaces it when the plan changes; leave it where it stands |
| `## Plan` | Templates and apps only, and required there: the plan in `apps_plan`'s form. `Summary:` one line; `Bundles:` a list of `name: role` (add `reused` for a connector not rebuilt); `Needs:` a list, naming settings and never values; `Examples:` a list of `input → expect`. In a template, write the general shape rather than one customer's values |
| `## Choose` | Only when there is more than one way: numbered rules. The reader takes the first that matches, so put the most specific first and make the last one a default |
| `## Do` | What works |
| `## Don't` | What goes wrong, and what it looked like when it did |
| `## Fallback` | What to do when a part is missing: the service is out of reach, a key is absent, a feature is not in the browser target. `None` is an answer |
| `## Prove it` | The trial that shows it works (its kind, task, `expect_tool` and `expect_text`, and for a screen its `screen` steps), the stand-in it needs, and the broken twin to use |

## Rules for changing the playbook

- Add or update an entry when a build ends: what it proved, and what went wrong on the way. Record the user's verdict with `apps_verdict` first.
- One subject per file. Update the existing entry rather than adding a second one, and retire an entry that turns out to be wrong rather than leaving it.
- An entry is `proven` only with a passing trial and its broken twin in `evidence`. Never mark an entry proven from a trial that failed, from a trial of a different fingerprint, or from what the model said.
- Never write secrets (tokens, keys, signing secrets, even test ones), customer content, or anyone's personal details. Name a setting, never its value.
- Never write anything from a benchmark's test split, or from a service or check the benchmark keeps hidden.
- In an entry, text adapted from outside (a service's docs, Google's Modern Web Guidance) is `proposed`, with a link to the source. Write it in your own words; if any is copied, keep its licence and notice in the entry.
- Keep entries short and specific: what to do, why, and the evidence. Leave out what `apps_check` and `apps_trial` already enforce.
- After adding, retiring or renaming an entry here, update the index in `SKILL.md`. The library needs no index: `apps_library` reads the entries.
- In this plugin, write inside this skill's own folder only: no loose `.md` files beside it, and no files outside the folders `SKILL.md` lists. A bundle's entry goes in the library, never here.
