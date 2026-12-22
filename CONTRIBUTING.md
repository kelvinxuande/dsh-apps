# Contributing

**An issue is the way to help:** a bug with the form's fields filled in, or an idea; a security problem goes by [`SECURITY.md`](SECURITY.md) instead. Pull requests from outside are not accepted. Each commit of a contribution that is merged is signed off under the [Developer Certificate of Origin](https://developercertificate.org/) (`git commit -s`): a line saying you have the right to submit it under the project's license. You keep the copyright in your work.

## Before a maintainer opens a pull request

- Open it into `main` from a short-lived branch ([*Branches*](docs/development.md#branches)).
- Read [`docs/development.md`](docs/development.md). It is the guide to the layout, the commands and the rules for this repo.
- The goal is to make Apps Agent better at building apps and connectors, not to build them in its place. See the guide's *Rules*.
- Run `npm test` in the plugin you changed (or at the root for both). The pull request runs the tests and checks again (`.github/workflows/test.yml`) on Linux, where the tests of Apps Agent's benchmark sandbox skip: run `npm test` on a Mac if you change `plugins/apps/bench/integration/`, `plugins/apps/bench/driver.mjs` or `plugins/apps/src/sandbox.ts`.

## License

A contribution is licensed under the [Apache License 2.0](LICENSE), as its section 5 says, and is distributed as part of the project under it.
