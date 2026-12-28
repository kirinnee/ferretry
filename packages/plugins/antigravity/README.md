# Google Antigravity CLI (`agy`) harness

The Google path for the owner's personal AI Pro/Ultra plan (runtimes plan D1; `agy` replaced `gemini` for subscriptions on
2026-06-18). Terminal CLI only: this plugin never touches the desktop IDE.

Read from antigravity.google/docs/cli (2026-11-28). Measured live on **agy 1.5.32** (the pinned release; 2026-12-17 and 2026-12-18): the ACP
route's handshake and its streaming, a pane run on the host login, Escape cancelling a turn, and how a login can be shared into a
ferret's private home — all below.

**Two routes, chosen once per ferret, from its runtime.** A ferret runs agy in a tmux pane (everything in the table below), or as
`agy acp` on the ACP runner — see "The ACP route". Which one a NEW ferret gets is its runtime's `channel` (`default`, `typed`,
`protocol`; Runtimes' `config/runtimes/<name>.yaml`), resolved by the one resolver (`resolveChannel`) inside the harness's `runnerFor`
(`daemon/lib/channel.ts`; pure, no I/O). Runtimes answers from its already-loaded configuration, without discovery or a login read; a rejected read or the defensive 1.5 s deadline throws so core records its explained pane fallback. The answer is written into the
ferret's record when it is created (its `runner`), and every launch, resume, message, draft and transcript read follows that record,
never the runtime's setting: a ferret created on ACP keeps it after the runtime says `typed`. The old `acp:` key of
`harness-antigravity.yaml` is dropped when the file is read, with no conversion.

**The default is ACP with live replies.** `HarnessFacts.protocol.streams` is true: ACP streaming was measured, and a private
HOME prepared by the real kernel credential port completed an authenticated ACP turn through the host-token symlink.
`channel: typed` keeps the pane route; `channel: protocol` selects ACP explicitly. The global Live replies state participates
in `resolveChannel` (the current daemon wiring assumes on; see the declared gap below).

## The isolation answer: ONE machine sign-in, no per-ferret account

- **Sign-in** is the OS keyring (Apple Keychain, Linux secret-service over D-Bus, Windows Credential Manager) — _documented_
  (`troubleshooting`, `reference` `/logout`). It belongs to the logged-in user, not to a folder.
- **State** (settings, global instructions, MCP profile, skills, conversations) lives under `$HOME/.gemini/` — _documented_.
  **No variable or flag moves it**; no `AGY_*` home or config variable is documented (the only documented variable is
  `AGY_CLI_DISABLE_AUTO_UPDATE`).
