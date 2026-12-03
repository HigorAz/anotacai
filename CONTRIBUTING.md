# Contributing

Thanks for looking. Anotaçaí is a small project kept by one person, so the fastest way to get a change in is
to keep it small and say what you saw before and after.

## Before you start

- For anything larger than a fix, open an issue first and describe the problem. It saves you writing something
  that does not fit.
- A security problem is never an issue or a pull request: see [SECURITY.md](SECURITY.md).

## Set up

You need Node 24 or newer (the checks run on the version in `.nvmrc`) and, on macOS, the Xcode command line
tools for the Swift helper.

```sh
npm ci
npm run dev          # the app, from source, with reload
npm run check        # lint, types, unit tests and the fixture guard
```

The packaged app and its end-to-end tests:

```sh
npm run dist:mac     # macOS: builds the helper and an ad hoc signed app in dist/
npm run dist:e2e     # the test build the end-to-end tests drive
npm run e2e
```

`scripts/ci-local.sh --no-status` runs all of the above in order, plus a secret scan of the history (it needs
`gitleaks` on the `PATH`). Run it in a clean checkout. The maintainer runs the same script before every merge.

On a pull request, GitHub runs `npm run check` on Linux, macOS and Windows and the secret scan. For an outside
contributor a maintainer has to approve that run, so it may wait a little. The builds and the end-to-end
tests run only on the maintainer's Mac.

More on the build is in [docs/building.md](docs/building.md), and a map of the code in
[docs/architecture.md](docs/architecture.md).

## What a change needs

- `npm run check` passes. Lint is strict: `npm run format` fixes what can be fixed.
- A test that fails without your change, for a fix or for new behaviour.
- **No real meeting content, ever:** no recording, transcript, calendar export, name or address of a real
  person, in a test, a fixture, a screenshot or an issue. The tests use one made-up cast (Ana Souza and her
  colleagues at example.com). `npm run pii` guards the fixtures and is part of `npm run check`.
- No new place where text or audio leaves the computer without the README and `SECURITY.md` saying so.
- No new dependency without a reason in the pull request. Versions are pinned exactly.

## Style

Plain TypeScript, no framework beyond React in the windows. Comments say why, not what. The existing code is
the guide: when in doubt, do what the file next door does.

## Licence

By contributing you agree that your contribution is under the [MIT licence](LICENSE) of the project.
