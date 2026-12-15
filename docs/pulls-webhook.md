# Instant PR updates (GitHub webhook)

A webhook is a **poke**. GitHub says "something moved"; the watch then looks through its own conditional reads and
reads the truth from GitHub. A delivery's body never decides state. Without a webhook everything still works: the
15–30 s level timer and the edge pokes (P10) keep PRs and CI fresh.

## What it needs

- The **built-in tunnel on**. No tunnel: the switch is off with one sentence ("Instant updates need the tunnel on; polling still works.").
- A GitHub account with `admin:repo_hook` that is an **admin of the repository**. An account without the scope is told so and can reconnect with
  `POST /v1/git-accounts/github/device` `{ "webhooks": true }`. That consent is wider, and the screen says so.

## The one public route

`POST /hooks/github?h=<hookId>` — the only public-door route of `pulls`. The kernel's public router matches exact literal paths, so the
hook id rides in the query, which GitHub sends back unchanged. The route:

1. checks the hook id and rate-limits per hook (60 a minute; the excess is dropped quietly);
2. refuses a body over 1 MiB (`413`);
3. verifies `X-Hub-Signature-256` (HMAC-SHA256 of the raw bytes, per-hook secret, constant-time compare) **before parsing JSON** (`401`);
4. accepts only `push`, `pull_request`, `check_suite`, `check_run`, `workflow_run`, `status`, `ping`;
5. drops a repeated `X-GitHub-Delivery` (bounded memory);
6. pokes the repository the hook was **registered for**, with the payload's branch as a hint.

It answers `204`, `401` or `413` and nothing more. It grants no authority: it reaches no other route.

## Registration

`PUT /v1/pulls/webhook/:project/:repo` `{ "enabled": true|false }` (`GET /v1/pulls/webhook` reads each repository's state). The secret
is 32 random bytes in a sealed document (`state/pulls/webhook-secrets.json`) and is never returned. When the tunnel address changes the hook URL
is updated; when a project is removed, an account is disconnected or the switch goes off, the hook is deleted on GitHub. A failed delete is kept
in `retiring` and retried every 2 minutes. A hook whose account is already gone cannot be removed from here: its secret is deleted, so it
answers `401` to everything, and the owner can delete it on GitHub.
