<!-- For a maintainer's pull request: read CONTRIBUTING.md first. -->

## What changes, and why

## How it was checked

<!-- The tests you ran, and for a change to Apps Agent's behaviour what a build or a trial showed. -->

## Before asking for a review

- [ ] `npm test` passes in each plugin I changed (on a Mac, if I changed `plugins/apps/bench/integration/`, `plugins/apps/bench/driver.mjs` or `plugins/apps/src/sandbox.ts`)
- [ ] A change a user would notice has a line in `CHANGELOG.md`, under *Unreleased*
- [ ] The docs that describe what I changed still say what is true, and no more (`npm run check:docs`)
- [ ] No key, token, home folder path, account's model endpoint ID or private data in any file (`npm run check:public`)
- [ ] No app, connector or playbook entry written in Apps Agent's place (the guide's *Rules*)
- [ ] Every commit is signed off (`git commit -s`, the DCO)
