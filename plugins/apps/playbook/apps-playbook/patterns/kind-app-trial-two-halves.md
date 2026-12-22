---
title: A kind app trial's screen and its task are two halves with separate state
use_when: a kind app trial passes its screen steps but the task answers "No API key is saved", or the model calls another bundle's tool for the same job
status: proposed
dsh: '>=0.2.2-rc.3 <0.3.0'
checked: 2026-12-05
---

Proposed: from the BytePlus transcription build's own trials on 2026-12-05 (session
`session-be75fbc4-1ac3-4a43-8e0f-a5f65aebf043`; trials 2 and 3 on fingerprint `e0f7bab996c20138`,
trials 13 and 14 on `0a0cb91e008569ed`). No broken twin was made, so this is not `proven`.

A kind `app` trial does two things in one run: it drives the real page in a browser, then runs a
task in a session. They look like one run and do not share their state.

## Do

- Give the task its own credential in `settings` (`{apiKey: <any text>}` for a trial) even when the
  screen steps also save one. The form writes into the browser profile's credential store, and the
  task runs in a session whose store is another one, so the tool answers "No API key is saved"
  just after the screen saved it. [session: trials 2 and 3]
- Keep the screen steps that save the key when the bundle ships the form: `plugin_manager` asks for
  one passing kind `app` trial for a bundle with a credential form, and only those steps prove the
  form saves. [apps-agent]
- Name the bundle's own tool in the trial's task when an installed connector offers a tool for the
  same job. With `with` installing the connector, the model sees both `transcribe_recording` (the
  app's) and `transcribe_audio_file` (the connector's), picks the connector's, and `expect_tool`
  fails on a bundle that works. [session: trial 13, passed in trial 14 once the task named the tool]

## Don't

- Don't read "the screen saved a key" as "the task can transcribe": the two halves do not share the
  store, and nothing in the result says which one failed until the tool error is read.
- Don't drop the connector's tool from the trial to make `expect_tool` pass. The app's tool is what
  the task must reach, and the connector's tool is a real one that another user may rely on. [apps-agent]

## Fallback

- A bundle with no credential form needs none of this: give the task whatever state it needs
  through `work_files` and `settings`, and say in the build's entry that the two halves share
  nothing.

## Prove it

- A credential connector (`apps_scaffold` kind `tool` with `credential: true`) installed in a kind
  `app` trial: screen `[click Plugins, click <title>, type <test key> into "API key", click Save key,
  expect "An API key is saved"]`, a task that calls the tool, and `settings` holding an `apiKey`:
  the trial passes.
- Twin: the same folder and the same trial with `apiKey` taken out of `settings`; the screen steps
  must still pass and the task must fail on "No API key is saved". That failure is the lesson.
- For the tool half: the same app trial with a task that does not name the app's tool must fail
  `expect_tool` (the model reaches for the connector's tool), and pass once the task names it.
