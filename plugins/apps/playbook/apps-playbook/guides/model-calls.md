---
title: Calling the Harness's model from a plugin
use_when: a bundle's own code asks the Harness's model something (the `llm` service), above all about a photo
checked: 2026-12-05
dsh: '>=0.2.2-rc.3 <0.3.0'
sources:
  - "dsh's own source, as shipped in 0.2.2-rc.3: `@deepseek-ai/dsh-attachment/src/types.ts` (`SaveImageAttachment`, `ImageAttachmentRef`) and `@deepseek-ai/dsh-llm/src/types.ts` (`ImageBlock`, `GenerateOptions`, `StreamChunk`). Marked [dsh]."
  - "A probe by the maintainers: one tool in a trial sending a photo to a model that declares image input, every chunk recorded. Marked [probe]."
  - "Live Apps Agent sessions building a panel that finds heads in a photo. Marked [session]."
  - "The decision of this plugin's maintainers. Marked [decided]."
---

A plugin can ask the Harness's own model a question, with a photo in it, through two services. The call below is the whole of it, as it runs. [probe]

## Choose

1. The agent itself can do the job in a conversation (the user asks, the agent looks at the photo with `read_image` and answers): no plugin calls the model; a skill is enough.
2. Code must have the answer (a screen shows it, code draws on it, a number is stored): call `llm` from the plugin, as under *Do*.
3. The Harness has no model that takes the input: `SKILL.md`, *Find out first whether the Harness's model takes the input*.

## Do

### The call

```js
export const inject = ['tools', 'llm', 'attachments']

async function askAboutImage(ctx, bytes, mediaType, name, question) {
  const selection = ctx.get('agentDefaultModel')?.currentSelection?.()
  if (!selection) throw new Error('No model is selected in the Harness.')
  const ref = await ctx.attachments.saveImage({ data: new Uint8Array(bytes), mediaType, name })
  let text = ''
  let finish
  for await (const chunk of ctx.llm.stream({
    provider: selection.provider,
    model: selection.model,
    system: 'You answer with JSON only.',
    messages: [{ role: 'user', content: [{ type: 'text', text: question }, { type: 'image', attachment: ref }] }],
  })) {
    if (chunk.type === 'text-delta') text += chunk.text
    else if (chunk.type === 'finish') finish = chunk.reason
  }
  if (finish?.kind !== 'stop') throw new Error(`The model stopped early (${finish?.kind ?? 'no finish'}).`)
  if (!text.trim()) throw new Error('The model gave no answer.')
  return { text, width: ref.width, height: ref.height }
}
```

- **`saveImage` takes `{ data, mediaType, name? }` and nothing else.** `data` is a `Uint8Array` of the file's bytes; `mediaType` is `image/png`, `image/jpeg`, `image/webp` or `image/gif`. It gives back a reference with `attachmentId`, `width`, `height` and `bytes`. The field is not `bytes`, `buffer` or `image`: any of those fails with "Cannot read properties of undefined (reading 'byteLength')". [dsh] [session]
- **The image goes into a user message as `{ type: 'image', attachment: ref }`**, with the reference exactly as `saveImage` returned it. A reference made by hand is refused ("Attachment reference is invalid"). [dsh] [session]
- **The model is the one the user has selected**: `ctx.get('agentDefaultModel').currentSelection()` gives `{ provider, model }`. Never write a provider or model name into the code. [probe]
- **Read the stream to its `finish` chunk and check `reason.kind`.** `text-delta` chunks carry the answer; `reasoning-delta` chunks carry the model's thinking and are not the answer. `stop` is a whole answer; `max-tokens`, `error` and `aborted` are not. [dsh] [probe]
- **Use the reference's `width` and `height` as the image's size.** dsh may scale a large photo down when it saves it, and the model sees the saved one, so its pixel positions are in that size. `originalDimensions` is present when it was scaled; scale the boxes back by that before drawing on the original. [dsh]

### When the answer is empty

Look at the finish chunk's `reason.kind` before changing anything else. [probe]

| What you see | Cause | Do |
|---|---|---|
| No text, `max-tokens` | The model thinks before it answers, and the thinking counts against `maxTokens`. With `maxTokens: 2000` it spent all of it thinking and wrote nothing | Leave `maxTokens` out |
| No text, `error` | The call failed; `reason.failure.message` says why | Show that message |
| "does not declare image input" | The model's route takes text only | `SKILL.md`, the rule named under *Choose* |
| Text that is not the JSON asked for | The model wrapped or explained it | `SKILL.md`, *Read the model's answer as text that may hold JSON* |

## Don't

- **Don't set `maxTokens` or `temperature`** on a call whose answer code must read: a cap low enough to end a thinking model's answer before its text leaves code with nothing to read. [probe]
- **Don't try field names in turn.** The shape is the one above. [session]
- **Don't go round `llm`** (a subagent, the agent loop, a model address in a setting) because a call came back empty. The call works; read its finish reason. [session]
- **Don't put a retry loop round an empty answer.** It hides the finish reason and triples the wait. [session]

## Fallback

- The model's boxes are loose or one is missing: that is the model's judgment, not a fault of the call. Show the count and the boxes as they came, and let the user try another model in the Harness's settings. [decided]

## Prove it

- One trial of the tool, given no `settings`, with a real photo as a work file (`work_files` with `file`), expecting only what code guarantees: a count is returned, every box lies inside the reference's `width` and `height`. [probe]
- One trial of the screen the same way: upload the photo, press the button, expect the count's label with `within: 180` (below). [decided]
- **When the screen and the tool both call the model, try them in separate trials,** each naming its own example; otherwise the app trial carries the `task` too, and two calls to the model in one trial can run past the screen's limit. `plugin_manager` counts an example shown by a task trial of the app, and still asks for one passing trial of the screen. [session]
- **Give the screen's `expect` step `within: 180`, and run it again once before changing code when it times out with no error shown.** The model's thinking time varies from call to call with no change to the code. [session]
- A photo with a known number of heads tells you whether the answer is right; the trial does not assert that number. [decided]
