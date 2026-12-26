# Contributing

```sh
npm ci
npm run lint
npm run format:check
npm test
npm test -- tests/readme.test.mjs
```

The tests use temporary home folders and never read or write yours. Before a release, the checks that need a real
machine are in [docs/real-machine-checks.md](docs/real-machine-checks.md).
