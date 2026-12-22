# dsh-apps

Apps Agent, the agent mode in `plugins/apps/`, builds apps and connectors for users. Work here improves Apps Agent; it does not build them in Apps Agent's place.

Maintainers work on `main`: commit small, `git pull --rebase`, push; never force-push. Risky work goes in a pull request; anyone else opens an issue ([*Branches*](docs/development.md#branches)).

Before changing anything, read [docs/development.md](docs/development.md): the layout, the commands, how the Desktop app loads the plugins, and the rules.