- So per-ferret **account** isolation cannot exist. The plugin is honest about that:
  - the harness declares `signIn: 'machine'` (a kit fact on its runtime descriptor): Ferretry stores **no token copy**, a runtime
    of it names **no login record**, and **several Antigravity runtimes may share it** (their rows say "this computer's sign-in";
    the new-runtime form says "A and B will both use this account and share its limits"; limits and budgets count on the one login id);
    **Way back:** a build from before several runtimes were allowed (cfb055d8a6) refuses every runtime of this sign-in but the one whose NAME comes first in the alphabet, with its sentence ("use runtime X instead"), and loses or rewrites nothing (`antigravity-way-back.test.ts`). A hand-made second runtime named before the old one is therefore the one that goes on after a way back; `antigravity-2` sorts after `antigravity` and is safe;
  - the runtime row says "this computer's sign-in", status "checking" (Ferretry cannot read the keyring);
  - the sign-in page says "Signed in" only after `agy usage --json` really answered with a limit (`GET /v1/antigravity/usage`, one run in the machine's own sign-in home, nothing stored, the answer kept in memory for a minute); a run that fails, hangs past 15 s (the kernel ends it with SIGKILL) or prints more than 256 KiB leaves it `unknown`. No file of the person's home is opened by this plugin, and the page waits at most 1.5 s for the look.
  - what is left also stands on the Logins list and under Status (`?look=held` answers the last numbers at once and starts nothing, `?look=now` may run agy, at most once a minute for all lists together). They draw nothing until agy answered with numbers since the daemon started: what a signed-out agy prints was never measured, so nothing there says "not signed in"; after that, a failed look keeps the last numbers with their time and says why, and a window that refilled since is left out. A sign-in from the app that ended well forgets them all, because they may be another account's; one made at a terminal is not seen, and there the next answer replaces them;
  - a start that names a Ferretry login is refused. Logins mints opaque kernel capabilities for the host's sign-in files;
    the harness receives them only at launch, with no file contents or caller-selected host path.
- Per-ferret **state** isolation uses a private `HOME` (`<agent-home>/home`) and `TMPDIR`. This keeps each ferret's
  instructions, MCP profile, settings and history apart. The two linked host files are shared writable state: agy or a
  same-user shell can rewrite the owner's sign-in or onboarding choices. No other host `.gemini` file is shared.

## What it does

| Part           | How                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| discover       | `agy --version` (first dotted number); the binary is `harness-antigravity.yaml` `binary`, else the pinned copy Ferretry installed (must print exactly the pinned version), else `which agy`                                                                                                                                                                                                                    |
| install        | ticking Antigravity downloads the pinned 1.5.32 tarball (`daemon/lib/release.ts`: size + our own SHA-256 checked before `tar` runs) from `storage.googleapis.com`; the vendor install script, `agy install` and any sign-in never run. Bump with `bun scripts/local/pin-agy.ts <x.y.z>`, which refuses unless the vendor manifest's SHA-512 matches. Nothing auto-updates (`AGY_CLI_DISABLE_AUTO_UPDATE=true`) |
| launch         | `env -u … HOME=<home>/home TMPDIR=<home>/tmp AGY_CLI_DISABLE_AUTO_UPDATE=true agy [--dangerously-skip-permissions] [--model <slug>]`                                                                                                                                                                                                                                                                           |
| autonomy       | `permissionMode: skip` (default) → `--dangerously-skip-permissions`; `auto` keeps agy's prompts. Loosening is held for the owner                                                                                                                                                                                                                                                                               |
| model + effort | `--model <slug>`; agy's slugs end in the effort (`gemini-3.8-flash-high`), so a choice + effort compose the slug (`modelSlug`)                                                                                                                                                                                                                                                                                 |
| instructions   | `<home>/home/.gemini/GEMINI.md` (agy's documented global context file)                                                                                                                                                                                                                                                                                                                                         |
| MCP            | `<home>/home/.gemini/config/mcp_config.json`, `mcpServers`; a remote server is `serverUrl`                                                                                                                                                                                                                                                                                                                     |
| settings       | `<home>/home/.gemini/antigravity-cli/settings.json`: no tips or survey, this work folder trusted                                                                                                                                                                                                                                                                                                               |
| resume         | `--conversation <id>` when an id was recorded                                                                                                                                                                                                                                                                                                                                                                  |
| picker         | the registry lists the harness; onboarding's Google "Coming" row hides itself once `antigravity` is installed                                                                                                                                                                                                                                                                                                  |

## The ACP route (chosen by the runtime's `channel`)

`agy acp` runs as an ACP agent over stdio on the ACP runner (`plugins/acp`), with no tmux pane, the way dsh and the Ferretry harness
run. The runner accepts only `<agy> acp` and only the program and variables this harness registered.

| Part           | How                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| launch         | `env -u … HOME=<home>/home TMPDIR=<home>/tmp AGY_CLI_DISABLE_AUTO_UPDATE=true agy acp`                                                                                                                                                                                                                                                                                                               |
| autonomy       | `permissionMode: skip` (default) → the runner takes agy's one-time allow for each `session/request_permission`; `auto` holds each for a person. `--dangerously-skip-permissions` is not used                                                                                                                                                                                                         |
| model + effort | agy's own `model` and `thought_level` options, set with `session/set_config_option` once the session exists (`modelChoice`). A name agy does not offer is logged and agy keeps its default                                                                                                                                                                                                           |
| resume         | the runner records the ACP session id (`harnessConversation`); a relaunch asks `session/resume` first (replays nothing), then `session/load` (the runner drops the replay), then starts a NEW conversation if agy has lost the session (as the pane route always did). After an attach the runner is asked to `session/cancel`, so a turn agy carried on by itself does not leave the ferret mid-run |
| transcript     | Ferretry's own `acp-v1` record of the session, read through the ACP port and masked as it leaves: the chat shows the conversation                                                                                                                                                                                                                                                                    |
| streaming      | the `agent_message_chunk` pieces are merged in memory by the runner and served as the live draft (`docs/reply-streaming.md`)                                                                                                                                                                                                                                                                         |
| signed out     | a ferret whose private home holds no agy token (`.gemini/antigravity-cli/antigravity-oauth-token-unified`) is **refused at start in ONE plain sentence** (`ANTIGRAVITY_NOT_SIGNED_IN`) that names the remedy, never left waiting: ACP has no terminal to sign in from                                                                                                                                |

**Not built (declared gap): restarting agy after a Stop.** After a `session/cancel` the agy process keeps running, as for dsh. A harness's `stop()` returns nothing, so it cannot hand Ferrets a new handle (the ACP handle names the child, `acp:<ferret>:<pid>:<startedMs>`); a restart-after-stop needs the runner to swap the child under a stable handle. Ferrets' own restart (the session restart service, a same-login move with resume) is a possible second route that already records a new handle. Either is a follow-up, to be built only if a live run shows agy needs it.

**A person gains** a real chat (prompts, replies, tool calls, permission choices), native streaming, permissions as ACP prompts, a
`session/cancel` stop, a resume after a relaunch and a model and effort that are agy's own options.
**A person loses** the terminal (the Console tab reads "Agent process"; there is nothing to attach to or sign in from), and
`--add-dir` / `--disable-telemetry` (the runner's launch guard accepts no other flag).

**Measured on agy 1.5.24** (a scratch HOME, three short prompts, 2026-12-17; that scratch copy of the host login has been deleted) — the 1.5.32 streaming measurement is below it:

- `initialize` answers in ~0.16 s with `loadSession: true` and `sessionCapabilities` `resume`, `close`, `load`, `list`, `fork`,
  `additionalDirectories`; no `mcpCapabilities` (stdio MCP only, so the MCP profile file stays the way servers are handed over);
- `session/new` answers in ~0.9 s with `models.availableModels`, `modes` (`default`, `accept-edits`, `plan`) and `configOptions`:
  `model`, `thought_level` (`low`, `medium`, `high`, `xhigh`) and `mode`; `session/set_config_option` took `model`;
- on 1.5.24 the first text and chunk cadence were not measured (that account answered `⚠ Verification Required` in one chunk); 1.5.32 did, below;
- 1.5.24's host login was a file, `~/.gemini/antigravity-cli/antigravity-oauth-token`; 1.5.32's is `…-oauth-token-unified` (below).

**Measured on agy 1.5.32** (host login, a verified account, 2026-12-17; one sample each, not a benchmark): `initialize` 0.2 s, `session/new`
0.9–1.3 s; a one-word reply came as 1 chunk (first text 2.4 s after `session/prompt`), a 12-line count as 2 chunks 0.02 s apart, and a
15-line reply as **10 chunks about 0.12 s apart**, mid-sentence, after 5.4 s of thinking (answered at 7.6 s, 599 output tokens). So agy
**streams** over ACP. Live again on 2026-12-18 through a link-shared login (below): `session/new` answered, the prompt `Reply with the word
ok.` came back as 1 chunk and `end_turn`.

**Why ACP is the default.** The real kernel-path private-HOME proof below completed an authenticated turn through the
host sign-in link, with no token copy. Combined with the streaming measurement, this enables `HOST_LOGIN_LINKED`.

## On the ferret tail (FT-18)

`tail/` is Antigravity's `tail` half: a pure `Translator<AgyEvent>`, not mounted in the daemon yet (FT-7b composes it).

- **`protocol`** (an `agy acp` the tail follows): `foldFrame` folds agy's JSON-RPC lines into events (merged message text, tool calls and results, permission asks, the prompt's end); the translator turns them into records, a `partial` register, approvals, turn and usage, and ONE send proof per prompt (`protocol-echo`). **Every id carries its run**: an agent process numbers its requests from 1 and agy names its messages `step-N` afresh, and the tail log drops a repeated record id, so the fold starts from `freshFrames(run)` (one bounded token per agent child, the same when the same output is read again) and the proof's key, the turn id and the prompt's records are built from `promptKey(run, requestId)`: the channel that sends the prompt answers the same key. A message, a tool and a permission request are named inside their prompt or run. Thoughts, `usage_update`, `session_info_update` and a load's `user_message_chunk` replay are not conversation. Tool, permission and thought frames are hand-built from the ACP shapes: S6 measured only a plain prompt.
- **`pane`** (`channel: typed`): agy parked on a question panel (`waiting_approval`), and the first look after one that no longer shows it (`working`: with no transcript, nothing else could clear it). agy keeps its prompt box while working, so a look says nothing else.
- **`transcript`**: nothing. agy's own store is SQLite holding protobuf, undocumented (S6); a typed agy has no records.

**agy's row for the generic ACP quirk table (R-acp builds the table; spike S6, agy 1.5.32).** Launch `<absolute agy> acp`; resume `session/resume` first (no replay), then `session/load`; `session/list` is machine-wide (filter by our ids); `session/new` writes an empty `.db` even if unused. **Stop = record the pid and SIGTERM** (exit 0 in 18 ms): SIGHUP is ignored and `tmux kill-session` leaves agy running (~260 MB orphaned). Held on pipes it costs ~260 MB PSS per ferret, not 0. It opens a loopback HTTP listener on a random port that no flag turns off. Its MCP transport is http only. Personal plan: interactive use only, no automated loops.

## Sharing the host login: the spec (measured live, agy 1.5.32 on Linux, 2026-12-18)

Nothing below copied or printed a credential: only names, sizes, inodes and `strace` of `openat`/`rename` calls were looked at, and a
private HOME was used for every run. **A ferret signed in through a symlink to the host's token file** (`session/new` answered; a prompt
was answered; the pane TUI reached its idle prompt). What the link needs, and what it must not be:

1. **The token file.** On a host with no keyring (`org.freedesktop.secrets was not provided by any .service files`), 1.5.32 keeps the login in
   `~/.gemini/antigravity-cli/antigravity-oauth-token-unified` (about 600 bytes, mode 0600). `ANTIGRAVITY_TOKEN_FILE` was 1.5.24's
   `…-oauth-token`, so `hasToken` was always false on 1.5.32; the constant now names the `-unified` file, and `hasToken` accepts either filename so configured 1.5.24 copies still resume.
2. **The marker.** agy reads the `-unified` file only while an EMPTY file `~/.gemini/antigravity-unified-session` exists (mode 0600, beside
   `.gemini`, not inside `antigravity-cli`). Without it agy looks for 1.5.24's `antigravity-oauth-token` and answers `Authentication
required` (`You are not logged into Antigravity`), even with the token linked. The marker holds no secret: a ferret's home may simply
   get its own empty one.
3. **A symlink, not a hard link, not a copy.** agy refreshes its token by writing `<token>.tmp-<n>` (O_EXCL, 0600) next to it and renaming it
   over the token. In the run, the host token's inode changed during the ferret's turn (the refresh was written through the ferret's
   symlink to the host file's own folder), the ferret's symlink stayed a symlink and still worked, and the host's own `agy` was still signed in
   afterwards. A **hard link would be stranded** by that rename (the ferret's name would keep the old inode while the host's name moved on),
   and a copy would fork the login (a rotating refresh token then signs one of them out). So: one symlink per ferret to the host's token
   file, resolved at the host's real path. **Declared GAP:** two ferrets refreshing at once race on the rename (last writer wins; both
   write a valid token).
   **Over the link as well (agy 1.5.32, seen on the day of the second try).** The same version also put a regular file of its OWN where the
   link had been (a new inode at the name, mode 0600, the person's file untouched). Both ways happen; why it is the one or the other is
   NOT KNOWN. Ferretry's answer to the second is below (Known gaps 1): it never writes, replaces or deletes the person's own file.
4. **The pane route also needs `~/.gemini/antigravity-cli/cache/onboarding.json`** (three booleans: `consumerOnboardingComplete`,
   `enterpriseOnboardingComplete`, `onboardingComplete`). In a home without it the signed-in TUI first asks to choose a colour scheme and then
   to agree to Google's data-use terms, which a ferret must not click through for the owner; the ACP route does not read it. The
   share should link the host's file when the host has completed onboarding, and never write a made-up one.
5. **Folder trust.** The TUI asks `Do you trust the contents of this project?` for a folder not listed in `settings.json`
   `trustedWorkspaces`; `prepareHome` already lists the ferret's work folder. The app's sign-in child sets no folder, so after a fresh sign-in
   it may land on onboarding and then this question: the sign-in screen reader now treats the colour-scheme page and this question as
   signed in (the credential is written by then) instead of waiting 90 s for an idle prompt and saying "did not confirm".
6. **Keyring hosts** (macOS): the login is in the keychain, not a file. `hasToken` sees only the file, so such a host is refused on the ACP route
   and the link cannot help; this is a declared GAP, not a promise.
7. **Escape cancels a turn in the pane.** Measured: while `⣯  Generating...` and `esc to cancel` showed, one Escape ended the turn with
   `⎿  Interrupted · What should Antigravity CLI do instead?` and an idle `>` prompt. So the Stop that Ferrets now presses on a default pane
   ferret (Escape, only while the pane shows work) works for agy.
8. **The idle prompt of 1.5.32** is a bare `>` box over a status line starting `? for shortcuts`; a fresh start also shows a dismissable notice
   (`Auto is now the default agent mode … esc to dismiss`) above it.

**Built:** Logins alone mints `{ host: 'antigravity', file: 'antigravity-oauth-token-unified', receiver: 'antigravity' }` and,
when present, a separate `file: 'onboarding.json'` capability. The kernel names the host folder and the two private HOME
placements. `LaunchSpec.credential` carries the token capability and `credentialFiles['onboarding.json']` the optional
onboarding capability. The harness links each file and writes the empty unified-session marker. Every creation, restart
and revive obtains fresh capabilities; a fresh mint can reuse the exact existing host link. Generic `linkTo` remains refused.

**Live kernel-path proof:** private tmux socket `agy-host-share-samone`, isolated `FY_HOME`, real kernel roots and Logins
mint, then `antigravityHomes.prepareHome`: ACP v1 `initialize`, `session/new`, one `Reply only OK` prompt, `OK`, `end_turn`.
The token was a symlink to the host before and after the turn. The rig read no token contents and copied no sign-in file;
it removed its private credential links after the proof. Sanitized local evidence: `/tmp/fy-agy-host-share-samone/proof.json`.
The measured streaming evidence above plus this authenticated turn enable `HOST_LOGIN_LINKED`.

## Signing in from the app (F9002)

agy has no `login` command: its sign-in is its first-run screen and needs a terminal. The daemon drives it
(`daemon/lib/sign-in.ts`, `/v1/antigravity/sign-in`, `fleet.configure` + step-up like Claude's and Codex's): it runs the
PINNED agy under a pseudo-terminal (`script`, 1000 columns so the link is one line), presses the menu's first choice, publishes
Google's sign-in link, relays ONE pasted code to agy's input and lets agy write its own credential. No token passes through the
daemon, the output is read only as a bounded tail that is dropped when the flow ends, and nothing is logged.

**Measured** (agy 1.5.32, sealed HOME, nothing completed; the raw bytes are `tests/fixtures/agy-1.5.32-signin.raw`; 1.5.26 read
`1. Google OAuth` / `2. Use a Google Cloud project` and a different OAuth client id): menu
`1. Continue with Google` / `2. Use enterprise SSO`; Enter prints the link as an OSC-8 hyperlink and `paste the authorization
code below:`; `redirect_uri` is the hosted `antigravity.google/oauth-callback` page, which shows a code. The screen reader is keyed
to 1.5.32 ONLY: any other version, or a menu that is not the one read, fails closed with "This Antigravity version changed its
sign-in screen; sign in at a terminal". The success and refused-code screens are NOT captured (no real account was used): success
is agy's idle prompt (1.5.32 draws an empty `>` box over `? for shortcuts`; the older `Describe your next engineering task here…` is still accepted, and so are the colour-scheme page and the folder-trust question that a fresh sign-in may stop at), a code agy never confirms ends after 90 s, and a refused code
shows as "did not confirm" (the `rejected` state exists on the wire but nothing sets it yet).

**Measured live** (agy 1.5.32, the owner's host sign-in, Google AI Pro, 2026-12-17; tiny prompts, nothing logged). Pane: from Enter to
the first reply text 2.10 s (`Reply with the word ok.`) and 5.69 s (count 1 to 12), finished 2.18 s and 5.86 s; the 12 lines arrived
as two redraws 0.09 s apart, so treat a pane reply as one burst. While a turn runs the pane shows `⣷  Generating...` and `esc to
cancel`; idle shows an empty `>` box and `? for shortcuts`. A new folder first asks `Do you trust the contents of this project?`
(`> Yes, I trust this folder`). ACP (`agy acp`, v1 over stdio): `initialize` 0.2 s, `session/new` 1.1 s, first
`agent_message_chunk` 2.3 s after `session/prompt`, answered 2.4 s; `ok` came as 1 chunk, the 12-line count as 2 chunks (the
prompt answer then follows within ~0.05 s); a 15-line reply came as 10 chunks about 0.12 s apart, mid-sentence, after 5.4 s of thinking
(6.6 s in all). So ACP streams in many small pieces as agy writes; a short reply is just one or two. One sample each: not a benchmark.

**Where the sign-in lands.** agy keeps its tokens in the OS keyring and falls back to a FILE under `$HOME` when there is none
(measured: `org.freedesktop.secrets was not provided by any .service files` on a headless box). The flow runs agy with
`HOME=<owner's real HOME>`, the same host store the kernel shares. A successful app sign-in says to start an Antigravity
ferret; launch still checks that the unified token file exists and is shareable. The person-only sign-in route retains
`fleet.configure` and passkey step-up. An authorized remote sign-in can replace the owner's terminal account; no token
is returned through the API.

## Known gaps

- **Signing in from the app is Linux-only for now.** It runs agy under util-linux `script -c`; BSD `script` on macOS has no `-c`, and the platform is not available to this plugin without a wider permission, so on a Mac the flow ends with "Signing in from the app is not ready on macOS yet" and the terminal fallback (`agy`).

0. **File sign-in only.** The host unified token must exist as a regular file with one name and no linked parent below
   the kernel's host root. Missing files refuse launch as not signed in; linked or second-named files refuse as unshareable.
1. **Same-user sharing, and a renewed sign-in.** The agy child and its shell can read or rewrite the shared token and onboarding record, and can
   put another account's sign-in there (true through the link as well: no new door). When agy renews its sign-in it may leave a plain file
   of its own where our link belongs. At the NEXT start of that ferret the kernel (`linkCredential`, this plugin only) MOVES that file aside,
   inside the ferret's own home, to ONE fixed name beside the link (`.<token name>.set-aside`, 0600, never read, never logged; a newer one
   replaces the older in the same rename) and makes the link again. It does so only when what stands there is a plain file of our user,
   one name, small, mode 0600 (onboarding.json: nobody else may write it); only when the person's own sign-in file exists (the check runs
   first); only when no program of this ferret's home runs (the kernel reads `/proc` for a process of our user that IS agy: one named `agy`, or one whose whole
   path lies in Ferretry's own `downloads/agy/` folder in any version, also after its file was replaced, because the installed file is called
   `antigravity`; with this ferret's HOME or with an environment it cannot read; an unreadable `systemd`, a left-over dev server and Google's
   own editor, which has the same name and hides its environment, do not count; the environment is read only of such a process); and
   all of it under one lock for that home. Anything else at the name is refused in words ("Start a new Antigravity ferret; this one's chat
   stays."), and a running agy is named by program and number. The set-aside of the sign-in is KEPT until a real try has shown that the
   person's own file still signs in after a ferret renewed (**NOT KNOWN:** Google's side may end the older sign-in when a renewal is made);
   the set-aside of onboarding.json is removed at once. If the person's sign-in is dead, the pane says "Antigravity is signed out on this
   computer. Sign in again." and the ordinary sign-in is the way back. Declared GAPS: one agy that starts between the proof and the link is
   not covered (a start of one ferret is already one at a time); a configured agy of the person's own, under another name and outside the downloads folder, is not recognised as agy;
   macOS has no file sign-in and is refused as before; the ACP route's dead-sign-in words are agy's own.
   **Messages and Stop, per route.** A message to a ferret is sent by Ferrets the way it always was for a pane ferret, and by the ACP runner's own `session/prompt` for an ACP ferret: this harness offers no `inject`, because Ferrets chooses how a message goes by whether the harness has one, and one would change every send to a default pane ferret (answered busy and queued, a Retry at an idle pane refused). **Stop is named for every ferret, not per route**: Ferrets reads `turnStop` as a property with no ferret to ask, so it cannot follow the ferret's own runner. An ACP ferret keeps Stop (`session/cancel`) whatever its runtime says; a **default pane ferret now also gets Stop** (Escape, pressed only while its pane shows work, never at an idle prompt), where on base Stop was refused. A per-ferret `turnStop` needs a Ferrets contract change and is not made here.

