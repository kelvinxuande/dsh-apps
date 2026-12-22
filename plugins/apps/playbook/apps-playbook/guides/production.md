---
title: Production, tracing and monitoring
use_when: the user says an app or connector is going from their own trials to real use, or asks about monitoring, tracing or evaluating it
checked: 2026-12-03
dsh: '>=0.2.2-rc.3 <0.3.0'
sources:
  - "dsh's own package docs as shipped in dsh 0.2.2-rc.3: `@deepseek-ai/dsh-otel`, `@deepseek-ai/dsh-session-telemetry` and `@deepseek-ai/dsh-session-telemetry-otel` READMEs. Marked [dsh]."
  - "The decision of this plugin's maintainers. Marked [decided]."
---

Apps Agent connects nothing it builds to tracing or monitoring, and no part of this plugin sends a session anywhere. This guide says what to tell a user who asks, and what dsh itself has.

## Choose

1. The user asks for tracing, monitoring or evaluation of real use: say that Apps Agent does not set it up, and point them to the records under *Fallback*. Do not build it.
2. Otherwise: do not raise it.

## Do

### What Apps Agent does [decided]

- Finish the build as the checklist says: verdict recorded, entry written, the user told what to commit to the library. That is all "production" means in Apps Agent.

### What is known about dsh [dsh]

- dsh has a session-telemetry seam (`ctx.sessionTelemetry`). It takes exactly one backend plugin; a second one fails to load.
- A backend receives every session event: model messages and attempts, tool calls and results, turn ends and errors. Capture is `live` (as events are appended) or `on-demand` (a stored prefix when the backend asks).
- Every outbound record passes a redaction step (the `sessionTelemetry/record` waterfall) before the backend sees it. dsh ships no redaction rules: with none mounted, records leave as captured.
- dsh's own backend, `@deepseek-ai/dsh-session-telemetry-otel`, sends OTLP **logs**, and only after the user gives feedback.

## Don't

- Don't build a telemetry backend or a tracing connector as a workaround when asked for tracing: the backend place is single, and a wrong backend would send whole sessions out with no redaction.
- Don't enable dsh's own telemetry rows to get tracing. They upload to dsh's collector, not to anything of the user's.

## Fallback

The session log dsh keeps for every session is the record of what happened, and `apps_trial`'s evidence is the record of what was proven. Point the user to those.

## Prove it

Nothing to prove: this guide describes no build.
