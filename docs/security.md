# How Ferretry keeps your machines safe

This page explains Ferretry's security model in plain words: what protects you, what each layer
stops, what to do when something goes wrong, and what is **not** protected. It describes what is
built on `main` today.

The detailed contracts live elsewhere. This page links to them and does not replace them:
[zero-trust design](design/zero-trust.md) · [pairing](pairing.md) · [grants](grants.md) ·
[relay protocol](relay-protocol.md) · [signed releases](pwa-release-signing.md) ·
[secrets](secrets.md) · [audit log](audit.md) · [one hacked machine, path by path](cross-daemon.md).

## The short version

- **Your phone holds a key that can't be copied.** No password or token is stored or sent anywhere.
- **Every connection is encrypted end to end**, between the app and your machine. The relay in the
  middle can't read it.
- **You unlock each machine once with your passkey** (Face ID, Touch ID or a PIN). Until you do, the
  machine refuses everything. After it, you have full access for **8 hours** by default.
- **Adding a device always asks for your passkey again**, even while unlocked.
- **Loosening any security setting only works at the machine**, with the `fy` command.
- **Each machine is separate.** A hacked machine can't sign in to your other machines.
- **The 5.0 daemon keeps moved private files private across restarts.** Its whole-home fence checks every open;
  [the kernel fence design](design/kernel-fence.md) explains the scoped openings, copy masks and remaining limits.
