# Git accounts (`git-accounts`)

GitHub accounts connected to this machine, so ferrets can push, sign and use `gh` as them. The contract for tokens, keys and
the `gh` seam is [docs/secrets.md](../../../docs/secrets.md) (sections "A Git account's token", "A project's SSH key").

## Shown in Accounts

Each connected account also appears in the Accounts list as a read-only "Git" item (token status and scopes, project keys, signing key).
Accounts offers the hook `accounts.git-view`; this plugin answers it from `daemon/lib/accounts-view.ts` with public facts only, copied
into a new object. Storage stays here: the token and keys are still sealed in this plugin's own documents. Reconnect, remove, backup and
signing remain this plugin's routes. Contract: [docs/secrets.md](../../../docs/secrets.md) › "A Git account is shown in Accounts".

## Who runs the ssh-agents

Each project key lives in an `ssh-agent` of its own, and **Accounts supervises it** (W3-3b): one supervisor implementation for the
machine, lent through `SshAgentsPort` (`packages/plugins/accounts/contract/ssh-agents.ts`). This plugin passes its own
`downloads` folder (so every socket path is what it always was), its pinned GitHub `known_hosts` text and its own refusal, and
keeps the keys, the push check and the launch kit (`daemon/lib/key-agents.ts`). The loan is scoped to this plugin (it cannot
see or stop another plugin's agents), and the agent names and the **boot sweep** of agents an unclean exit left behind are this
plugin's own (`daemon/features/ssh-keys/`), so they run with Accounts off too. With Accounts off only a NEW agent cannot start,
and a push says so.

Accounts also owns an **SSH key for any other server** (W3-3b part 2: "An SSH key for any server" in [docs/secrets.md](../../../docs/secrets.md)):
its own per-grant agents (fresh `sg-…` directories, never this plugin's `pk-…` sockets), its own folder and an `ssh` shim a ferret finds first on its `PATH`. This plugin's behaviour is
unchanged: its helper runs the real `ssh` by absolute path, and a destination the shim does not know (GitHub included) passes through to the
plain `ssh` with no Ferretry identity.

## Two ways to connect one account

| Way                     | Where                                                  | For                                                        |
| ----------------------- | ------------------------------------------------------ | ---------------------------------------------------------- |
| **Sign in** (default)   | Settings › GitHub accounts, `fy git account add`       | Personal accounts and orgs that allow Ferretry's OAuth app |
| **Use a token instead** | Under the sign-in button, `fy git account add --token` | Orgs that **block apps** until an org owner approves them  |

Both file the **same account** (`github-<id>`) and seal the credential in the **same store** (`state/git-accounts/tokens.json`).
Everything after connect is identical: project keys, the push check, pulls and CI. The record says which way it was
(`connectedBy`: `device` or `token`).

## Connecting with a token

1. Open the link on the screen (or the one `fy git account add --token` prints). It opens GitHub's **new classic token** page with the
   name and scopes filled in: `repo`, `read:org`, `admin:public_key`, `admin:ssh_signing_key`, `read:user`, `user:email`.
2. Make the token and paste it into the password field (or the hidden prompt). It is sent once and never shown again.
3. Ferretry checks it with `GET /user` and refuses, with a sentence, a **fine-grained** token, a token **missing a scope** (it
   names which), or one GitHub does not accept. A user who is already connected is replaced only if you choose **Replace**.

### What the token can reach

**Everything your GitHub account can reach**, as with the sign-in's `repo` scope. GitHub cannot narrow a classic token to some
repositories; Ferretry narrows what a ferret may do through the owner map and the push check.

### Organisations with single sign-on (SAML)

A token for an org that enforces SAML must be authorised for it, or the org's repositories answer 404:

1. On GitHub open **Settings › Developer settings › Personal access tokens › Tokens (classic)**.
2. Next to the token press **Configure SSO**.
3. Next to the organisation press **Authorize**.

An org may also restrict classic tokens by policy; then only an org owner can allow them.

### Expiry, and disconnecting

- **A key that ends is renewed by itself.** GitHub's sign-in usually gives a key that lives 8 hours together with a renewal key; Ferretry renews
  it shortly before it ends (`daemon/lib/token-renewal.ts`), so nobody signs in again. The account's row in Settings says it in one quiet line, only when
  Ferretry holds a renewal key that GitHub has not refused: **"Stays connected: Ferretry renews the key by itself."**
- **A key without an end** (a sign-in whose answer had neither an end nor a renewal key) says **"This key has no end date."** Only a sign-in made after this was
  recorded can say it; an older key is not known to have none, and a token typed by hand may end on a date Ferretry cannot see. Both say nothing here.
- If GitHub answers 401 later, the account shows **"Token expired or revoked. Add a new one."** and **Add a new token** replaces it.
- **Disconnect does not delete the token on GitHub.** Ferretry has no call for that. It removes the keys it registered and forgets
  the token here; delete the token at [github.com/settings/tokens](https://github.com/settings/tokens) too.

## What a ferret may merge, and where it may push

- **A merge waits for the project's repo order.** A task that ships PRs in several repos merges them in the project's order.
  A ferret's `gh pr merge` for a later repo's PR is refused, with a sentence naming the earlier open PR, whatever consent it
  holds (Pulls asks Board's merge gate). The owner's Merge bar shows the wait and asks "Merge anyway?"; only the person may
  go on, and the audit line says the order was overridden. If Pulls is off nothing here knows the order (a declared gap).
- **A ferret merges only what the judge passed on that exact head, and only on the owner's word**: the pull request's topic
  runs on its own, or he says yes to that merge. His yes never replaces the judge's pass. The rule is `daemon/lib/merge-grant`; the whole order is in docs/secrets.md.
- **The person merges on a merge box.** A ferret puts `%merge:owner/repo#7` in its message or its agenda item, and the question of a waiting
  `gh pr merge` shows the same one. A press is the person's merge and the yes in one: the daemon reads the pull request again and merges only the
  head, the branch and the way that were drawn, with the project's switch on Ask me or On, every check GitHub requires green and no rule of GitHub against it.
  A review that has not passed the head is said on it and does not stop the person. The ferret that showed it, and one that waits, hear it once.
- **A push to the default branch is a merge with no pull request**, so no topic covers it: he is asked about that push. For a set-up project
  the push check tells the `fy git-ssh` helper which refs a ferret may not change (the repository's default branch as
  GitHub names it). The helper reads the command list git sends first, before ssh sends a byte; for a push that names it,
  the helper asks the daemon (`ssh/ask`), and without the owner's yes to those commits it ends the push: nothing reaches
  GitHub. The push does not wait: push again once he has answered. A command list it cannot read is refused too, and so is
  `git push --signed` (a signed push carries a certificate the helper does not read), always.
  - **The default branch is read fresh for every push.** The daemon cannot tell an update from a create before the helper
    reads the command list, so each push asks GitHub at that moment and never takes a kept answer: a default renamed on GitHub
    (main to trunk) is protected under its new name on the very next push. The read waits 3 seconds (simultaneous pushes share
    one read); its answer is still kept 3 minutes for any reader that does not ask for a fresh one.
  - **When GitHub cannot say, a push may only create branches.** A read that fails or runs out of time lets a ferret's push
    go on only if every command creates a ref (its old id is all zeros and its new one is not): a new branch cannot be the
    current default. An update or a delete of an existing ref is ended with a sentence. A 401, 403 or 404 is permanent (the
    token expired or cannot see the repository), so that sentence says to reconnect the account; any other failure says to
    try again. Nothing is guessed (guessing main, master, trunk and develop left a repository with another default open).
    Fetches are not affected. Like the repository fence, this is the one place the check can stand; it is not a defence
    against a ferret that runs ssh itself. The ferret's own `SSH_AUTH_SOCK` is a signing-only proxy that refuses authentication, but the real agent is named to the managed helper, which runs as the same user.
    **GAP:** a same-user ferret that works around the helper (lists the private folder, or asks `ssh/check` itself) can still authenticate with the project key and push past the guards. Closing it needs the daemon to run ssh itself and the agent to answer only that child, or ferrets out of the owner's user account. The
    repository's own branch protection is the second lock.

## Never

- Ferretry **never reads the GitHub CLI's token** and never borrows its client id.
- No route, command, log or audit line carries a token; the only request that does is `GET /user` to `api.github.com`.
