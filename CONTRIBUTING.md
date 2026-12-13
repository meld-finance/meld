[Meld home page](https://meld-finance.github.io/meld/) · [Docs](https://meld-finance.github.io/meld/docs/) · [README](README.md) · [Development](docs/development.md)

# Contributing to Meld

Thanks for helping. Meld is a side project with one maintainer, so small, focused pull requests are the easiest to review and merge.

## Before you start

- For anything bigger than a bug fix, open an issue first so we can agree on the approach.
- Don't have a GitHub account, or want to share general feedback, a rating, or a private note? Use the [feedback form](https://tally.so/r/VpJD5M?source=docs) instead of opening a GitHub issue.
- Meld is single-user and local-first on purpose. Changes that send more data to outside services, or add accounts, telemetry or a hosted backend, are unlikely to be accepted.
- Never paste real financial data, Plaid keys or `.env` contents into issues or PRs. Use Plaid Sandbox data for screenshots and repros.

## Running it

Follow **Development setup** in the [README](README.md). Plaid Sandbox (`user_good` / `pass_good`) is enough for nearly all work. For the Mac app, `npm run desktop:dev` runs it from source and `npm run desktop:build` builds `Meld.app` to check the packaged version.

## Before opening a PR

```sh
npm run typecheck
npm test                      # DB tests need TEST_DATABASE_URL (see README)
npm run lint -w @meld/mobile
npm run site:check
npm run docs:check
```

- Schema changes: edit `apps/api/src/db/schema.ts`, then `npm run db:generate` and commit the new migration.
- Shared request/response types live in `packages/shared` as Zod schemas, and the standalone zero-aggregator financial connectivity SDK lives in `packages/connect` (`@meld/connect`); change shared contracts there, not in each app.
- If your change alters features, setup, environment variables, commands, privacy flows, or security assumptions, update the corresponding Markdown doc (`docs/*.md`, `PRIVACY.md`, `SECURITY.md`, `CONTRIBUTING.md`) and regenerate `site/docs/` with `npm run docs:build` (or enable the pre-commit check via `npm run hooks:install`).
- If you change what data leaves the machine, update [PRIVACY.md](PRIVACY.md).

## License

By contributing you agree that your contributions are licensed under the [GNU AGPL v3](LICENSE), the same as the rest of Meld.