- **The real weak spots** are a hacked computer, code running inside the app while a machine is
  unlocked, and a hacked web deploy the first time you open the app. They are listed honestly
  [below](#what-this-does-not-protect).

## Words used on this page

| Word               | Meaning                                                                                                  |
| ------------------ | -------------------------------------------------------------------------------------------------------- |
| **machine**        | A computer running the Ferretry daemon (`fyd`). It runs your agents.                                     |
| **daemon**         | The Ferretry background program on a machine.                                                            |
| **app**            | The Ferretry web app (PWA) in your browser or on your home screen.                                       |
| **device**         | One browser or phone that is paired with a machine.                                                      |
| **relay**          | A server that passes encrypted traffic between your phone and a machine that has no public address.      |
| **carrier**        | How the app reaches a machine: **direct** (straight to it) or **relay**.                                 |
| **passkey**        | A login key kept by your phone's or computer's password manager, unlocked with your face, finger or PIN. |
| **unlock**         | One passkey confirmation that opens one machine for this device, for a set number of hours.              |
| **step-up**        | A passkey confirmation for one action, on top of the unlock.                                             |
| **at the machine** | Using the `fy` command on the machine itself. Nothing else counts — not even a browser on that machine.  |

## The layers

Each row is one protection. Read across to see what it stops.

| Layer                              | What it is                                                                                                                                                                                                               | What it stops                                                                                                |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| **Device key**                     | When you pair, the app makes a key the browser **won't let anyone export**. The machine keeps only the public half. One key per machine. The key is replaced every **30 days**.                                          | A copied browser profile, backup or stolen storage can't sign in. A key never works on a different machine.  |
| **Mutual handshake**               | Every connection, direct or relayed, starts with both sides proving who they are. The machine proves it matches the fingerprint in the pairing QR code. Your device proves it holds its key.                             | Someone pretending to be your machine. A captured message can't be replayed in another connection.           |
| **Encrypted channel**              | After the handshake, everything is encrypted between the app and the machine.                                                                                                                                            | The relay, Cloudflare, or anyone on your Wi-Fi reading or changing your traffic.                             |
| **Access lease + silent renewal**  | A connection's permission lasts **15 minutes**. The device renews it quietly by signing a fresh challenge.                                                                                                               | A connection living on after you revoke the device. Each renewal re-checks that the device is still allowed. |
| **12-hour cap**                    | No single connection lasts longer than **12 hours**. Then it opens a new one with a fresh proof.                                                                                                                         | One long-lived connection that never proves itself again.                                                    |
| **Passkey unlock**                 | Before you unlock, the machine answers **every** request with "unlock first". One passkey confirmation unlocks it for this device for **8 hours** (you can set 1 hour to 7 days). The **machine** checks the passkey.    | A stolen phone, a copied key or a stranger's device doing anything at all without your face, finger or PIN.  |
| **Fresh passkey to add a device**  | Making a pairing code, or giving another device more access, asks for your passkey **for that one act**, even inside an unlock. One confirmation adds one device.                                                        | A thief with your unlocked phone pairing a device of their own, or handing one more access.                  |
| **Per-device access**              | Each device has its own permissions. A new device gets full access behind its unlock. `fy pair --limited` makes one that can only read and chat. Any device can be narrowed later.                                       | A device doing more than you meant it to. No device can give another more than it has itself.                |
| **"At the machine" = only `fy`**   | Only the `fy` command on the machine skips the rules. It proves itself with a token file that only someone on the machine can read. A browser on the machine is an ordinary device.                                      | A tunnel or proxy to the machine (`ssh -L`, `cloudflared`, `tailscale serve`) being mistaken for you.        |
| **Settings only tighten remotely** | From any device you can make security stricter. Making it looser (a longer unlock, a switch turned off) only works at the machine: `fy daemon security set`.                                                             | A thief or a hacked app quietly weakening your settings.                                                     |
| **Idle expiry**                    | A device that **nobody used for 30 days** is removed and must pair again. "Used" means a real person touched it. An open tab doesn't count.                                                                              | A forgotten laptop or old phone keeping access forever.                                                      |
| **Instant revoke**                 | Removing a device closes every connection it has and ends its unlock, at once.                                                                                                                                           | A lost device staying connected.                                                                             |
| **Pairing limits**                 | A pairing code lasts **2 minutes** and works **once**. It is only sent after the machine has proved itself. A machine pairs at most **32 devices**, and at most **10 new devices an hour** on each carrier.              | Guessing or reusing a code. A flood of new devices through the relay.                                        |
| **Audit log + alerts**             | The machine keeps a log of who paired, what changed, terminals, secrets used and agents started. Names and ids only — never codes, keys or secret values. Your other devices are told when a device or passkey is added. | A new device sneaking in unnoticed. Not knowing what happened after the fact.                                |
| **Signed app releases**            | Every app release is signed. The installed app checks the signature before it updates.                                                                                                                                   | A hacked web deploy silently replacing an app you already installed.                                         |
| **Relay sees nothing inside**      | The relay only passes sealed messages. It sees addresses, timing and sizes — not content.                                                                                                                                | The relay operator reading chats, keystrokes, codes or keys.                                                 |
| **Secrets are used, never read**   | An agent names a secret. Ferretry runs a command with the value in that command only. No screen or API ever shows the value.                                                                                             | An agent or a device ever holding your credentials. See [secrets](secrets.md) for its limits.                |

### The unlock, and the trade-off it makes

The owner chose friendliness here: **"once we unlock the app with a passkey, feel free to do anything
(including start sessions)".**

- **Before the unlock:** the machine refuses everything except the few requests needed to unlock or
  add your first passkey.
- **After the unlock:** this device can do anything its permissions allow — terminals, files, secrets,
  settings, starting agents — with **no more prompts**, for the unlock period. It lasts across page
  loads and tabs on this device, and through a daemon restart or update. A revoke or the period ending
  locks it again.
- **Except adding access.** Pairing a new device, or giving a device more, always asks for a fresh
  passkey for that act.
- **Want more prompts?** In Settings › ‹machine› › Machine › Security, turn on **ask again for each
  change**. Then terminals, file writes, secrets, fleet changes, permission changes, removing devices,
  browser control and warden changes each ask again, for a window you choose (0 means every time).

**The cost, said plainly:** while a machine is unlocked, anyone holding your unlocked phone — or any
code running in the app — can do everything you could, on that machine, until the unlock ends. They
still can't add a device. Shorten the unlock, turn on "ask again for each change", or revoke the
device.

### Security settings

One **Security** section per machine, in the app (Settings › ‹machine› › Machine › Security) or at the machine
(`fy daemon security`).

| Setting                      | Default | Range                 |
| ---------------------------- | ------- | --------------------- |
| Unlock on open               | on      | on / off              |
| Unlock lasts                 | 8 hours | 1 hour – 7 days       |
| Ask again for each change    | off     | on / off              |
| Each confirmation lasts      | 15 min  | 0–60 (0 = always ask) |
| Replace the device key every | 30 days | 7–90 days             |
| Remove devices unused for    | 30 days | 1–90 days             |
| Connection lease             | 15 min  | fixed                 |

- **Tightening** (shorter times, a switch turned on) works from any unlocked device that may manage pairing.
- **Loosening** works **only at the machine**: `fy daemon security set <setting> <value>`. The app
  tells you the exact command.
- **One exception — a longer unlock.** You can raise "Unlock lasts" (up to 7 days) from a paired device.
  The app asks for your passkey for that one change, then applies it at once and logs it.
- **A damaged settings file fails safe**: unlock on for 1 hour, ask every time, rotate keys weekly.
- Every change is written to the audit log.

## Threats, and what happens

| If…                                                                                     | What the attacker can do                                                                                                                                                                                                                                                                                    | What they can't do                                                                                                                       |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Your phone is stolen, and it's locked**                                               | Nothing.                                                                                                                                                                                                                                                                                                    | Use the app's key — it only works in the unlocked browser.                                                                               |
| **Your phone is stolen, unlocked, but no machine is unlocked**                          | Nothing on your machines is **done**: every request is refused until someone unlocks with your passkey. The thief **can read, read-only,** the copy the app already held for those machines (the Inbox's open asks and the ferret list: names, titles, folders, states): reads are not the risk, acting is. | Unlock without your face, finger or PIN.                                                                                                 |
| **Your phone is stolen, unlocked, and a machine is unlocked**                           | **Everything you could do on that machine** until the unlock ends: terminals, secrets, starting agents.                                                                                                                                                                                                     | Pair a device of their own or give one more access (fresh passkey). Loosen settings (only `fy`). Outlast a revoke.                       |
| **Someone copies your browser storage or a backup**                                     | Nothing.                                                                                                                                                                                                                                                                                                    | Sign in. The device key can't be exported, so a copy is useless.                                                                         |
| **The relay or Cloudflare is hacked**                                                   | See when you connect, from which IP, for how long, and message sizes and timing (keystroke rhythm on a terminal). Drop or delay traffic.                                                                                                                                                                    | Read or change anything you send. Pretend to be your machine. Learn your device id, codes or keys.                                       |
| **The app's web deploy is poisoned**                                                    | If you have **never installed** the app, or the deploy ships a **new service worker**, run its own code in the app — with full access on any machine that is unlocked.                                                                                                                                      | Silently replace an app you already installed with different files: the signed release check refuses it. Add a device without a passkey. |
| **A malicious website**                                                                 | Nothing special. It is a different site.                                                                                                                                                                                                                                                                    | Read the app's keys or storage. Embed the app (it refuses to be framed). Use your passkey (passkeys are tied to the app's address).      |
| **A local tunnel or proxy to the machine** (`ssh -L`, `cloudflared`, `tailscale serve`) | Reach the machine as an ordinary **device**: it must pair and unlock like any device.                                                                                                                                                                                                                       | Count as "at the machine". Only the `fy` token file does that.                                                                           |
| **One of your machines is hacked**                                                      | See [below](#if-one-machine-is-hacked).                                                                                                                                                                                                                                                                     | See below.                                                                                                                               |
| **You lose your passkey**                                                               | Nothing — this is a lockout, not an attack.                                                                                                                                                                                                                                                                 | —                                                                                                                                        |

### If one machine is hacked

Say machine **A** is taken over, and you also use machines **B** and **C** from the same phone. The
full path-by-path check is [cross-daemon.md](cross-daemon.md).

**A hacked machine CAN:**

- Do anything on **itself**: read its sessions, run commands, read its own secrets.
- See whatever **you send to it**: chats, files, and any setup you clone **into** it. The Clone
  screen warns you about this.
- **Lie to you** about its own content: fake transcripts, fake names, fake messages.
- **Offer commands to B if you clone from A to B.** Clone copies hooks, MCP servers and settings,
  which run on B. The Clone preview lists every command, setting and script in full, and you can leave
  any component out. B still asks for its own passkey before it copies. **Read that list, and don't
  clone from a machine you don't trust.**
- **Write any words in its own notifications** — but every notification starts with your name for
  the machine it came from.

**A hacked machine CANNOT:**

- **Sign in to B or C as your phone.** Each machine has its own device key on your phone, and every
  proof is tied to one connection with one machine.
- **Use your passkey or your unlock on B or C.** B's passkey challenge only travels inside your
  encrypted connection with B, and B only accepts it from your B device key.
- **Copy any key off your phone.** Keys can't be exported.
- **Change your phone's record or key for B.** Each is stored under B's own fingerprint, which A
  can't fake.
- **Read your B or C traffic on the relay.** It's encrypted end to end.
- **Send notifications as B, or hide B's.** Each machine has its own notification subscription on
  your phone, and a tap on A's notification only opens A's pages.
- **Write files outside B's setup folder through Clone.** Odd paths are refused before anything is
  planned.
- **Run code in the app** with the data it sends. The app blocks inline scripts, shows text as text,
  and runs drawings and HTML previews in locked-down frames. On Chrome and Edge, Trusted Types also make
  the browser refuse any markup the app's own highlighter didn't write. No path was found.

**Why the last point matters:** the app is one website for all your machines. If code ever did run
inside the app (a poisoned deploy, or a bug), it would have **full access on every machine you have
unlocked**, until each unlock ends — even after you close and reopen the page. It still can't copy the
keys or add a device.

## MCP Apps, and the two token exceptions

Both belong to the Ferretry harness ([ferretry-harness.md](ferretry-harness.md)). The contracts are in
[grants.md](grants.md), [secrets.md](secrets.md) and [audit.md](audit.md); this is the summary.

### MCP Apps: someone else's code, in your chat

An MCP server can answer a tool with a small web page (an "MCP App"). **That page is code written by whoever runs the MCP
server**, and it is drawn inside your chat.

- **Off until you turn it on.** Settings › MCP › "Show MCP apps in chat" is OFF by default; off, the chat shows the tool's text
  and one line saying an app was available. Turning it on from another device is held for the owner at the machine.
- **Where it runs.** In a frame with no origin of its own (`sandbox="allow-scripts"` only), under a policy that denies every
  ordinary request, form, popup, download and permission. It holds no credential, session id or daemon address, and the page
  re-checks its bytes against their hash. An app that asks for network access is shown as text, never run. A declaration the
  host cannot read exactly (or more than 64 domains) counts as asking for network.
- **What it can ask.** Only to call a tool of **its own** MCP server, or read a `ui://` resource of it. Every call opens a
  consent sheet showing the tool and its arguments ("Allow once" is never remembered), and the agent asks the ferret's own
  permission layer for it too. The daemon checks the app belongs to
  that ferret, the agent checks the call is for the server that served the app and for a tool the server offers apps, and the
  answer is masked like any other output.
- **What it cannot do by itself.** Reach another server, another ferret's app, a file, a secret, or any route of the daemon.
- **Residuals, said plainly.**
  - The **consent sheet is a convenience of the page, not the gate.** Every app `tools/call` is also a `session/request_permission`
    from the agent, under that ferret's permission mode and recorded like any other tool's ask, so posting the route directly no longer skips
    the ferret's permission layer. What is left: a ferret on `allow-once` (free mode's default) allows it without a person
    looking, so on such a ferret any unlocked `fleet.use` device (including one paired with `fy pair --limited`) can still
    run an app-visible tool of its connected servers. See [grants.md](grants.md#declared-gaps).
  - **A prompt-injected ferret can rewrite the agent's home** (it is writable by the model). That can make an app's calls
    refuse; it cannot send them to another server, add an app or change an app's HTML.
  - **A request that escapes the frame** (self-navigation, prerender, WebRTC) now has a third-party author. It can carry the
    viewing device's IP address, the time you looked, the tool input and the masked results the app was given. See
    `docs/mcp-apps-frame.md` (the frame pull request).

### Two places a ferret is handed a renewed token

"No route returns a secret value" ([secrets.md](secrets.md)) has **exactly two exceptions**. Each is for a running ferret, about
itself, and about a token its own launch already holds:

1. **MCP renewal** — `POST /v1/ferrets/:ferretId/mcp/token`: the renewed sign-in token of an MCP server its launch already
   binds, so a ferret that outlives a twelve-hour token keeps working.
2. **ChatGPT sign-in renewal** — `POST /v1/ferrets/:ferretId/chatgpt/token` (once the ChatGPT sign-in is set up): the current
   ChatGPT access token, for the one variable `OPENAI_API_KEY`, so a running Ferretry-harness agent keeps working after the
   one-hour access token expires. It answers only a `ferretry-free` or `ferretry-strict` ferret whose runtime's login is a
   ChatGPT sign-in that binds `OPENAI_API_KEY` for that harness (what its launch would bind now, the same shape as MCP's).
   The daemon does the refreshing; **the refresh token never leaves the daemon**.

For both: only the ferret's own session credential is accepted (the owner, a device, the Warden and every other ferret are
refused), the route is `secrets.use`, the variable must be one this launch binds now, the answer is never cached, calls are
limited (30 per 60 seconds for ChatGPT), and the log records the ferret and the variable **name**, never the token
([audit.md](audit.md)). The Vault has no general getter: the one reader is keyed to what the calling plugin itself wrote, and
only these two plugins may ask for it.

**What is left:** the agent holds the renewed token in memory and can read its own environment, so a ferret that is tricked
into printing it can leak the token. Both exceptions extend that existing boundary in time (a renewed token), not in kind.

Two more things about the ChatGPT sign-in itself: the browser that opens the sign-in address keeps OpenAI's `id_token_hint` in its
history (Ferretry writes it nowhere), and a daemon that dies after OpenAI rotated the refresh token but before it was sealed is
signed out and needs a new sign-in. A sign-in or sign-out is recorded as the **device that did it**, not as "this computer".

## What to do when something goes wrong

### Lost or stolen phone

1. **Revoke the device.** At the machine: `fy device ls`, then `fy device revoke <device>`. Or from
   another device: Settings, open the machine and its **Machine** tab, then **Devices**, find the device and tap **Revoke**. This
   closes its connections, ends its unlock and forgets its passkeys, at once.
2. Do this on **every** machine that phone was paired with.
3. Check the audit log for what it did: Settings › ‹machine› › Machine › Security log, or `fy daemon audit` at the machine.
4. If it could have reached an unlocked machine, assume it could do anything there: check sessions,
   terminals and secrets used in the log, and rotate secrets if in doubt.

### A device you don't recognise was paired

1. Tap **Remove it** on the in-app notice, or run `fy device revoke <device>` at the machine.
2. Look at the audit log for when and over which carrier it was paired.
3. Ask who could have paired it: that needs `fy pair` at the machine, or a fresh passkey on a device
   you own.

### You lost your passkey

1. At the machine, run `fy passkey window <device>`. This re-opens that device's passkey sign-up for
   **10 minutes, for one passkey**.
2. On the device, open Settings › ‹machine› › Machine › Security and tap **Add a passkey**.

### One machine was hacked

1. **Stop using it from the app** and take it offline.
2. On your phone, **remove that machine** from the app (Settings, open the machine, its **Machine** tab › **Host checks**). This deletes its device
   key and its notification subscription from the phone.
3. **Don't clone from it.** If you already cloned from it, check the other machine's Profiles tab, under **Built from**:
   everything it copied says **Copied from** it.
4. Rotate any secrets and accounts that machine held. Treat everything on it as exposed.
5. Rebuild it, install Ferretry fresh, and pair again.

### The app's signing key or deploy was compromised

Follow [If the key is compromised](pwa-release-signing.md#if-the-key-is-compromised). In short:
remove the secret, make a new key, deploy, then on each device clear the site's data and reinstall.
Until then, revoke devices or shorten the unlock on your machines: a poisoned app has full access on
any unlocked machine.

### The relay is misbehaving

Nothing to rotate: the relay never holds a key or code. Use the **direct** carrier if you can reach
the machine, or [run your own relay](cloudflare-relay-self-hosting.md).

## What this does not protect

Said plainly, because "zero trust" sounds like more than it is:

- **Anything inside an unlock.** While a machine is unlocked for a device, that device — and any code
  running in the app on it — has full access there, with no more prompts, until the unlock ends. Closing
  the page does **not** end it. Only adding a device still asks. This is the price of "unlock once".
- **A hacked machine.** Everything ends on the machine. Malware running as your user can read the
  daemon's state, its token file and its secrets.
- **Code running inside the app.** It can _use_ every machine's key (never copy it) and raise passkey
  prompts. **Only accept a passkey prompt you expected** — the prompt names the machine and the act.
- **A first passkey is not proven to be real hardware.** In a new device's first 10 minutes, code in
  the app could register a software passkey instead. Your other devices are told when a passkey is
  added.
- **The first time you open the app.** Your browser trusts whatever the site serves at that moment.
  A deploy that ships a new service worker can replace the checker; this is only sometimes detected.
- **Chatting with agents.** An agent that is allowed to use tools will run commands when asked. Access
  settings don't change what an agent will do.
- **An MCP App is somebody else's code.** The frame it runs in is locked down and every call it makes asks you first, but
  the sheet is only the page's own control: a device you gave `fleet.use` can make the same call without it.
  [Details](#mcp-apps-and-the-two-token-exceptions).
- **Someone at the machine.** `fy` with the token file is never limited. Anyone at an unlocked keyboard
  has the machine.
- **The 30-day idle window.** A device used once a month never expires. Revoke devices you stopped
  using.
- **Relay metadata.** The relay sees your machine's fingerprint, IP addresses, timing and sizes.
- **What a compressed agenda answer's size can say.** The agenda lists (a ferret's board, the roll-up and the machine
  agenda) are sent compressed, so their size depends on their words, and someone who sees sizes and can also get a ferret to
  put text of its choosing in the same list could guess the other words in it, a byte at a time. We keep out of these lists
  everything that is a credential: an input ask's list words are one fixed sentence (never a secret's name, length or
  source) — in the words it has now and in every wording its edit history kept (`revisions[].previous.subject` and `.why`, left
  behind when you reword an open input; the one-item read keeps them) — and no pairing code, token, secret value or pane, page or vault text has a field in them. These stay in, each
  accepted on purpose:
  - **Opaque ids** (an input, plan, 2FA-stage or phone-approval id): they authorise nothing, since acting on one needs your
    own unlocked credential, and every ferret can already read them.
  - **Names a ferret supplied in a sign-in or paste plan** (a program, a site, the secret a paste goes into): the ferret chose
    them, so the list tells an observer nothing the ferret does not already hold.
  - **The digest of a held configuration change** (`confirms.etag`): a digest of a settings file that cannot hold a raw
    secret, and Allow still needs you; the same class as the hashes in the ferret list.
  - **Account and place metadata on an ask** (a paste plan's route names, taken from the line you submitted; a task plan's
    candidate count, place and fixed reasons a candidate is unavailable; an approve-on-phone ask's place and whether the
    account is known): the daemon's words about where, and for which account, a sign-in happens, never a credential. Accepted
    because guessing one of them tells an observer a site or an account name, which opens nothing, and the route names are
    the ones the ferret itself put in the line you submitted.
  - **Your own answers, notes, held replies and form values** on an ask: words you chose to send a ferret, not credentials.
    Nothing asks you to type a password, code or secret there (those go through the input form), so **don't paste one into
    an answer or a reply**.
  - **The tail of an ask's conversation** and the ferret's own text: the ferret wrote it, or you said it to the ferret.
    We did not add padding to a size bucket; that is a gap (see [Known gaps](#known-gaps)).
- **The device's held reads.** So a screen can draw what this phone already has before the machine answers, the app
  keeps the last answer of each read a plugin's route opts into (`keep: true`), per machine, in this browser (`fy-held`,
  IndexedDB), and asks the machine only "has it changed?" next time. **Which reads:** only a `GET` whose manifest entry says
  `keep: true`, that is not `noStore` (the manifest's word for "may carry credentials, working-tree bytes or a live
  feed"), and whose family is not one of `secrets`, `pair`, `pairing`, `passkeys`, `unlock`, `auth`, `logins`, `accounts`,
  `git-accounts`, `grants`, `input-requests`, `phone-approvals`, `security`, `audit`, `push`, `tunnel`, `connector`,
  `vault`, `config`, `mcp`, `terminals`, `shells`, `browser` — a second lock the manifest cannot open
  (`packages/app/src/client/held-routes.ts`, one test per family). A route that is `noStore` today and wants to be held must
  drop `noStore` and write why a sealed copy at rest is acceptable beside `keep`. **The ferret list** (`GET /v1/ferrets`) is kept: it holds each ferret's name, title, folder, state, notice, login, runtime, harness conversation (resume) id, transcript path, provenance, quota and waiting condition (no tokens, no pane, vault or credential text), so a held list shows those to anyone who can open the browser's files and the key; a grant refusal (`403 grant_*` other than a step-up) drops it. **How it is stored:** one row per read,
  `{ etag, body }` as JSON sealed with AES-GCM under a non-extractable key per machine, additional data = the machine's id
  and the read's key; the row's name is a hash, so the route and its parameters are not in the clear (the machine's id is,
  to find its rows). **It is a speed bump, not a vault:** the browser keeps the key beside the data, so it stops a casual
  read of the raw browser files and a backup taken without the page, and does **not** stop code running on this origin
  or anyone holding your unlocked phone. **A read verifies, never trusts:** any page on this origin can write IndexedDB, so
  a row that is of another format, names another machine, does not open under this machine's key and this read's
  binding, or opens to something that is not `{ etag, body }` is treated as absent and deleted; and a key row that is
  not a non-extractable AES-GCM key (a page replaced it with its own) wipes the machine's rows and key, and a fresh key
  is made. That stops a row written **without** the key: an edited or backed-up file, a row swapped between reads or
  machines, a foreign format. **Declared gap:** a script running on this origin can ask the stored key to seal a row of
  its own, and that row **is** drawn (as it can ask the key to decrypt). The client hands a plugin only a guarded view of
  the store, which refuses a read of a route that is not kept. **Declared gap:** an
  older, valid copy of the same read, put back whole, opens (nothing signs the moment); the live answer then replaces it
  by its etag, and the "as of" time it shows is the one stored beside the row, clamped to now. **Bounded:** per machine
  256 reads, 4 MiB sealed, 512 KiB each, oldest-saved first out; an answer over the entry limit is not held. **Wiped**
  (the machine's rows and key, and the database itself when it was the last machine): when you unpair, forget or remove the
  machine or pair it again (`packages/app/src/shell/runtime.ts`, `#drop`); when it refuses this device (`4403`) or the
  daemon at its address is not the one paired (`#refuse`); and whenever a plugin's standing on the machine changes (the
  standings handler in `#open`). A plugin list read that got no answer (no connection, a timeout, a `5xx`, a damaged
  answer: a daemon restarting after an update) is not a standing change; the next real answer is compared with the last
  one. A refusal (`401`/`403`, a locked device included) and another protocol are answers, and wipe. A read that
  began before a wipe cannot write itself back. Clearing site data does the same
  by the browser's own hand. A narrowed device grant that leaves every plugin's standing alone is **not** a wipe trigger: the
  held body is drawn until the live read is refused (a declared gap).
- **The chat's held tail on this device.** So a chat opens on a bad link, the chat's three reads — the transcript tail
  (`GET /v1/ferrets/:ferretId/log-page`, the tail only; an older page is never held), the send ledger (`…/sends`) and the
  queue (`…/queue`) — are `keep: true` reads held in the device's held store (above: sealed, a speed bump, wiped on
  unpair, `4403`, a changed standing and a grant refusal (a `403 grant_*` other than a step-up request: the held read is dropped
  from the store and the chat stops drawing it, however the refusal and the first paint ordered), bounded). They were `noStore`; each dropped it and says why in its manifest entry.
  The chat draws them with "As of 3:42 PM" (Pacific) until the live read lands. **A return reads only what is new:** the first
  live read starts from the held tail and asks for the records after its `end` (`?from=<end>&file=<token>`, the daemon's own
  earlier answer, which the daemon proves again: another file or a place past its end is a `409` and the whole tail is read);
  the tail it then holds again is the held one joined to what came back, written to the same sealed key (so every wipe above
  drops it). **Declared gap:** that return skips the whole-tail read whose tag changes when a Vault mask changes, so a value
  masked AFTER a line was held is not re-masked in that line until the next whole-tail read; the held text was already drawn
  from the store before this, so no new text reaches the screen. **What is at rest is the transcript as the chat shows it, not only text:**
  the daemon's redacted tail (only values the Vault already knows are masked), so tool-call and tool-result rows, a
  ferret's replies that **quote anything the ferret saw**, and the words of your sent and queued messages are in it. That is
  wider than the 50-text-message copy it replaces (no tool output); it is bounded by the entry limit (a tail over 512 KiB is
  not held) and it is the same text you can read in the chat. **Accepted risk:** your own messages hold whatever you typed
  or pasted into them; **don't paste secrets into a chat.** Not held: questions, permission or sign-in prompts, input
  requests, attachments or images, terminals, vault material, and never the words you typed that have not been sent yet
  (the outbox, a separate store, not encrypted, wiped only by your own unpair). **Held rows are display only:** nothing
  drawn from the store is ever sent or queued again — the outbox is the only sender — and a held ledger row still open is
  marked unread from the moment the store saw it, so it never claims the daemon's current word. **It also stays readable, read-only, on a locked machine:** the chat drops its held tail only on a grant refusal, never on a lock.
- **The Inbox's held roll-up on this device.** So the Inbox draws what waits on you before the machine has answered, the roll-up
  read (`GET /v1/agenda/open`, `keep: true`, no longer `noStore`) is one of the device's held reads (above). The app asks for it
  as `view=summary`: every open and parked ask as a list row, which leaves off the long prose a list row never draws (premise,
  decided, still open, impact, context, the main tab, the ferret's own tabs, the folded detail), on the item and in each
  revision's record of what it said before. **At rest, then, is whatever else a row carries:** the title, the reason, the ask
  and its options, the questions, form field definitions, steps, links, the ask's history entries and your replies, answer
  receipts, and who raised it and when. An `input` (secure entry) ask already arrives with the list's fixed sentences, so a
  secret's name, length and origin are never in a row. **Why that may be held, where `noStore` said it may not:** the route
  serves authored ask text only (its guard: no pane, page or vault text); nothing in it is a credential, a working-tree byte or
  a live value whose worth is freshness, because the next read confirms or replaces it by its etag (`304` when nothing moved)
  and an answer is always sent with its ask's version, so the machine refuses one that was shaped from a changed ask
  (`ask_changed`). **A ferret's ask can quote anything the ferret saw**, and that text is in a row: an accepted risk, the same
  one the Inbox's old offline copy carried. What is **drawn** from a held roll-up is a smaller whitelist than what is held:
  title, reason (2,000 characters), option labels, when it began waiting, for an open item or notice on your turn, newest 100
  per machine, read only with no answer control, under "As of 3:42 PM" when it is more than 10 seconds old, and gone the moment
  the machine's own read lands. **A machine that wants its unlock (the 8 h ended) still draws its held rows,** read-only, beside its one Unlock: the owner's ruling is that reads are not what is risky, writes are, and every act still needs the passkey. Held rows are never counted and never make "Nothing needs you" true. Bounds and wipes are the
  held reads' own (unpair, `4403`, a narrowed standing); the old `fy-agenda-offline` database and its own key are no longer
  written or read. The answers you gave and have not got through are a separate store (below), never wiped by a refusal.
- **What this device keeps of what you answered.** An agenda answer you give is kept in this browser (`fy-agenda-outbox`, IndexedDB)
  from the moment you give it until the machine has it or refuses it, and so are the chat messages you typed and have not
  sent (above). **They are not encrypted** — the sealing above covers only the offline copies — so anyone holding your
  unlocked phone, or code running on this origin, can read them. An answer is stored first and sent after, under one request
  id the machine uses to apply it once. They are deleted when the machine has the answer or refuses it, and **wiped only by
  your own unpair** — never by a refusal or a closed session, which a relay can forge. If this browser cannot store an answer
  (a private window, a full disk), the app says it is not saved and it goes only while that page stays open.
- **Being cut off.** A relay or network can drop your traffic.
- **Device health.** Nothing checks your phone's OS version, screen lock or disk encryption.
- **Clone from a machine you don't trust.** The preview shows every command, but only you can decide
  to leave one out.

## Known gaps

| Gap                                                                                                              | Where it is declared                |
| ---------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Code in the app has full access on every unlocked machine                                                        | [zero-trust](design/zero-trust.md)  |
| On a ferret set to `allow-once`, an unlocked `fleet.use` device can run an MCP App's tool with no person looking | [grants](grants.md#declared-gaps)   |
| A refusal before a route runs (no credential, switched-off grant, missing step-up) isn't in the audit log        | [audit](audit.md)                   |
| A real authenticator's passkey ceremony is tested only with software authenticators                              | [zero-trust](design/zero-trust.md)  |
| A clone made with `fy` (no browser) records the source only by the name it gave itself                           | [cross-daemon](cross-daemon.md)     |
| A machine chooses the words after its own name in its notifications                                              | [cross-daemon](cross-daemon.md)     |
| Compressed answers are not padded to a size bucket, so a length can still differ by a byte                       | [relay-protocol](relay-protocol.md) |
