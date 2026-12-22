# Contributing

1. Install dependencies with `pnpm install`. You need PostgreSQL with the pgvector extension (the `pgvector/pgvector:pg16` image works). Run `pnpm quickstart` to get a working database, then `pnpm acceptance` to confirm it is green before you change anything.
2. Any change to authorization, revisions or change sets needs a test in `packages/acceptance/src` (the existing suites, such as `suite.test.ts`, are a good place to start). Write it so it fails first.
3. Keep what CI runs passing: `pnpm lint`, `pnpm build`, `pnpm typecheck`, `pnpm codegen -- --check` and `pnpm acceptance`.
4. One logical change per pull request, with a description of what you verified.
5. Found an authorization hole? Open an issue and say so in the title rather than quietly patching it.
