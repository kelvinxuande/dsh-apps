---
name: dsh-apps-repo
description: Use when building, testing, moving, installing or troubleshooting the dsh plugins in the dsh-apps repo (dsh-whitelabel, dsh-apps), or when changing the dsh profile that loads them.
whenToUse: A task touches the dsh-apps repo (wherever it is cloned), one of its plugins, its profiles/ settings, its scripts, or a skill under its skills/ folder.
---

# The dsh-apps repo

Read [docs/development.md](../../docs/development.md) in the clone before changing anything: the layout, the commands, how the Desktop app loads the plugins, and the rules (above all: improve Apps Agent, never build an app or connector in its place).
