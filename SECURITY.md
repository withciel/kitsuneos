# Security

## Reporting

Report vulnerabilities privately to support@kitsuneos.com. Do not open a public issue for an authorization bug.

## Authorization model

- Agent writes are proposed as change sets and need a human approval before they apply.
- A change set's author cannot approve it, except where the owner has documented an exception below.
- Workspace-level operations (webhooks, branches, identity linking, audit, grants, teams, automation policies) require the workspace owner or admin role. A collection admin grant does not grant these.

## Documented exceptions

- **Self-approval on internal paths.** The ingest upsert and the console field-edit route propose and then approve their own edits. They pass `allowSelfApproval` to the review engine. Write permission on every touched collection is still required, and the self-approval still counts toward `min_approvals`.

## Known gaps not yet fixed

- OAuth access tokens are not checked against disabled principals, and their `scope` is not enforced (`packages/server/src/mcp-oauth.ts`).
- The HMAC secret for OAuth tokens falls back to other application secrets.
- Webhook URLs are validated only for scheme; private and link-local destinations are not blocked and delivery has no timeout (`packages/core/src/webhooks/dispatch.ts`).
- Database TLS certificates are not verified for non-local connections (`packages/core/src/db/pool.ts`).
- `createBranch` does not copy page access or personal-collection scope.
- Cursor paging does not stay stable with a custom sort (`packages/graphql`).
- Agent and assistant keys have no workspace role, so they cannot manage webhooks, branches or identity links through MCP. This is intended.
