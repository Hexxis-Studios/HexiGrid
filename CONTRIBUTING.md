# Contributing to HexiGrid

If you use an AI assistant, review the [source-use policy](AI-POLICY.md) and [license](LICENSE.md) first.

For bugs, [open an issue](https://github.com/Hexxis-Studios/HexiGrid-Downloads/issues) with your release version, platform and reproduction steps. For features, describe the user workflow before proposing implementation details.

## Develop locally

For a source archive, run `node scripts/release-preflight.mjs --snapshot .` before installing dependencies. The snapshot check expects a source-only directory. For a Git checkout, use `npm run privacy:check`. Review any reported paths locally and leave credentials and workspace data out of reports.

Use Node.js 22.13 or newer. Run `npm ci`, then `npm start`. Use a disposable workspace for testing. Never commit credentials, account sessions or personal data.

Run `npm run check` and focused tests for your changes. For example, `node --test test/room-learning-references.test.mjs` checks memory cleanup. Permission, encryption and destructive-operation changes need regression coverage. `npm test` runs the tests included in your checkout. See the [Windows build instructions](docs/DESKTOP-APP.md#prepare-a-windows-package-from-source) for desktop packaging.

In a Git checkout, `npm run hooks:install` sets this repository's hooks directory to `.githooks`. Check for existing hooks before opting in. The pre-push hook runs the release checks, including an npm dependency audit, and examines outgoing Git history. Removing a file from the latest revision still leaves it in earlier commits.

Keep changes small, preserve user data and support both human and agent workflows. Provider integrations must remain optional; do not hard-code a personal account or agent.

Open a pull request describing the change and how you checked it. See [Security](SECURITY.md) for vulnerabilities and [License](LICENSE.md) for terms.
