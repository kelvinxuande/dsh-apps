# Security

## Reporting a vulnerability

Report it in private, not in a public issue: on this repository's **Security** tab, choose **Report a vulnerability**. Only the maintainers see the report. If the tab shows no such button, open an issue that says only that you have a security report, with no detail, and you will be told where to send it.

Say what you found, the dsh version (the app's About window), the versions of `dsh-apps` and `dsh-whitelabel`, and the smallest steps that show it. If a run record helps (`~/.dsh/dsh-apps/runs/<session id>/`), read it first and take out any key, token or private data: a record keeps tool calls and their arguments.

This is a personal project with no promised response time. You will get an answer when the report has been read, and credit in the fix if you want it.

## What is in scope

- The two plugins (`plugins/apps`, `plugins/whitelabel`), the installer (`installer/`) and the scripts in `scripts/`.
- The bundles in [dsh-apps-library](https://github.com/kelvinxuande/dsh-apps-library), which sends its reports here.
- In Apps Agent especially: a way for a build to install a bundle that was not trialled, to read a key the user saved (a connector keeps it in dsh's credential store, and its route never returns it), or to change the run records the install gate trusts.

Not in scope here: DeepSeek Harness itself and the model providers. Report those to their owners. A bundle Apps Agent built for you is your own code; a fault in how Apps Agent checked it is in scope.

## Supported versions

Fixes land on `main` and ship in the next release. Only the latest release is supported.
