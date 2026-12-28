# Signing in to a remote MCP server

A person adds a **remote** MCP server (one reached at a `url`) that asks for OAuth, and finishes the
whole sign-in from the PWA — on a phone or a desktop — without opening a terminal. The daemon is the
OAuth client. The access token it receives goes into the daemon's [secret store](secrets.md); the
refresh token and any client secret go into a daemon-internal store nothing else can read.

A **project's** `.mcp.json` server signs in through this same flow, under a subject naming the server and
its project, and reaches Claude Code as a local-scope entry for that project — see
[mcp-scopes.md](mcp-scopes.md#signing-in-to-a-project-server), which also lists every scope a ferret reads
servers from and how a server is checked. A ferret in a subfolder of a registered project, in a worktree
kept inside it, or in a managed worktree of it, uses the project's sign-in, whether or not any ferret works in
the project's root: Ferretry reads the `.mcp.json` at each registered project root and managed worktree itself,
read-only, and no other file there. A project registered through a link (the folder or any parent) is read
as the folder it names; a `.mcp.json` that is itself a link is not read, with one named window: the check
and the read are two steps, so a `.mcp.json` swapped for a link to another file **inside** the same project
in between is followed and that project file is read (never a file outside the project, which is refused
every time). A Codex ferret is handed no project server and renews none, as today.
Whether the runtime declined the server is the harness's own answer, read from its own home; Ferretry's MCP
code never reads that home. Claude Code answers it from the ferret's home, where a server the person disabled
stays disabled across launches; a ferret is handed a project server's token only when Claude approved the
server or has not answered for it yet, never when it disabled it. A home that exists but cannot be read hands
nothing; a home not made yet (a ferret's first launch) has answered nothing, so its servers are handed over.

**Declared gap:** "only `.mcp.json`, at a known project root" is enforced by Ferretry's MCP code, not by the
daemon's file access layer, which would let that code read any folder outside Ferretry's own home. Closing it
needs a kernel root scoped to one file.

Read [secrets.md](secrets.md) first, and the [threat model](#threat-model) below. The useful property
here is narrower than "the agent never sees the token" — **an agent CAN read the access token.**

## The shape

1. The MCP component says it signs in: `auth: oauth` on a server that has an `https://` `url`.

   ```yaml
   components:
     mcp:
       linear:
         url: https://mcp.linear.app/mcp
         auth: oauth
   ```

   In the PWA this is the **Signs in with OAuth** switch in the MCP component's form. `auth: oauth` on
   a plain-`http://` address is refused by the schema and by the daemon — the token would travel in
   cleartext — except on this machine (`localhost`, `127.0.0.0/8`, `[::1]`).

2. **Components → the server → Sign in.** The daemon discovers the server's authorization server,
   registers itself as a client, and answers with an authorization link. The sheet names the host that
   link actually opens.
3. The person opens the link, signs in at the provider, and the provider sends the browser back to the
   PWA's callback page. The callback page hands the address to the tab that started the sign-in, and
   that tab sends it to the daemon over the session it already has.
4. The daemon checks the address, exchanges the code with the PKCE verifier only it holds, and files
   the tokens. The component now reads **Signed in · expires …**.
5. Every runtime that uses the component is launched with the access token in an environment variable
   that the harness turns into an `Authorization: Bearer` header.

**Settings › Sign-ins** lists every sign-in on the machine in one place: its name, where it is declared
(`global`, `personal`, or `repo: <name>`, a badge), where it stands (a status badge and one line after it:
`Signed in` · renews in 41 min, `Needs sign-in`, `Signed in` · expires 2:10 AM on the person's own clock,
`Renew failed` · refused), and two buttons. **Refresh** renews it now with
no browser (`POST /v1/mcp/auth/:component/refresh`; off, with the reason beside it, for a sign-in that has no refresh
token or needs a new sign-in first). **Sign in** opens the sign-in sheet on the device that was tapped. The answer to a press says what
happened (`outcome`: `renewed`, `failed`, or `skipped` when the sign-in ended meanwhile), so the list never says
"Renewed just now." for a renewal that did not run: a press that joins a launch's refresh which found nothing due
renews on its own. A renewal that
fails is an answer, not an error: the connection carries `lastRenewError` in a few fixed words (`refused`, `no answer`,
`provider error`, never the provider's text), kept until a renewal works, and a ferret's own MCP panel shows the same
words in yellow with the one Sign in button, whether the token has run out or not. A row is generic over what signs in (`kind: 'mcp' | 'tool'`); only MCP
servers are listed today.

**Sign out** asks the provider to revoke the refresh token when it advertises a revocation endpoint,
then deletes every token, client secret and record the sign-in left.

## Threat model

### What this protects against

- **A token on a screen, in a response, in a log or in the audit log.** No route returns one; the wire
  schemas have no field for one; refusals are sentences chosen by the daemon — the one place a provider's
  own words appear is a REGISTRATION refusal, whose request carried no credential to echo, and even there
  they are cleaned and masked ([below](#when-a-provider-will-not-register-ferretry)); audit entries hold the component name,
  the flow id and the outcome.
- **A token in a configuration file.** `.claude.json` and `config.toml` hold a variable NAME.
- **A token sent to a server it was not issued for.** The secret's name is derived from the component
  AND the server's canonical address. Change a component's `url` — by hand, in the PWA, or by importing
  a same-named component — and the runtime names a secret the store does not hold: the launch is
  **refused**, nothing is sent, and the component reads **Needs sign-in**.
  The canonical address has a lower-case scheme and host, no default port and no `#…`; the path and query are exact,
  so `…/mcp` and `…/mcp/` are two servers, each with its own sign-in (`mcpServerAddress` in `packages/std`, the one
  comparison every part uses). Adding one when the other is already added says so in one line first.
- **A code from one provider finishing a flow with another (the mix-up attack).** Every authorization
  server gets its own callback address — a path on the PWA, a port on loopback — and `iss` is required whenever the provider advertises
  `authorization_response_iss_parameter_supported` (RFC 9207). See [the callback rules](#the-rules-a-pasted-or-delivered-address-must-pass).
- **Spending the refresh token from outside.** The refresh token and any client secret are kept in a
  separate sealed document, MCP's own `store: 'secret'` file `state/mcp/oauth-secrets.json`, sealed under the
  vault's key and opened only through the vault's sealed-document port. No route lists
  them, `POST /v1/secrets/use` cannot spend them, and `${secret:…}` cannot resolve them. Only the
  sign-in service reads them, and only to send them to the token or revocation endpoint of the
  provider that issued them.
- **Burning the refresh token with concurrent launches.** A refresh is single-flight per server.

### What this does NOT protect against

- **The agent reading the access token. — GAP, closed for a streamable-HTTP server by [its wrapper](#one-wrapper-per-server).**
  What follows is what still holds for a server with no wrapper (an `/sse` address, a project server): the token is in the
  harness process's environment,
  because that is where Claude's `${VAR}` header expansion and Codex's `bearer_token_env_var` read it
  from — and an agent's shell tools inherit that environment. `printenv FY_MCP_*` shows it; a
  prompt-injected agent can send it anywhere. This is the same boundary as a profile's
  `store: environment` credential ([secrets.md](secrets.md#why-use-instead-of-injecting-into-the-agent)).
  The access token is short-lived and scoped to one MCP server, and redaction masks it in transcripts,
  but **treat an agent that uses a signed-in server as holding that server's access token.** Moving the
  value out of the agent's environment needs a harness header helper (Claude's `headersHelper`) calling
  a daemon `use`-style command; not built. The `headersHelper` that IS built
  ([below](#a-ferret-that-outlives-its-token)) does not do that: it keeps the same token fresh for a long-lived ferret,
  and hands it only to that ferret.
- **A slow or hostile authorization server delaying launches. — partial.** Expiring tokens are
  refreshed in parallel, each bounded by the 15-second request timeout, so a launch waits at most about
  15 seconds for them; there is no separate overall deadline.
- **A public name that resolves to a private address during discovery. — residual risk.** Discovery
  refuses endpoints on loopback, private, link-local, CGNAT (`100.64/10`), unspecified and
  IPv4-mapped (`::ffff:a:b`), IPv4-translated (`::ffff:0:a:b`), NAT64 (`64:ff9b::a:b`) and
  IPv4-compatible (`::a:b`) IPv6 forms of those when they are written as IP literals (a host with any
  number of trailing dots is judged as the host without them, read by the URL parser again, so
  `127.1...` is `127.0.0.1`; a host that is only dots is refused) and the server itself is not on one; a DNS name is not resolved and checked.
  Discovery only runs for a server a configure-holder named.
- **Anyone who can read the state home.** As [secrets.md](secrets.md) says: the key sits beside the
  ciphertext.

## What the protocol is

The [MCP authorization specification](https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization)
for HTTP transports, which is OAuth 2.1 with these pieces:

| Step                          | Standard                                    | What the daemon does                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Find the resource's metadata  | RFC 9728 (Protected Resource Metadata)      | Sends one unauthenticated MCP `initialize` and reads `resource_metadata` from the `401`'s `WWW-Authenticate`; otherwise tries `/.well-known/oauth-protected-resource<path>` then `/.well-known/oauth-protected-resource`. `resource` must name this server by whole path segments.                                                                                                                                               |
| Find the authorization server | RFC 8414, OpenID Connect Discovery          | Takes the first `authorization_servers` entry and tries the RFC 8414 and OIDC well-known addresses in the order the MCP spec gives. A server with no resource metadata is treated as its own authorization server (the 2025-03-26 behaviour).                                                                                                                                                                                    |
| Become a client               | RFC 7591 (Dynamic Client Registration)      | Registers the way Claude Code does — a public client (`token_endpoint_auth_method: none`, or what `token_endpoint_auth_methods_supported` allows), its scope included — retrying a `4xx` a few ways at most ([below](#when-a-provider-will-not-register-ferretry)). Keeps at most four registrations per component, never the one the live sign-in uses. A [client registered by hand](#a-client-registered-by-hand) skips this. |
| Authorize                     | OAuth 2.1 auth code + PKCE (S256), RFC 8707 | Sends `code_challenge`, a single-use `state` and `resource` (the server's canonical address). A server whose metadata does not list `S256` is refused.                                                                                                                                                                                                                                                                           |
| Mix-up defence                | OAuth Security BCP §4.4, RFC 9207           | A callback path per authorization server; `iss` checked when present and required when advertised.                                                                                                                                                                                                                                                                                                                               |
| Redeem and refresh            | RFC 6749 §4.1.3, §6                         | Posts the code with the verifier; later posts the refresh token, once per server however many launches ask. Never follows a redirect. A stored endpoint is re-checked before anything is sent to it.                                                                                                                                                                                                                             |
| Sign out                      | RFC 7009                                    | Best-effort revocation of the refresh token, then deletion.                                                                                                                                                                                                                                                                                                                                                                      |

## The callback: which one is built, and why

**Built: a redirect to the PWA, with the pasted address as the fallback for the same page.**

The PWA sends its callback base, `<PWA origin>/oauth/mcp-callback`, when it starts a sign-in. The
daemon appends one segment naming the authorization server — the first 16 hex digits of SHA-256 of its
issuer (`mcpOAuthRedirectPath`) — so the redirect for the hosted PWA looks like
`https://ferretry-v5.pages.dev/oauth/mcp-callback/3f1a…`. Every path under the base is the same tiny
static page (`packages/app/public/oauth/mcp-callback/index.html`, rewritten by `/oauth/mcp-callback/*` in `_redirects`), not
the app: it does not need the daemon, the pairing store or a service worker to do its job, and it
holds the code for no longer than it takes to hand it on.

- **Same browser (desktop, Android, a phone browser tab).** The callback page posts
  `{ type: 'callback', id, href }` on the same-origin `BroadcastChannel` `ferretry-mcp-oauth`. Only
  the tab whose flow `state` matches takes it: it answers `{ type: 'received', id }` at once — the
  callback page then wipes the code from its own address bar — submits the address to the daemon over
  its existing (direct or relayed) session, and answers `{ type: 'finished', id, ok }` once the daemon
  has redeemed it. Only then does the callback page say "Signed in". No answer repeats the address. The
  page is served with `Cache-Control: no-store` (`/oauth/*` in `_headers`), so no cache or
  back-forward copy keeps the code.
- **A different browser context (an installed iOS PWA opens links in Safari, a private window).**
  Nobody answers on the channel. The callback page says so and offers **Copy this address**; the
  person pastes it into the sign-in sheet, which takes it through exactly the same check.

Why not a callback the DAEMON serves? The daemon is usually not reachable by the browser at the
address an OAuth provider can redirect to — on a phone, through the relay, it never is — and a
provider must be given one fixed address at registration. The PWA's origin is the one address every
browser that uses Ferretry can already load.

**Fallback when a provider refuses the PWA address.** Some providers only allow loopback redirects
for public clients. When registration with the PWA address is refused with any `4xx`, the daemon registers
`http://localhost:<port>/callback` instead — Claude Code's own shape, so a provider that admits Claude admits
it — on a random ephemeral port drawn once per provider (RFC 8252 §7.3) and never one another provider's
loopback registration holds: on loopback, the PORT is the per-provider part of the address that the mix-up
defence needs (the PWA address carries a per-provider path instead). The sheet switches to the Codex pattern: _"After you sign in, the
page will fail to load. Copy its address and paste it here."_ A person can also ask for this mode from
the sheet when the provider's own page rejects the redirect. Nothing listens on that address; the
browser's failed page is the point.

**The rewrite target is the directory, never the `.html` file.** Cloudflare Pages answers a `200` rewrite to
`/oauth/mcp-callback.html` with its pretty-URL `308 → /oauth/mcp-callback?…`, which keeps the query but drops the
per-provider segment, so every address the page handed over failed the path check. Measured on the hosted PWA on
2026-12-20 and under `wrangler pages dev`; the directory (`/oauth/mcp-callback/`, the `/app/` spelling) answers `200`
with the path intact, and `packages/app/tests/unit/release/mcp-callback-route.test.ts` pins it.

**A byte-identical copy stays at `public/oauth/mcp-callback.html` through the upgrade.** The release keeper installs a
new manifest independently of worker activation, so a worker still controlling an open tab can run the OLD rewrite
(`→ /oauth/mcp-callback.html`) against the NEW file list. Without that file the lookup falls through to the landing
page and a valid callback never reaches the tab. Both files are listed in the signed manifest; the same test runs the old
and the new rules against the real file list. Delete the copy (and that test block) once no worker with the old rules can
remain. The copy is never the rewrite target, so Pages still answers the issuer path `200` from the directory.

**Supabase-backed servers (measured with Mobbin, 2026-12-20).** Supabase's OAuth 2.1 server registers a public
client with our per-provider PWA address unchanged (`201`) and answers the authorize request with a `302` to the
APP's own consent page on the server's site (`https://<site>/oauth/consent?authorization_id=…`), not to a login of
its own; that page is what returns to our address once the person approves (not measured: no login was made). It advertises no
`authorization_response_iss_parameter_supported`, so `iss` is checked only when sent. A person who copies the
consent or login page instead is told whose page it is and to finish there — but ONLY when that page is on an origin the flow
itself knows (the authorization server's authorize and issuer origins, and the MCP server's own origin), matched exactly
on scheme, host and port and named from the flow's own value; no suffix guessing, so two sites under `co.uk` are never one
site. Any other address gets the generic refusal, which echoes nothing of what was pasted. A provider that answers
`unauthorized_client` is named: in the app-address way the sentence points at **Use the paste method instead**; in the
paste way, which has no such button, it says the provider refuses an address on this computer too. The hosted callback
page hands the tab this error code (and the other two the daemon has a sentence for, never any other value) so the sheet
shows that sentence on an ordinary return.

## When a provider will not register Ferretry

Registration is where a provider decides whether to take a new app, so it is where most sign-ins that
work for Claude Code but not for Ferretry would fail. The daemon asks the way Claude Code asks first, and
then a few other ways — at most **four requests** per sign-in, each changing one thing — before it gives up
(`packages/daemon/src/lib/mcp-oauth/registration.ts`):

1. **The provider's error talks about client authentication** (`token_endpoint_auth_method`, "public
   clients", "client secret") → ask for `client_secret_post`, then `client_secret_basic`. A secret the
   provider returns goes into the internal store as before, and is sent the way it was registered for —
   in the form, or as an RFC 6749 §2.3.1 Basic credential — on every token, refresh and revocation request.
2. **It talks about another field** (a scope, a grant or response type) → send only the required fields.
3. **The PWA's address was sent** → a `localhost` address, and the sheet becomes a paste flow
   ([the fallback](#the-callback-which-one-is-built-and-why)).
4. **A plain `400`** → only the required fields, once.

A `5xx`, an answer with no client id, or no answer at all is not retried. When the provider's metadata
lists `token_endpoint_auth_methods_supported` without `none`, the first request already asks for a method
it lists.

**A refusal says why.** It leads with a plain line and then the facts: the endpoint's host, the HTTP
status, and the provider's RFC 7591 §3.2.2 `error` and `error_description`, and every way it was asked:

> The sign-in provider refused new apps: invalid_client_metadata — redirect_uris must be https.
> auth.example.com answered HTTP 400 to Ferretry's registration. Tried 3 ways: the Ferretry page; a
> localhost address; a localhost address, required fields only. If it only accepts apps registered by hand,
> register one there and give its client id to this server's "oauth" settings (docs/mcp-oauth.md).

The provider's words are repeated only here, because a registration request carries no credential for them
to echo. They are still cut to one line of at most 300 characters, a web address loses its query and
fragment, and a `name=value` whose name says secret, token, password, key or code — and any long word with
digits in it — reads `[redacted]`. A token endpoint's words are never repeated.

The PWA shows this under **Details**, with **Couldn't start signing in to <server>** as the headline. A
refusal the daemon worded is never read as the machine being unreachable, whatever words it uses.

## When the daemon can't reach the provider

A registration (or discovery) request that gets no answer at all says so, with the kind of failure:

> Ferretry's daemon couldn't reach auth.example.com to register Ferretry — its certificate is not one the
> daemon trusts (network error: UNABLE_TO_GET_ISSUER_CERT_LOCALLY). If this machine needs a proxy or a
> company certificate, the daemon needs them too…

The code is the runtime's own (`ENOTFOUND` for a name that does not resolve, `ConnectionRefused`,
`TIMEOUT` after 15 seconds, a certificate code for TLS). **Check** can succeed while this fails: the MCP
server and its sign-in provider are often different hosts, and only the provider may sit behind a proxy or a
company certificate authority.

The daemon runs under the service manager, not your shell, so it does **not** see what your shell exports.
Its `fetch` honours `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`, and reads extra certificate authorities from
`NODE_EXTRA_CA_CERTS` (a PEM file) — when the DAEMON's environment has them:

- **macOS (launchd).** Set them for your login session's launchd, then restart the daemon:

  ```sh
  launchctl setenv HTTPS_PROXY http://proxy.example.com:8080
  launchctl setenv NO_PROXY localhost,127.0.0.1,.internal.example.com
  launchctl setenv NODE_EXTRA_CA_CERTS /path/to/company-root-ca.pem
  fy daemon restart
  ```

  `launchctl setenv` lasts until you log out or restart, so set it again (or from a login item) after a
  reboot. `fy daemon install` rewrites the daemon's own service file, so do not edit that file instead.

- **Linux (systemd user unit).** `systemctl --user edit <the daemon's unit>` and add the same variables as
  `Environment=` lines under `[Service]` (a drop-in survives `fy daemon install`), then `fy daemon restart`.

A proxy address with a password in it is a credential in the service manager's environment, readable by
anything that can read that environment — prefer a proxy that authenticates another way.
`config/daemon.json`'s `secretEnvironment` is NOT the place for these: it shapes what a ferret's launch
gets ([secrets.md](secrets.md)), not the daemon's own requests.

## A client registered by hand

Some providers do not let apps register themselves at all (no registration endpoint), or refuse every way
above. Register an app with the provider yourself — as a desktop / native app whose redirect is
`http://localhost:<port>/callback` — and give the server its client id. The daemon then registers nothing,
and the sign-in is a paste flow returning to that address.

**A Ferretry MCP component** takes Claude Code's field names, plus the client secret as a reference to the
[secret store](secrets.md) — never the value; the schema refuses anything but `${secret:NAME}`:

```yaml
components:
  mcp:
    phoebe:
      url: https://phoebe.example.com/mcp
      auth: oauth
      oauth:
        clientId: 0oa1b2c3d4
        clientSecret: ${secret:PHOEBE_CLIENT_SECRET} # optional; only for a confidential client
        callbackPort: 8123 # optional; the port you registered
```

`oauth` needs `auth: oauth`. An edit of the component in the PWA keeps the block (it has no field there).
Put the secret in **Settings → Secrets** (or `fy secret set PHOEBE_CLIENT_SECRET`) first: a sign-in for a
component naming a secret the store does not hold is refused before anybody is sent anywhere. The daemon
reads that secret only to send it to the provider's token or revocation endpoint — `client_secret_basic`
when the provider's metadata lists only that, `client_secret_post` otherwise — and sign-out leaves it where
you put it.

**A project's `.mcp.json`** server is read the way Claude Code reads it: its `oauth.clientId` and
`oauth.callbackPort` are used as above.

```json
{
  "mcpServers": {
    "phoebe": {
      "type": "http",
      "url": "https://phoebe.example.com/mcp",
      "oauth": { "clientId": "0oa1b2c3d4", "callbackPort": 8123 }
    }
  }
}
```

Without `callbackPort`, the redirect is a fresh `localhost` port each time, which works only with a provider
that accepts any loopback port (RFC 8252 §7.3) — the same as Claude Code.

## The rules a pasted or delivered address must pass

The address carries an authorization code, so it is treated like the Codex link
(`packages/daemon/src/lib/fleet-login/codex-link.ts`):

- It must parse as a URL with the flow's redirect address's exact scheme, host, port and path — which
  includes the authorization server's own segment — no credentials and no fragment.
- Its query may hold only `code`, `state`, `iss`, `scope`, `session_state` (and `error`,
  `error_description`, `error_uri` on a failure), each at most once.
- `state` must equal the flow's state, compared in constant time. The flow is **single-use**: it is
  consumed before the code is redeemed, so a second submission — including a replay — is refused.
- `iss`, when present, must equal the discovered issuer, and it must be present when the provider
  advertised `authorization_response_iss_parameter_supported`.
- A flow expires **ten minutes** after it starts.
- Every refusal is a sentence about the KIND of thing pasted. None quotes it.
- The value travels in a POST body, is never logged, never stored, never put in a response and never
  reaches the audit log.

## Where the tokens live

| Name                        | Store                                                        | Holds                                                                               |
| --------------------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `MCP_<NAME>_<HASH>_ACCESS`  | the secret store (`state/vault/vault.json`)                  | the access token                                                                    |
| `MCP_<NAME>_<HASH>_REFRESH` | internal (`store: 'secret'`, `state/mcp/oauth-secrets.json`) | the refresh token, when the provider issued one                                     |
| `MCP_CLIENT_<HASH>`         | internal                                                     | a client secret, when registration returned one                                     |
| the name you chose          | the secret store                                             | a [hand-registered client](#a-client-registered-by-hand)'s secret, by `${secret:…}` |

`<NAME>` is the component name upper-cased with every other character turned into `_` (at most 16
characters). `<HASH>` is 16 hex digits of SHA-256 over the component's exact name **and the server's
canonical address**, so `my-server` and `my_server` never share a token, and neither does one component
at two addresses. The derivation has one owner, `mcpOAuthSecretNames` in `packages/plugins/mcp/contract/rules.ts`, which
the fleet's materialiser and the daemon both call. The access token is an ordinary secret: it appears by
name in **Settings → Secrets**, it is redacted from transcripts, and no route returns it.

What is not secret — the issuer, the endpoints, the client id, the scope, the expiry — is kept in
`state/mcp/oauth.json`, which never holds a value from either store.

A server that signs in and holds **no** token yet is not written to a harness at all (a plain address would make Claude or
Codex meet a `401` and start its own login, whose redirect a phone cannot finish); it appears after the sign-in, at the next
start. A server added for every ferret is described in [mcp-scopes.md](mcp-scopes.md#add-for-every-ferret-machine).

## How an agent uses the token

The materialiser writes, for an `auth: oauth` server named `linear`:

- **Claude** (`.claude.json`):
  `"linear": { "type": "http", "url": "…", "headers": { "Authorization": "Bearer ${FY_MCP_LINEAR_<HASH>_TOKEN}" } }`
  — Claude Code expands `${VAR}` in an MCP server's headers from its own environment. The entry also carries a
  `headersHelper` that keeps the token fresh in a long-lived ferret ([below](#a-ferret-that-outlives-its-token)).
- **Codex** (`config.toml`): `[mcp_servers.linear] url = "…"` and
  `bearer_token_env_var = "FY_MCP_LINEAR_<HASH>_TOKEN"`.

and binds `FY_MCP_LINEAR_<HASH>_TOKEN` to `${secret?:MCP_LINEAR_<HASH>_ACCESS}` in the runtime's launch
environment. That is the store's optional reference: it is resolved like a settings component's `env`,
except that a token the store does not hold leaves the variable unset instead of refusing the launch. The
configuration file holds a variable NAME; the runtime's environment holds the VALUE (see the
[threat model](#what-this-does-not-protect-against)).

Both harness behaviours are INFERRED from their documentation, like the rest of the adapter table in
`packages/fleet/src/lib/account/adapt.ts`.

A server marked `auth: oauth` that has never been signed in — or has moved to another address since —
gets no variable at all, so the harness reports it unauthorised and the component reads **Needs
sign-in**. The launch still starts. A plain `${secret:NAME}` in a server's own `env` still refuses the
launch when the secret is missing, the store's ordinary rule.

The launch names each token by reference, and the store opens the references only as the runtime starts.
So a token can be signed out between the two. A **sign-out that races a launch never refuses it**, as
before 5.0, when the launch read the value once: the variable is simply left unset, and the server reads as
signed out. Nothing names the value.

## Refresh: on use, and ahead for a wrapper

A server with a [wrapper](#one-wrapper-per-server) is also renewed when its wrapper asks (at 80% of its token's life and after a
401). The rest of this section is the launch's renewal, which every sign-in still gets.

There is no timer in the sign-in service. When a runtime is launched, the launch environment asks the MCP sign-in service to
make the access tokens it is about to resolve current: any that expires within the next minute and has
a refresh token is refreshed first — in parallel across servers, and once per server however many
launches ask at the same moment — and the new tokens replace the old ones. A refresh answer is filed only if the
sign-in is still the same one when it lands; a sign-out or a new sign-in elsewhere in the meantime wins,
and the late tokens are revoked. A refresh that fails does not
stop the launch — the harness then reports the server as unauthorised, and the component reads **Needs
sign-in** — because one expired server should not keep an agent from starting. A refresh the provider
REJECTS (`invalid_grant`), or a stored endpoint that no longer passes the endpoint rules, marks the
sign-in as needing a new one.

## A ferret that outlives its token

**The bug.** The access token is resolved into the launch environment ONCE, at launch, and Claude expands
`${FY_MCP_<NAME>_<HASH>_TOKEN}` from that environment. An access token lives hours (Slack's lives twelve), a
ferret can live weeks, and `/mcp` reconnects with the same stale variable. From the first expiry on, every call
to that server failed with `MCP server "…" rejected the Authorization header in its config`.

**The fix, for Claude.** Both writers of a Claude `Authorization` header — a component signed in to from Ferretry
and a project server delivered as a local-scope entry (`McpLaunchParts`, [mcp-scopes.md](mcp-scopes.md#signing-in-to-a-project-server))
— also write a `headersHelper`, spelled once (`mcpTokenCommand`):

```json
"linear": {
  "type": "http", "url": "…",
  "headers": { "Authorization": "Bearer ${FY_MCP_LINEAR_<HASH>_TOKEN}" },
  "headersHelper": "fy mcp token FY_MCP_LINEAR_<HASH>_TOKEN"
}
```

Claude Code runs a server's `headersHelper` at connect time and again after an HTTP 401 on a tool call, then
reconnects and retries the call; the helper's JSON headers override the static ones. **The static header stays**
as the fallback for a Claude that does not run the helper (it then sends the launch-time token).

**`fy mcp token <variable>`** is that helper. It runs inside the ferret, asks the daemon, and prints EXACTLY the
headers object on stdout (`{"Authorization":"Bearer …"}`) and nothing else — a helper's whole stdout is parsed.
Outside a ferret it exits 2; when the daemon refuses it prints the daemon's sentence on stderr and exits 1.
It presents ONLY the ferret's own `fys_` session credential (`FY_SESSION_TOKEN`): `FY_TOKEN`, `--as-owner` and the host's admin token are never read for it, because the route refuses the owner and, in a ferret that also held `FY_TOKEN`, the shared rule would have sent that. With no such credential (missing, empty or without the prefix) it exits 2 with a plain sentence and sends nothing (`actsOnlyAsFerret`, `packages/cli/src/lib/credential.ts`).

**The route.** `POST /v1/ferrets/:ferretId/mcp/token`, body `{ "variable": "FY_MCP_…_TOKEN" }`, answer
`{ "variable": "…", "headers": { "Authorization": "Bearer …" } }` (`variable` echoes the NAME so the security log
can record it; the token is only in `headers`). `noStore`, `operator` minimum, `caller: any`, governed as `secrets.use`
— and then **only the ferret itself**: the handler requires the CALLER's credential to be the session credential of the
ferret the path names (`tokenClass: ferret`; the admin token with a session header is refused, because anyone holding that
token can write the header). A person, the warden, a paired device, another ferret and the admin token all get 403
`not_this_ferret`. The daemon works out what THIS ferret's launch holds right now (`McpLaunchParts.bindings`: its
runtime's profile and its folder's project, the same code as a launch, writing nothing and renewing nothing) and **only
then** renews the ONE sign-in the asked variable is bound to, and answers it. The bindings are what the launch would hold
NOW: a server added to the profile after the ferret launched is answerable before any restart, and one removed is not. A
request for a variable the launch does not hold starts no provider work at all. The route is budgeted per ferret (30
requests a minute, refusals included; the 31st is 429 `too_many_requests`) and reads at most 1 KiB of body:

| Answer                        | When                                                                                                                         |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| 200 headers                   | the ferret's launch binds the variable (a component, or a signed-in, not-disabled project server)                            |
| 404 `not_this_ferrets_server` | it does not: a ferret cannot ask for a server its own launch did not hold (no provider is asked)                             |
| 429 `too_many_requests`       | this ferret used its budget; wait a minute                                                                                   |
| 409 `mcp_needs_sign_in`       | the provider rejected the refresh, or no token is stored: the owner must sign in to that server again (`fy mcp ls` shows it) |

An error never carries provider text or the token. The security log records the ferret and the variable NAME
(`secrets.used`, `mcp-token`), never the token.

**The boundary does not move; it extends in time.** A ferret can already read the token in its own environment (the
[documented GAP](#what-this-does-not-protect-against)). This route hands it ONLY that same token, renewed. It names
no secret (the variable must match `^FY_MCP_[A-Z0-9_]+_TOKEN$`), serves no other ferret, and is the **one named
exception** to "no route returns a secret value": the Vault gives MCP the value back only through
the Vault's `MintedValueReader` (`mintedValueOf`), for a secret MCP itself minted ([secrets.md](secrets.md#the-one-exception-a-running-ferret-gets-its-own-renewed-mcp-token)).

**Codex and every other harness without a `headersHelper` — closed while the gateway is on.** A signed-in server is given to such a harness (Codex, the
env-variable ones such as Kiro, every ACP one) only as its wrapper's plain address, and the wrapper renews, so nothing is read
once at launch and no restart is needed after the token's lifetime. A legacy `/sse` server has no wrapper, Codex speaks no SSE and
a variable cannot be renewed, so it is **left out** of those launches (Claude keeps its `/sse` helper path above). Proved with the
real `codex` and Ferretry's own ACP harness: `tests/integration/codex-wrapper-e2e.test.ts`, `acp-wrapper-e2e.test.ts`
(a token that dies mid-session, the next call works) and `tests/unit/launch-harness-matrix.test.ts` (the manifests' registered
harness keys, including `ferretry-free` and `ferretry-strict`, through their own final config writers or ACP converters).
Public legacy SSE servers are omitted too. Their inventory rows say "left out: this harness cannot renew an /sse sign-in";
they are ineligible before name and duplicate arbitration, so they cannot hide a usable server. Codex gets a pinned disabled
placeholder so its repository file cannot enable an omitted server again.

**A ferret that signed in too late is listed, never restarted for you.** When a sign-in finishes, a parked wrapper comes
back or a wrapper moves port, MCP says which running ferrets hold no grant for the server (`mcp.ferrets-behind`, names
only). The Warden lists them in its status (`GET /v1/warden/status`, `mcpOutdated`: ferret and server names, owner reads
only), the owner's interactive ferrets included, for as long as each runs and still misses the server. A row goes ONLY
when the ferret stops, launches again (a restart or a new start reads what is signed in), or the server's connection is
gone. While the server needs a new sign-in its rows are kept and not shown, and they show again after the sign-in: those
are the ferrets the list is for. When MCP's connections cannot be read, nothing is dropped and nothing is hidden. The list
is kept in the Warden's state, so a daemon restart forgets nothing. While one running ferret's bindings cannot be read
(a Codex ferret whose folder was removed), the event repeats every 30 s; the list stays right, Warden writes only when an
event adds a row, and the cost is repeated reads. **Listing does nothing else**: the
Warden does not restart, move, ask or message anybody for it. Restart the ferret with the existing Restart. Restarting
them by themselves at a quiet moment (proof case 12) is a later piece.

## One wrapper per server

**Owner decision, 16 December:** one wrapper per server, not one merged server. Each signed-in remote server keeps its own
name and entry; the ferret calls a small program of Ferretry's, which holds the token, adds it to every call and asks for a
new one ahead of its expiry. The ferret never has the token.

```
ferret ──(its own credential, in the address)──▶ wrapper:linear ──(Authorization: Bearer <token>)──▶ the server
                                                       ▲
                          control channel: stdin/stdout of the child ◀── the daemon (the Vault is the source of truth)
```

**What the ferret is given.** The server's entry, under the server's own name, at the wrapper's address —
`http://<host>:<port>/w/<credential>` — and nothing else: no `Authorization` header, no `headersHelper`, no
`bearer_token_env_var`, no `FY_MCP_…_TOKEN` variable, no `${secret…}` binding. Claude, Codex and the ACP writers all read
it as the plain address it is. The credential is 32 random bytes, **minted per launch and per server**, is not the server's
token and opens nothing but that wrapper. A new launch of the same ferret is given a new credential and its earlier one stops
opening anything at once; a server the new launch does not hold ends that ferret's grant on it; and every grant ends when its ferret
stops ([below](#grants-that-last-and-end-on-time)).

**Codex repository names.** Codex merges a trusted repository's server tables recursively into its home and command-line
tables; an empty header table does not erase the repository's headers. A wrapped repository server therefore gets a separate
`<name>-wrapped` name (repeat the suffix until no catalog, repository or effective runtime-settings server claims it), while its original name is
pinned disabled at `http://localhost.invalid/`. The alias keeps the original server's screen-review identity. No project auth
key can merge into that alias: this covers `http_headers`, `env_http_headers`, `bearer_token_env_var`, `http_headers_helper`,
`auth`, `oauth`, `oauth_resource` and `scopes` in the
[Codex 0.170.0 schema](https://github.com/openai/codex/blob/rust-v0.170.0/codex-rs/core/config.schema.json).
The real-Codex merge proof checks the effective active server, rather than just the generated launch parts
(`tests/integration/codex-real-merge.test.ts`). The visible Codex tool/server name changes for those wrapped repository entries.
Codex contributes names from its selected, merged settings and kept MCP configuration flags through `mcp.launch-names`;
MCP reads no private settings values. Disabled settings tables reserve their names too, keeping aliases stable when enabled.
If settings acquire an alias name during a launch, that settings server wins: Codex omits the marked repository wrapper
from both its home and argv, keeps the original name disabled, and logs the omitted name once. The inventory gives the
original definition the reason `left out of this launch: settings now own its wrapper name`. Home, argv and the launch's
settings record share one selected-settings snapshot; later edits apply on the next launch.
With the gateway off there is no wrapper and so no alias: the repository server runs under its own name, pinned at its approved
address with its launch-time `bearer_token_env_var`, and headers its own table declares (an `Authorization` included) still merge
into it. Its Codex tool ids therefore change when the switch does, from the next launch.

**What the wrapper does.** It is its own process (`fyd --plugin-child mcp-wrapper`, a declared worker of this plugin), **outside the daemon's loop**,
started **in this machine's Tail host** when it is up (a child of the host, which ends it when the host ends) and otherwise by
the daemon's own launcher through the kernel's spawn port. The daemon chooses at every start; a wrapper lives out its life where it
started, and a host that goes away has exited every wrapper it started, so the lane's own restart rule starts the next one on the
fallback. A call to `/w/<credential>` is accepted only for
a credential the daemon granted: the daemon hands the wrapper only the SHA-256 **digest** of each credential (the credential itself
exists only in the ferret's own launch config), and the wrapper hashes the one in the call and looks it up; it is sent to the server's own address
with `Authorization: Bearer <token>`. Only MCP's transport headers (`accept`, `content-type`, `mcp-session-id`,
`mcp-protocol-version`, `last-event-id`, `user-agent`) cross, so a ferret cannot choose its own `Authorization`. A
redirect is never followed (the token must not follow one), a call over 8 MiB is refused, and the server's `set-cookie` and
`www-authenticate` are not passed back. A **slow server only slows its own wrapper**: every call to the server happens
inside that process, and nothing in the daemon's request path awaits it.

**The token's path — the whole of it.**

1. The token lives in the Vault, written there by the sign-in (the refresh token in MCP's sealed document, as before).
2. When a wrapper starts, and whenever it asks, the daemon reads the access token back through the Vault's one getter
   (`mintedValueOf`, only for a secret MCP itself minted: [secrets.md](secrets.md#the-one-exception-a-running-ferret-gets-its-own-renewed-mcp-token))
   and sends it as a `token` line on the wrapper's **stdin**, with its expiry when the provider gave one.
3. The wrapper keeps it **in memory only**. It is never in the wrapper's argument list or environment (the child is started with
   neither: the server's address, where to listen and the token all arrive on stdin), never written to a file, and never
   logged (the wrapper writes nothing to stderr but one fixed sentence when its channel fails, and the daemon drops stderr).
4. It asks the daemon for a new token (a `renew` line on stdout) after **80% of what is left of the token's life** (never
   sooner than 30 s after the last, so a provider that hands the same expiry back is not asked in a loop), and **once** after a
   401 from the server, then retries that call once. The daemon renews through the sign-in service
   (`McpOAuthService.renewAhead`, which renews NOW rather than waiting for the one-minute margin of a launch) and hands the
   result back the same way. Renewal never leaves the daemon's sign-in service and the Vault; the wrapper never holds a refresh token.
5. A sign-in the provider rejected (or one with no token held) is passed on as `unavailable`: the wrapper forgets the token
   and answers every call with a sentence telling the owner to sign in again ([as a 503, not a 401](#the-sign-in-again-answer)).

**Where it listens.** `config/mcp-wrappers.yaml` — `host` (default `127.0.0.1`), `port` (default `0`: the system picks one
and the daemon remembers it, so a restarted wrapper keeps the address a ferret already holds) and `advertise` (the host a
ferret dials when it is not the one the wrapper binds). The link from ferret to wrapper is a network address from the first
day, so a ferret on another machine can reach a wrapper on this one; choosing a host beyond loopback is a loosening and is
held for the owner like any other (the credential in the address is then the only gate, so it should travel over a network
you trust). The wrappers now run in the Tail host; that changed where they run, not how a ferret calls them.

**Supervision.** The daemon restarts a wrapper that stops, a second after it stops and on the same port. **Three stops in
ten minutes park it**: nothing more is started, the server's row reads **Wrapper stopped** with the reason (`wrapper` on the
sign-in connection, `GET /v1/mcp/auth`), and the server is left out of new launches rather than ever being written with a
token instead. Signing in to the server again tries once more. A wrapper that does not say it is listening within 10 s is
stopped and counts as one of the three. A wrapper leaves by itself when its stdin closes, so it cannot outlive the daemon or its host.
**A parked wrapper heals itself once:** when the ten-minute crash window has passed, the next sweep gives it ONE more start (at most once
per window). If it listens, it is running again and the ferrets that missed it are named ([below](#grants-that-last-and-end-on-time));
if it stops again it stays parked with the same words, and is tried again after another window. Signing in again still unparks it at once.

**Ending a wrapper.** A sign-out does not tell the wrapper to forget its token: it **ends** the wrapper (kills it and waits until it is
gone), then starts a new one on the same port with no token, which answers "sign in again". A token the daemon was fetching for the old
sign-in when the sign-out happened is dropped. The sign-out answer is not given while the old wrapper may still hold a usable token: if it
cannot be confirmed gone within 5 s the answer says so and the ending is retried until it is. A kill is never taken for an exit: a
launcher's `exited` settles with a real exit code when the process is gone (in the Tail host, the host's own word or the host going
away), so a replacement does not start beside the old wrapper. A ferret that asks for an address while the old wrapper is being ended
waits for the end. A Tail host that does not answer within 5 s settles `exited` with `'unconfirmed'` ("I do not know"). The server
stays parked with that reason until the host confirms the old wrapper's exit or the host itself has exited; neither a sign-in nor a
scheduled retry starts a replacement beside it. Boot cleanup runs even when no grants were restored, and a refused reset is retried.

**What this does not cover — declared.**

- **A legacy `/sse` address** has no wrapper yet (the SSE transport names a second endpoint the wrapper would have to
  rewrite): Claude keeps the token variable, the header and the helper above, with the GAP they carry; every other harness is
  given no `/sse` server (see [Codex and every other harness](#a-ferret-that-outlives-its-token)).
- **A project server** (`.mcp.json` at a project root) keeps the same path for now.
- **stdio servers** (a program Ferretry starts) are a follow-up: their secrets are still the child's environment.
- **A daemon restart** is [closed](#grants-that-last-and-end-on-time): the wrapper comes back on its port with the running ferret's grant. What
  it does not cover: a ferret that stopped while the daemon was down gets nothing back (by design), and a server signed out while the daemon
  was down is restored without a token and answers "sign in again".
- **A daemon run from source** cannot start a wrapper through its own launcher (the spawn guard allows `$daemon` only as
  `--plugin-child`, which a compiled `fyd` runs): that wrapper parks and says so. In the Tail host a wrapper started from source runs the
  module by path, with the host's own executable: trust is whoever can replace that executable, as for the daemon. The same limit as the voice host.
- **The wrapper's network reach** is the one server it was told. It is a child of the daemon, so the kernel's network
  permission does not see its calls; what bounds it is that the daemon only ever gives it a signed-in server's own address.
- **Anything that can read the wrapper's memory or its stdin pipe** (the same user, `ptrace`) can read the token, as it could
  read the daemon's. What the wrapper removes is the agent's reach: a ferret's shell inherits its own environment, and the
  token is no longer in it.

### Grants that last and end on time

A **grant** is one launch's right to call one server's wrapper: the digest of the credential that launch was given. (Piece 20 of the
Warden plan; the design is limits.mdx cases 10 to 12.)

- **One committed launch, one credential.** Preparing a launch adds a fresh credential per wrapped server while the running launch's
  credential keeps working. Only the replacement's durable commit ends the earlier grants, including servers it was **not** given.
  A refused or failed replacement leaves the running ferret's access intact. The committed identity binds the runner handle and
  durable launch-record instant. Commit also checks the prepared harness, runtime and folder; the sweep compares the committed identity
  and current server bindings and revokes only when both the digest and inspected launch identity still match. A `stopped` event for
  the old pane preserves the live prepared attempt. A late stopped event cannot revoke a newer launch proved to be running.
- **The sweep.** Every 30 seconds (a kernel job, never on a call path) the daemon ends every grant whose ferret is not running and every
  grant on a server its launch no longer holds, even when the `ferrets.changed` event that said so was dropped. A grant ends **within 60
  seconds** (two sweeps) of its ferret stopping, moving or the server being signed out; a sign-out still ends the wrapper at once. A grant
  younger than one sweep is kept (its launch may not be recorded as running yet), and a launch the sweep could not read ends nothing (a failed read
  never takes a working ferret's access away).
  Before judging grants, the sweep reconciles any matching durable launch receipt whose commit hook was missed. An in-flight
  preparation is kept for at most five minutes; a superseded or expired attempt loses its grants, and removal abandons it at once.
- **Saved, as digests only.** `state/mcp/wrapper-grants.json` (`0600`, written atomically, never reachable by a ferret) holds, per grant, the
  server's name, the SHA-256 of its address, the ferret, the committed launch identity, the digest of the credential and when it was given, and, per server, the port its
  wrapper listens on. **No credential, no token and no server address is in it**, so a leaked file opens nothing (a credential is 32 random
  bytes; its digest cannot be walked back). A file that will not read is treated as **no grants at all** (fail closed: nothing is restored
  that nobody can vouch for), said once in the log, and the ferrets that held one need a restart. This narrow refusal leaves MCP's
  launch hooks, routes and sweep available and restores no remembered ports. Uncommitted grants are never saved.
- **A daemon restart no longer strands a running ferret.** At boot the daemon reads the file, drops every grant whose ferret is not running
  (or whose committed launch changed, no longer binds that server, or whose server is gone or answers at another address), ends any wrapper a Tail host still runs from the daemon it replaced
  (`mcp.wrapper.reset`, before the first start, so nothing holds a port or a token the daemon does not know about), and starts a wrapper for
  each server that still has a running ferret behind it, **on the port it had, holding that ferret's grant**, and hands it the token. The ferret's
  address works again within seconds, with no restart of the ferret. While initial grant replay is incomplete, every call answers
  503 with a JSON-RPC error, never 401: a listening wrapper cannot yet judge credentials. The daemon sends `granted` after replay;
  only then can an unknown or revoked credential get 401. If the daemon ended between preparation and commit, the pending
  credential is not restored: that running ferret is listed in `McpFerretsBehind` (`moved`) instead of silently losing the server.
- **A port someone else took.** A wrapper that cannot listen on its remembered port (another process holds it) says so and exits **without
  having been handed anything**; the daemon starts it on a new port (a port the owner fixed in `mcp-wrappers.yaml` cannot move, so that one is
  a crash like any other), ends the credentials that used the old address, and publishes `McpFerretsBehind` listing the running ferrets
  whose launch would carry the server but who cannot reach it. It is never two wrappers for one server, and the token is never sent to a
  process the daemon did not start. The old digest is never installed on the replacement; the affected ferret ids remain until the event that names them is published.
- **Sign-out and refusal differ.** Explicit sign-out ends and persists the end of every grant for that server. A later sign-in lists
  its running ferrets in `McpFerretsBehind` (`signed-in`). A provider refusal keeps the grants and their addresses; after re-sign-in
  the fresh token flows to the running wrapper. Refusal evidence stays until publication so a harness that dropped the server is caught up too.
- **A changed upstream address.** The old lane is retired and its grants cleared. A replacement starts only after confirmed exit.
  A Tail timeout or an unconfirmed exit leaves the server out of that launch; a later request can retry after the old process really ends.
- **`McpFerretsBehind { server, reason, ferrets }`** (reason `signed-in`, `unparked` or `moved`) is all that MCP does about a ferret that is behind: a finished
  sign-in (not a renewal), a parked wrapper that came back, or a wrapper that moved. The ferrets are ids (no token, credential or address). What
  to do about them is not MCP's: Warden only lists them (the owner or the lead restarts a ferret with the existing Restart); with no Warden the
  ferret keeps running without that one server until its next start.

### The sign-in-again answer

When a wrapper holds no token it can use (the sign-in was refused, or none is held), it answers a call with **503 and a JSON-RPC error whose
message tells the owner to sign in again** (`retry-after: 30`). It does **not** answer 401. Measured with the real `claude` CLI 2.1.353
(`tests/integration/wrapper-claude-sign-in-again.test.ts`, one fake server per answer, a scrubbed home, nothing else configured):

| The wrapper answers      | What Claude does                                                                                                               | What the wrapper sees                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| **401**                  | reports `Failed to connect — Dynamic Client Registration rejected (HTTP 401)`: it starts **its own OAuth** against the wrapper | `GET /.well-known/oauth-protected-resource…`, `oauth-authorization-server`, `openid-configuration`, `POST /register` (twice) |
| **503** + JSON-RPC error | reports `Failed to connect — HTTP 503`; opens no OAuth                                                                         | only the MCP call itself (`POST /w/<credential>`)                                                                            |

After the token is back (the same address, the same Claude config) a fresh `claude mcp list` shows the server **Connected** and the wrapper sees no
OAuth path. A 401 would have Claude register itself with an authorization server that does not exist and mark the server as needing its own sign-in,
which nothing in Ferretry can complete. A 401 is still the answer for an address Ferretry never gave this ferret (a revoked or unknown credential): nothing
can heal that one. **Not measured:** how a LONG-RUNNING interactive Claude session retries a server that failed while its token was missing (this needs a
logged-in session); the list built from `McpFerretsBehind` is what shows which ferrets a harness that gave the server up leaves behind (restart them by hand).

### The sign-in-again request

A server that cannot be reached for want of a sign-in never blocks a start (limits.mdx cases 10 and 11). A launch **leaves the server out** and the
ferret starts with every other tool; MCP raises **one request** for the server, on the agenda, about the machine: _Sign in again: <server>_ (a daemon
task, the way the evening request is raised). The request is raised in two situations:

- a launch left the server out because **no token is held** for it, or
- the provider **truly refused** to renew its sign-in (`invalid_grant`: the sign-in is marked as needing a new one).

A transient failure (no network, a timeout, a 5xx or rate limit), a missing local refresh secret and a locally rejected endpoint are **not** provider refusals and ask nothing. A retryable recovery with no access token leaves the server out without asking for another sign-in.

**One request per current need.** One reconciler derives the desired requests from current profile bindings and the sign-in store: a bound server needs sign-in when its current generation has a confirmed provider refusal, or when no access token is held and no refresh is possible. Launches and OAuth changes only trigger a debounced pass; they never queue desired state. The reconciler also runs at boot and every 60 seconds.

Asks is matched to that desired state under idempotent (server, refused-or-unsigned kind, sign-in generation, sequence) raise keys. Requests for signed-in, replaced or removed servers are withdrawn; a failed raise or close simply retries on the next pass. Prefix scans recover accepted raises even if saving their ids failed. Signing in during a pass cannot leave an old request alive after the next pass.

`state/mcp/sign-in-asks.json` contains an index of open request ids, suppressions for exact need keys, and one durable counter per server. Before Ferretry automatically withdraws an open request, it saves the next counter value; a crash before close converges on the next pass. Unbinding and rebinding an open need raises one fresh request. An owner dismissal or snooze does not advance the counter, so unbinding and rebinding the same dismissed need stays silent. Explicit sign-out after a refusal changes its kind to unsigned and starts a fresh need. _Not now_, snoozed or dismissed requests stay suppressed for that exact need, including after restart. A new successful sign-in has a new flow identity even when the clock repeats or rolls back, so a later refusal can ask again. An unreadable source or index raises nothing. A ferret that cannot be read (a deleted worktree, an unreadable or changed `.codex/config.toml`) never stops the pass: it is said once in the log (ferret id and a reason word, no content) and the pass is PARTIAL while it lasts. In a partial pass an open request for a project server is withdrawn only on positive evidence (a sign-in is now held, or its generation or kind changed); "no readable ferret binds it" is not evidence, so the request stays and its counter does not advance, also on the first pass after a restart. Machine servers behave as in a full pass, new requests are still raised for what could be read, and the first full pass converges. An unreadable ferret list or unreadable profile bindings still end the pass without changes. A launch and a renewal never wait for Asks. There is no OAuth notification outbox or episode ledger.

### The off switch

`enabled: false` in `config/mcp-wrappers.yaml` (default `true`) turns the gateway off. **Turning it off is a loosening**, so a write by an agent is held
for the owner and the on setting stays in effect until the owner confirms (a token is back in a ferret's environment, which is exactly what the wrapper
exists to prevent). While it is off:

- a **new launch** carries a signed-in server the old way: Claude gets the variable, the `Authorization` header and the `headersHelper` renewal, Codex gets
  `bearer_token_env_var`; an **ACP** harness, which can read neither, has the server **left out** (never written with a token it cannot read, never
  written as a plain address that answers 401). No wrapper is started for the launch;
- **running wrappers keep serving the grants already handed out** until their ferrets end: the sweep does not end a grant for want of a launch to compare
  it with, and a wrapper that no ferret holds any more then stops;
- no ferret is named in `McpFerretsBehind` for a server the gateway no longer carries.

Turning it on again changes the next launches only.

The token helper is authorized from preparation evidence containing only names in `state/mcp/token-bindings.json`. At preparation completion MCP saves one row: ferret, a unique attempt id (a random id, never the wrapper counter, which restarts with the daemon), preparation start, previous launch identity, subject digest and direct-token bindings (or an empty replacement row when older evidence exists). The subject digest is the ferret, its harness and its folder; the runtime is left out because a runtime rename rewrites it on running ferrets with no relaunch, and a move to another runtime is a relaunch that saves its own newer row. Each helper read selects the LAST SAVED matching-subject row (saves of one ferret are serialized, so array order is save order, never the clock) at or before the current durable launch timestamp, within the five-minute preparation window, and whose previous launch differs from the current one; pruning keeps that row and the rows saved after it. Reads, sweeps and commits never write helper history or replay grant promotion. Current scope and sign-out still apply. An unfinished newer preparation leaves the running launch's helper unchanged. A save failure is logged once and fences, in memory, every row saved before it from the launches that follow it (by launch identity and save order, not the clock), without blocking the launch. After a daemon restart that fence is lost: an older same-subject row within the five-minute window may answer for the replacement, and the subject no longer names the runtime, so the same residual covers a move to another runtime; this bounded residual does not bypass current scope or sign-out. Missing or unreadable evidence authorizes nothing.

### What the wrapper protects against

Protects against:

- **An agent reading the server token** — it is never in the ferret's environment, argument list, files or config; the ferret holds one per-launch
  credential that opens one wrapper.
- **An agent using another ferret's, or an ended launch's, access** — credentials are per launch and per server, revoked on the next launch, stop,
  move or sign-out; the sweep bounds a missed event to 60 seconds; the wrapper and the saved file hold digests only.
- **An agent steering the token elsewhere** — one fixed upstream, no sub-path, no redirect followed, no client `Authorization`, `Cookie` or `Host`.
- **A slow or hostile server stalling the daemon** — every call to the server is in the wrapper's own process.
- **A stolen grant file** — digests of 32 random bytes; it opens nothing.
- **Burning the refresh token** — renewal is single-flight in the sign-in service; the wrapper never holds a refresh token.

Does **not** protect against (declared):

- **Same-user processes** — they can read the wrapper's memory or stdin pipe, or the ferret's config file (and so its credential), as they can the daemon's.
- **A local process taking over a remembered port** during the one-second restart window of a multi-user host: it sees call bodies and the ferret's
  credential, never the server's token.
- **A bind beyond loopback** (an owner-held loosening): the credential in the address is then the only gate, over plain HTTP.
- **The gateway switched off or a server it does not wrap** — a `/sse` address and a stdio server's `env` secrets keep their own paths.
- **Account substitution by whoever holds `fleet.configure`** — re-sign-in after a provider refusal can serve the surviving grants under
  the new account. Explicit sign-out ends those grants; a sign-in after it needs a fresh launch credential.

## Governance

| Route                                     | Capability / axis                     | Audited as                                                    |
| ----------------------------------------- | ------------------------------------- | ------------------------------------------------------------- |
| `GET /v1/fleet/mcp-auth`                  | `fleet` / use                         | —                                                             |
| `POST /v1/fleet/mcp-auth/:component`      | `fleet` / configure                   | `fleet.configured` `mcp-sign-in`, subject = name              |
| `POST /v1/fleet/mcp-auth/flows/:flowId`   | `fleet` / configure                   | `fleet.configured` `mcp-sign-in-finish`, + name               |
| `DELETE /v1/fleet/mcp-auth/flows/:flowId` | `fleet` / configure                   | `fleet.configured` `mcp-sign-in-cancel`                       |
| `DELETE /v1/fleet/mcp-auth/:component`    | `fleet` / configure                   | `fleet.configured` `mcp-sign-out`, subject = name             |
| `POST /v1/mcp/auth/:component/refresh`    | `fleet` / configure                   | `fleet.configured` `mcp-refresh`, subject = name              |
| `POST /v1/ferrets/:ferretId/mcp/token`    | `secrets` / use, and only that ferret | `secrets.used` `mcp-token`, subject = ferret, + variable NAME |

(The route above answers only for the sign-in variables a launch still binds: **a wrapped server binds none**, so it
answers 404 `not_this_ferrets_server` for one.)

`:component` is a component's name, or a project server's subject (`<name>..<project key>`,
[mcp-scopes.md](mcp-scopes.md#signing-in-to-a-project-server)).

Starting and finishing a sign-in binds this fleet to an account at a provider, which is the same risk
the harness sign-in carries — account substitution — so it takes the same gate: `fleet`/`configure`,
which a caller off this host passes only behind the passkey unlock. A relayed caller is remote by the
carrier rule in [grants.md](grants.md), so a phone through the relay always meets the unlock. The audit
entries carry the component name, the flow id and the outcome — never an address, a code or a token,
because an audit rule can read only path parameters and named response fields.

## Security properties, and the tests that hold each

Paths are under `packages/daemon/tests/` unless they name another package.

| Property                                                                                                                                                                                 | Test                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PKCE S256 (RFC 7636 Appendix B vector), state and verifier shape                                                                                                                         | `unit/mcp-oauth/pkce-tokens.test.ts`                                                                                                                      |
| Discovery order, issuer match, S256 required, https/loopback rule, private literals incl. mapped/CGNAT                                                                                   | `unit/mcp-oauth/discovery.test.ts`                                                                                                                        |
| A callback address is checked strictly, `iss` required when advertised, no refusal quotes it                                                                                             | `unit/mcp-oauth/callback.test.ts`                                                                                                                         |
| Single-use state, expiry, replay refused                                                                                                                                                 | `unit/mcp-oauth/service.test.ts` › "finishing a sign-in"                                                                                                  |
| H1: a moved component's launch names a secret nobody holds; nothing is sent                                                                                                              | `unit/mcp-oauth/service.test.ts` › "H1: …", `integration/mcp-oauth/mcp-oauth-routes.test.ts` › "H1: …", `packages/fleet/tests/unit/account-adapt.test.ts` |
| M1: a code at another provider's path cannot finish the flow; `iss` required when advertised                                                                                             | `unit/mcp-oauth/service.test.ts` › "M1: …"                                                                                                                |
| M2: no sign-in to a plain-HTTP remote server                                                                                                                                             | `unit/mcp-oauth/service.test.ts` › "M2: …", `packages/fleet/tests/unit/account-schema.test.ts`                                                            |
| M4: the refresh token is not usable through `use` or `${secret:}`                                                                                                                        | `integration/mcp-oauth/mcp-oauth-routes.test.ts` › "M4: …"                                                                                                |
| A running ferret gets its own server's renewed token, and no other ferret, person or warden does; an unknown variable is 404, a rejected sign-in 409                                     | `packages/plugins/mcp/tests/unit/ferret-token.test.ts`, `packages/plugins/mcp/tests/integration/ferret-token-e2e.test.ts` (real `claude`, real `fy`)      |
| Both writers of a Claude Authorization header also write the `headersHelper`, keeping the static header                                                                                  | `packages/plugins/mcp/tests/unit/launch-renewal.test.ts`, `launch-bearer-render.test.ts`                                                                  |
| A request for a variable the ferret does not hold starts NO provider work; only the one bound sign-in is renewed; a per-ferret budget and a 1 KiB body cap                               | `packages/plugins/mcp/tests/unit/ferret-token-renewal.test.ts`, `ferret-token.test.ts`, `project-launch.test.ts`                                          |
| Only the MCP plugin may declare `revealMinted`: the kernel's boot refuses any other, with the Vault required, optional or absent                                                         | `packages/core/kernel/tests/integration/host/reveal-minted.test.ts`                                                                                       |
| The Vault reads a value back only for a plugin that declares `revealMinted`, and only what that plugin minted                                                                            | `packages/core/vault/tests/unit/daemon/minted-value.test.ts`                                                                                              |
| M5: concurrent launches spend the refresh token once                                                                                                                                     | `unit/mcp-oauth/service.test.ts` › "M5: …"                                                                                                                |
| A sign-out (or a new sign-in elsewhere) during an in-flight refresh is not undone by it                                                                                                  | `unit/mcp-oauth/service.test.ts` › "M-A: …", "L-A: …"                                                                                                     |
| The registration cap never evicts the live sign-in's registration                                                                                                                        | `unit/mcp-oauth/service.test.ts` › "L-B: …"                                                                                                               |
| No token in any response, console line, audit entry or state file, end to end on loopback                                                                                                | `integration/mcp-oauth/mcp-oauth-routes.test.ts` › "…and leak no token anywhere"                                                                          |
| A ferret's earlier launch credential is refused and the server never contacted; the wrapper and the grant file hold digests only                                                         | `packages/plugins/mcp/tests/unit/wrapper-grants.test.ts`                                                                                                  |
| A grant ends within 60 s of its ferret stopping or the server leaving its launch, even with the event dropped                                                                            | `packages/plugins/mcp/tests/unit/wrapper-keep.test.ts`, `wrapper-feature.test.ts`                                                                         |
| A restart keeps a running ferret's address working; a stopped ferret's grant is not restored; a taken port moves the wrapper without handing it the token                                | `packages/plugins/mcp/tests/integration/wrapper-restart.test.ts`                                                                                          |
| A parked wrapper gets exactly one more start per window; a Tail host is cleared of an earlier daemon's wrappers before the first start                                                   | `packages/plugins/mcp/tests/unit/wrapper-grants.test.ts`, `tail-link-wrapper.test.ts`, `tail-wrapper-host.test.ts`                                        |
| A server with no token never blocks a start and raises ONE request after three launches and a daemon restart; a refusal raises one, a second in the episode none; a sign-in withdraws it | `packages/plugins/mcp/tests/unit/sign-in-asks.test.ts`, `tests/integration/sign-in-asks-launch.test.ts`                                                   |
| Gateway off: the token path for Claude and Codex, the server left out for ACP, running grants kept, and turning it off is a held loosening                                               | `packages/plugins/mcp/tests/unit/launch-wrapped.test.ts`, `wrapper-config.test.ts`, `wrapper-feature.test.ts`                                             |
| "Sign in again" is a 503 that leaves Claude no OAuth of its own and the server reconnectable (a 401 does the opposite)                                                                   | `packages/plugins/mcp/tests/integration/wrapper-claude-sign-in-again.test.ts` (real `claude`)                                                             |
| Every act needs the unlock from a remote device and never reaches the service before it                                                                                                  | `unit/runtime/mounts/unlock-gate.test.ts` › "the MCP sign-in behind the unlock"                                                                           |
| The materialised runtime config holds a variable name, never a value                                                                                                                     | `packages/fleet/tests/unit/account-adapt.test.ts`                                                                                                         |
| Registration asks the way Claude Code does, retries a 4xx at most four ways, never a 5xx                                                                                                 | `unit/mcp-oauth/registration.test.ts`, `unit/mcp-oauth/service.test.ts` › "registering the way real clients do"                                           |
| A registration refusal says the host, status and provider reason, with credential-shaped text masked                                                                                     | `unit/mcp-oauth/registration.test.ts` › "providerText", `integration/mcp-oauth/mcp-oauth-routes.test.ts` › "…refuses every registration…"                 |
| A secret registered for `client_secret_basic` is sent as Basic on the code, refresh and revoke requests                                                                                  | `unit/mcp-oauth/service.test.ts` › "…client_secret_basic…"                                                                                                |
| A hand-registered client registers nothing; its secret is read by name and survives sign-out                                                                                             | `unit/mcp-oauth/service.test.ts` › "a client registered by hand", `packages/pwa/tests/integration/mcp-project-sign-in.test.ts`                            |
| A client secret in configuration is only ever a `${secret:NAME}` reference                                                                                                               | `packages/fleet/tests/unit/account-schema.test.ts`                                                                                                        |
| No answer names the host and the transport's code, never the address                                                                                                                     | `unit/mcp-oauth/service.test.ts`, `integration/mcp-oauth/mcp-oauth-routes.test.ts` › "…a dead host…"                                                      |

## What is not built

- **Keeping the access token out of the agent's environment — GAP.** See the threat model.
- **A legacy `/sse` server for a harness other than Claude** is left out, not renewed ([above](#a-ferret-that-outlives-its-token)); a Codex ferret's wrapped server needs no renewal of its own.
- **A token's lifetime with the gateway off — GAP.** A Codex ferret, or one of a harness that reads the token from a variable, reads it once at launch: it loses that signed-in server when the token expires, until it relaunches ([above](#a-ferret-that-outlives-its-token)).
- **Project servers across a daemon restart — GAP.** A server declared in a project file is restored only when it can still be resolved at boot
  (it is found through the sign-in service's own server list); one that cannot is not restarted and its ferrets are behind until they restart.
- **The token helper after a failed evidence save and a daemon restart — GAP.** The in-memory fence is lost, so for five minutes an older row of the same ferret, harness and folder may answer for the replacement launch, including one on another runtime. Current scope and sign-out still apply.
- **A clock step back between preparation and launch — GAP.** The row's preparation time is then later than its launch, so that row no longer answers: the launch gets no token helper until it relaunches, unless the ferret's PREVIOUS launch was prepared less than five minutes earlier, in which case that earlier row answers for it (a quick relaunch with different bindings after a clock step back in those seconds). Current scope and sign-out are still checked.
- **A Codex repository server whose wrapper name settings take during its launch — GAP.** The ferret starts without that server and the inventory says so, but its unused grant stays until the ferret stops and the behind list does not name it. A relaunch fixes it.
- **Project-server requests while a ferret cannot be read — GAP.** A request whose only binder is the unreadable ferret stays open (it is not withdrawn on "nobody binds it") until that ferret is readable again or the sign-in is held; it can outlive its binding by that long. The server must still be listed from a readable repository file: if the unreadable ferret's deleted worktree was the only folder declaring it, the server is no longer listed, its request is withdrawn in that partial pass, and it is raised once more if the file returns.
- **A local process taking over a wrapper's remembered port — GAP.** During the one-second restart window a process on the same host that grabs the loopback port the wrapper remembered could read the ferret tool-call bodies and the per-ferret credential sent to it, and answer as the server (the upstream token is never exposed to it). It matters on a multi-user host; a single-user machine has no such process.
- **A project server's hand-registered client SECRET — GAP.** Claude Code keeps it in its own keychain,
  out of `.mcp.json`, where Ferretry cannot read it; a project server's `oauth.clientId` works as a public
  client only. Give the server a Ferretry component with `oauth.clientSecret` instead.
- **Claude's `oauth.authServerMetadataUrl` and `oauth.scopes` — not read.** Discovery and the server's own
  challenge decide those.
- **The daemon's proxy and certificate environment is not set by `fy daemon install` — GAP.** It is set in
  the service manager by hand ([above](#when-the-daemon-cant-reach-the-provider)); copying the installing
  shell's variables would write a proxy password into the service file.
- **Client ID Metadata Documents — GAP.** The newer MCP revision lets a client be identified by a URL
  it hosts; the PWA origin could host one. Not built.
- **Step-up scopes — GAP.** A `403 insufficient_scope` from a running server does not start a new
  sign-in; the person signs in again.
- **An overall refresh deadline at launch — GAP** (see the threat model).
- **Registration calls to the provider are not capped — accepted.** At most four registrations are
  KEPT per component (never the one the live sign-in uses), but each sign-in started from a new PWA
  origin still sends up to four registration requests to the provider before the local cap prunes. It takes
  `fleet`/`configure` to cause, so it is self-inflicted; allowing only one PWA origin per component
  would close it at the cost of signing in from a self-hosted and the hosted PWA alike.

## Sign in before bed

Between 21:00 and 22:00 in the owner’s current IANA zone, MCP checks once per local calendar day for sign-ins
that expire before 09:00 the following local morning and cannot renew themselves. It reads only the OAuth
connection summaries: names, expiry instants and whether renewal is available. A refused renewal keeps its expiry
metadata so it is included; a sign-in that can renew itself before it is next needed (a carried-over one whose access
token is absent but whose refresh token is held renews at its next launch) is not listed. Tokens never enter the job, the ledger or the ask.

An empty scan raises nothing. Otherwise one machine agenda ask ("Sign in tonight: <name>", or "<n> sign-ins end") lists every affected row, with its end time and day in the owner’s zone, with a **Sign in** link
to Settings › Sign-ins. The job records its immutable snapshot in `state/mcp/evening.json` before raising the ask;
a retry reuses the same request and raise key. Answers, snoozes, ignored asks and daemon restarts never make a
second ask for that date. Calendar arithmetic preserves the 09:00 cutoff through DST. A timezone change moves the
window without repeating a calendar date already checked. The ledger retains the most recent 32 checks.

The reminder zone is read live from Usage’s runtime state (`state/usage/reminder-zone.json`, never `usage.yaml`), which
follows the owner device last in use (reported on foreground use, not on reconnect). A fresh install with no file and no report uses the host zone; a **damaged** file means no zone, so the job stays quiet until a device reports. The budget's `timeZone` is separate, owner-confirmed and never changed by a device report. With Usage
disabled the evening job does nothing. Tool installs are not on this Registry base yet: `EveningPorts.tools` is the
metadata-only seam for their expiry source, and contributes to the same snapshot and ask when bound.
