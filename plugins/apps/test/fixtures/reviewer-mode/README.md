# Reviewer agent mode

Adds a **Reviewer** agent mode (preset) to DeepSeek Harness. Pick **Reviewer** as the mode for a new session and the agent reviews code with read-only eyes: it reads and searches the workspace, then reports findings with file and line references.

## Tools it has

| Tool | Purpose |
|---|---|
| `read` | Read a UTF-8 text file, with `offset` and `limit` for a line range |
| `read_image` | Read a PNG, JPEG, WebP or GIF when the routed model accepts images |
| `glob` | Find files by path pattern |
| `grep` | Search file contents by regular expression |
| `ask_user_question` | Ask the user when the review target is ambiguous |

## Tools it does not have

The mode composes no `write`, `edit`, `apply_patch`, `bash`, `pwsh`, terminal, job, subagent, workflow, or PTC tools. There is nothing to disable per call: the capability is absent from the session, so the agent cannot create or modify files, run shell commands, start background jobs, or delegate to a child agent that could. The bundled instructions also tell it not to ask the user to run mutating commands on its behalf, and to state plainly when a conclusion would need a command (tests, builds) that it cannot run.

## Use it

1. Open **Plugins** and confirm **Reviewer agent mode** is installed and enabled.
2. Start a new session and choose **Reviewer** as the session mode.
3. Ask for a review, for example: "Review `src/session/store.ts` for correctness and error handling."

## Notes

- Compaction is included, so long review sessions keep working.
- The mode changes the available tools only. Permission and sandbox settings of the session are unchanged; read access is still governed by the filesystem provider and sandbox policy in effect.
- Existing sessions keep the composition they started with; verify in a new session.