**Both routes require the host token file.** A host whose agy sign-in exists only in the OS keyring (macOS) is refused
before either route launches. No keyring credential is extracted or copied. A pane showing the sign-in screen reports
the same host sign-in remedy through `startFailure`.

2. **Conversations do not continue across a pane relaunch** (the ACP route records the session id and resumes it, inside one ferret's
   private HOME; `hasConversation` is not answered: agy's on-disk layout is unread, so a lost session is met by a fresh start). agy cannot be told a conversation id and a TUI pane documents no way to
   report one (the id appears only in `-p` JSON/stream events), so a start records none and Ferrets starts a fresh conversation
   on a restart. `--continue` (newest of this working directory) is documented but is not used: without an id Ferretry cannot
   prove which conversation it is continuing.
3. **No transcript, no usage, no conversation list in a pane.** agy documents no on-disk conversation format. The pane's readers
   answer empty rather than guess (an ACP ferret reads the runner's record); `-p --output-format json|stream-json` is documented (envelope with `conversation_id` and `usage`) but a
   ferret's pane is not a `-p` run. `/usage` (5-hour and weekly limits per model group) is a TUI panel only.
4. **Models are a documented fallback.** Only the Gemini rows `agy models` prints in the docs are offered. The Claude and GPT
   groups agy also serves have no documented slug. A live `agy models` read needs the sign-in.
5. **The screen reader is read from the docs, not from a capture.** It reports ready from agy's _documented_ prompt box (a panel
   between two horizontal rules whose first row is `> `, with the documented placeholder) so a prompted start can hand a
   ferret its first task. No real frame was captured, so any other shape (no panel, a permission question, a numbered choice,
   a cursor outside the box) stays unreadable and Ferrets sends no keys. It cannot tell a streaming turn from an idle one,
   because agy keeps the panel while it works. It never reports "working"; a message then is queued by agy's own setting.
6. **Remote MCP headers.** `serverUrl` and `env` are documented for `mcp_config.json`; `headers` is not, so a server that needs
   one (the Ferretry MCP server) is unproven.
7. **Skills** are not written: agy's global skills folder is `~/.gemini/skills/` but the shared skill writer only fills a
   `skills/` folder at the home's root.
8. **Auto mode** (`--mode auto`) needs the terminal sandbox and is not offered to business accounts; the plugin uses
   `--dangerously-skip-permissions` only.
