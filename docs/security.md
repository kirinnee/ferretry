# How Ferretry keeps your machines safe

This page explains Ferretry's security model in plain words: what protects you, what each layer
stops, what to do when something goes wrong, and what is **not** protected. It describes what is
built on `main` today.

The detailed contracts live elsewhere. This page links to them and does not replace them:
[zero-trust design](design/zero-trust.md) · [pairing](pairing.md) · [grants](grants.md) ·
[relay protocol](relay-protocol.md) · [signed releases](pwa-release-signing.md) ·
[secrets](secrets.md) · [audit log](audit.md) · [one hacked machine, path by path](cross-daemon.md) ·
[the security details, one page per topic](security/index.md).

## The short version

- **Your phone holds a key that can't be copied.** No password or token is stored or sent anywhere.
- **Every connection is encrypted end to end**, between the app and your machine. The relay in the
  middle can't read it.
- **You unlock each machine once with your passkey** (Face ID, Touch ID or a PIN). Until you do, the
  machine refuses everything. After it, you have full access for **8 hours** by default.
- **One passkey covers the next minute.** After you use your passkey, nothing else asks for it for the next minute on this device (you can make it 0, 5 or 15). Each new passkey starts the minute again.
- **Some things always ask**: adding a device or giving it more, a secret shown or copied, a passkey added or removed, making the minute longer or the unlock off, a standing sign-in rule, and the two files that say who may do what and how strong a yes must be (`gate.yaml`, `accounts.yaml`).
- **Adding a device always asks for your passkey again**, even while unlocked.
- **A public registry can be read by anyone.** Making it public always asks for a fresh passkey — from a device that just proved it; the host's own admin token and a ferret are refused, so it is done from the app. Guests read only that registry, code plugins stay members only, and turning it off ends live guest sessions. Copies already taken stay.
- **Loosening any security setting only works at the machine**, with the `fy` command.
- **Each machine is separate.** A hacked machine can't sign in to your other machines.
- **The 5.0 daemon keeps moved private files private across restarts.** Its whole-home fence checks every open;
  [the kernel fence design](design/kernel-fence.md) explains the scoped openings, copy masks and remaining limits. Where an overlay filesystem renumbers its folders the fence refuses any walk through a folder of that overlay instead of trusting a stale pin ([why](design/kernel-fence.md#folders-that-change-their-inode-number)).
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

| Layer                              | What it is                                                                                                                                                                                                                                                           | What it stops                                                                                                                                                                                                                                                                                      |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **Device key**                     | When you pair, the app makes a key the browser **won't let anyone export**. The machine keeps only the public half. One key per machine. The key is replaced every **30 days**.                                                                                      | A copied browser profile, backup or stolen storage can't sign in. A key never works on a different machine.                                                                                                                                                                                        |
| **Mutual handshake**               | Every connection, direct or relayed, starts with both sides proving who they are. The machine proves it matches the fingerprint in the pairing QR code. Your device proves it holds its key.                                                                         | Someone pretending to be your machine. A captured message can't be replayed in another connection.                                                                                                                                                                                                 |
| **Encrypted channel**              | After the handshake, everything is encrypted between the app and the machine.                                                                                                                                                                                        | The relay, Cloudflare, or anyone on your Wi-Fi reading or changing your traffic.                                                                                                                                                                                                                   |
| **Access lease + silent renewal**  | A connection's permission lasts **15 minutes**. The device renews it quietly by signing a fresh challenge.                                                                                                                                                           | A connection living on after you revoke the device. Each renewal re-checks that the device is still allowed.                                                                                                                                                                                       |
| **12-hour cap**                    | No single connection lasts longer than **12 hours**. Then it opens a new one with a fresh proof.                                                                                                                                                                     | One long-lived connection that never proves itself again.                                                                                                                                                                                                                                          |
| **Passkey unlock**                 | Before you unlock, the machine answers **every** request with "unlock first". One passkey confirmation unlocks it for this device for **8 hours** (you can set 1 hour to 7 days). The **machine** checks the passkey.                                                | A stolen laptop, a copied key or a stranger's device doing anything at all without your face, finger or PIN. A device paired as a **phone** starts with this unlock **off** (see below).                                                                                                           |
| **Fresh passkey to add a device**  | Making a pairing code, or giving another device more access, asks for your passkey **for that one act**, even inside an unlock. One confirmation adds one device.                                                                                                    | A thief with your unlocked phone pairing a device of their own, or handing one more access.                                                                                                                                                                                                        |
| **Per-device access**              | Each device has its own permissions. Whoever adds a device says **phone or laptop** (`fy pair --phone                                                                                                                                                                | --laptop`): a laptop is unlocked with a passkey first, a phone's own screen lock is its check. Each device's unlock has its own switch in Settings › Devices, and turning one off asks for a passkey. `fy pair --limited` makes one that can only read and chat. Any device can be narrowed later. | A device doing more than you meant it to. No device can give another more than it has itself. |
| **"At the machine" = only `fy`**   | Only the `fy` command on the machine skips the rules. It proves itself with a token file that only someone on the machine can read. A browser on the machine is an ordinary device.                                                                                  | A tunnel or proxy to the machine (`ssh -L`, `cloudflared`, `tailscale serve`) being mistaken for you.                                                                                                                                                                                              |
| **Settings only tighten remotely** | From any device you can make security stricter. Making it looser (a longer unlock, a switch turned off) only works at the machine: `fy daemon security set`. The one exception is a device's own unlock switch, which that device can turn off with a fresh passkey. | A thief or a hacked app quietly weakening your settings.                                                                                                                                                                                                                                           |
| **Idle expiry**                    | A device that **nobody used for 30 days** is removed and must pair again. "Used" means a real person touched it. An open tab doesn't count.                                                                                                                          | A forgotten laptop or old phone keeping access forever.                                                                                                                                                                                                                                            |
| **Instant revoke**                 | Removing a device closes every connection it has and ends its unlock, at once.                                                                                                                                                                                       | A lost device staying connected.                                                                                                                                                                                                                                                                   |
| **Pairing limits**                 | A pairing code lasts **2 minutes** and works **once**. It is only sent after the machine has proved itself. A machine pairs at most **32 devices**, and at most **10 new devices an hour** on each carrier.                                                          | Guessing or reusing a code. A flood of new devices through the relay.                                                                                                                                                                                                                              |
| **Audit log + alerts**             | The machine keeps a log of who paired, what changed, terminals, secrets used and agents started. Names and ids only — never codes, keys or secret values. Your other devices are told when a device or passkey is added.                                             | A new device sneaking in unnoticed. Not knowing what happened after the fact.                                                                                                                                                                                                                      |
| **Signed app releases**            | Every app release is signed. The installed app checks the signature before it updates.                                                                                                                                                                               | A hacked web deploy silently replacing an app you already installed.                                                                                                                                                                                                                               |
| **Relay sees nothing inside**      | The relay only passes sealed messages. It sees addresses, timing and sizes — not content.                                                                                                                                                                            | The relay operator reading chats, keystrokes, codes or keys.                                                                                                                                                                                                                                       |
| **Secrets are used, never read**   | An agent names a secret. Ferretry runs a command with the value in that command only. No screen or API ever shows the value, except a secret you mark "In every terminal": every ferret can read those.                                                              | An agent or a device ever holding your credentials. See [secrets](secrets.md) for its limits.                                                                                                                                                                                                      |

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
- **And the lasting acts.** Saving a code seed, approving a plugin, installing from a catalog, installing tools on this computer (where sudo asks, the
  password goes to one sudo and is never kept: [details](security/tools-password.md)), moving a ferret to another
  machine (on each machine) and choosing
  "Use automatically" for an account always ask for a fresh passkey too, whether or not the unlock is on
  (owner ruling 2026-12-17). Approving a plugin and choosing "Use automatically" ask it of every caller, so the
  machine's own command line cannot do either without one; a catalog install and a ferret move still exempt the local caller.
- **Want more prompts?** In Settings › ‹machine› › Machine › Security, turn on **ask again for each
  change**. Then terminals, file writes, secrets, fleet changes, permission changes, removing devices,
  browser control and warden changes each ask again, for a window you choose (0 means every time).

**The cost, said plainly:** while a machine is unlocked, anyone holding your unlocked phone — or any
code running in the app — can do everything you could, on that machine, until the unlock ends. They
still can't add a device. Shorten the unlock, turn on "ask again for each change", or revoke the
device.

**A device paired as a phone has the machine unlock off by default** (owner ruling 2026-12-17). Its own
screen lock is then the only check, so that phone counts as "a machine is unlocked" for as long as it
stays paired. Only the lasting acts and the add-access acts still ask for your passkey. Turning the
unlock off for a device is a loosening: it needs a fresh passkey from that device, or `fy` at the machine.
Turning it back on is free.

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

| If…                                                                                                            | What the attacker can do                                                                                                                                                                                                                                                                                                                                                                                                                                                               | What they can't do                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Someone copies your accounts to another machine**                                                            | Nothing alone: copying accounts is the same sealed copy as secrets, bound to the other machine's key, but it is stricter: a passkey on EACH machine (`copy-accounts` on the sending one, naming the other machine, the accounts and whether 2FA seeds go; `import-accounts` on the receiving one), every time, from a paired device that may configure secrets and fleet. The machine's own admin token and every ferret are refused.                                                  | Read a password in the browser or a relay (they carry ciphertext only), copy a 2FA seed you did not tick, or overwrite an account the other machine already holds. See [Secrets](secrets.md#accounts-travel-in-the-same-copy). |
| **Your phone is stolen, and it's locked**                                                                      | Nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Use the app's key — it only works in the unlocked browser.                                                                                                                                                                     |
| **Your phone is stolen, unlocked, but no machine is unlocked**                                                 | If the phone was paired as a **laptop** (unlock on), nothing on your machines is **done**: every request is refused until someone unlocks with your passkey. **A phone paired as a phone has the unlock off, so this row does not apply to it: it is the next row.** The thief **can read, read-only,** the copy the app already held for those machines (the Inbox's open asks and the ferret list: names, titles, folders, states): reads are not the risk, acting is.               | Unlock without your face, finger or PIN.                                                                                                                                                                                       |
| **Your phone is stolen, unlocked, and a machine is unlocked**                                                  | **Everything you could do on that machine** until the unlock ends: terminals, secrets, starting agents. For a device paired as a **phone** (unlock off by default) that is for as long as it stays paired, with only its own screen lock in the way.                                                                                                                                                                                                                                   | Pair a device of their own or give one more access (fresh passkey). Loosen settings (only `fy`; the one exception is a device's own unlock, which needs its fresh passkey). Outlast a revoke.                                  |
| **Someone copies your browser storage or a backup**                                                            | Nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Sign in. The device key can't be exported, so a copy is useless.                                                                                                                                                               |
| **Someone copies the machine's whole state folder** (a backup, a tarball for a bug report, a synced directory) | Where the vault key was born in the **system keychain**: nothing — the folder holds ciphertext and no key. Where discovery permits a file key (no service/session bus, or a pristine Linux install missing gjs), it is beside the store at `state/vault/vault.key`: **everything sealed** in it. `fy doctor` says which. An unavailable or locked keychain refuses; it never falls back to a file. A process of your own user can still ask an unlocked keychain on most Linux setups. | Open the Vault with the key in a keychain; where it is a file, keep the folder out of backups and bug reports. See [Secrets](secrets.md#where-the-key-rests).                                                                  |
| **The relay or Cloudflare is hacked**                                                                          | See when you connect, from which IP, for how long, and message sizes and timing (keystroke rhythm on a terminal). Drop or delay traffic.                                                                                                                                                                                                                                                                                                                                               | Read or change anything you send. Pretend to be your machine. Learn your device id, codes or keys.                                                                                                                             |
| **The app's web deploy is poisoned**                                                                           | If you have **never installed** the app, or the deploy ships a **new service worker**, run its own code in the app — with full access on any machine that is unlocked.                                                                                                                                                                                                                                                                                                                 | Silently replace an app you already installed with different files: the signed release check refuses it. Add a device without a passkey.                                                                                       |
| **A malicious website**                                                                                        | Nothing special. It is a different site.                                                                                                                                                                                                                                                                                                                                                                                                                                               | Read the app's keys or storage. Embed the app (it refuses to be framed). Use your passkey (passkeys are tied to the app's address).                                                                                            |
| **A sign-in page changes its form** (a "Use automatically" account)                                            | Nothing is typed. The screen asks **once**, on a picture of the page, and fills only after your yes; a form you have signed in on yourself, and the site took, counts as seen. A changed form is a new form and asks again. It no longer switches the rule off.                                                                                                                                                                                                                        |
| **A local tunnel or proxy to the machine** (`ssh -L`, `cloudflared`, `tailscale serve`)                        | Reach the machine as an ordinary **device**: it must pair and unlock like any device.                                                                                                                                                                                                                                                                                                                                                                                                  | Count as "at the machine". Only the `fy` token file does that.                                                                                                                                                                 |
| **A plugin you approved on a machine is malicious**                                                            | Run its client half in a sealed frame in your app, and read everything its own panel is shown and its own routes answer. Send that out by a frame trick (navigate, prerender, WebRTC), with your IP address.                                                                                                                                                                                                                                                                           | Reach another machine, another plugin's routes, the app's keys or storage, or your passkey. Run without your yes, or update itself: every new version needs your passkey.                                                      |
| **A hacked machine serves a different plugin file**                                                            | Nothing runs: the app runs a half only if its hash is the one in the machine's signed list, and a list is believed only if it is signed by the key you paired with.                                                                                                                                                                                                                                                                                                                    | Make the app run a file the machine did not sign. (A hacked machine **can** sign its own list: [details](security/plugins-from-a-daemon.md).)                                                                                  |
| **One of your machines is hacked**                                                                             | See [below](#if-one-machine-is-hacked).                                                                                                                                                                                                                                                                                                                                                                                                                                                | See below.                                                                                                                                                                                                                     |
| **You lose your passkey**                                                                                      | Nothing — this is a lockout, not an attack.                                                                                                                                                                                                                                                                                                                                                                                                                                            | —                                                                                                                                                                                                                              |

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
- **Open a worker computer.** A worker that takes commands checks your passkey itself, over its id, the name it calls itself, what it reaches, the ferret and the
  time. A hacked machine can use a yes you gave **while it lasts** (it says which ferret is asking), and can not make one, make one longer, or use it
  on another computer ([how](remotes.md#commands-on-a-worker)). **End** goes through that machine too, and so does the word that a yes was not
  taken. If the machine is hacked, end it at the worker: `fyw yes-from --remove`, or stop `fyw`.
- **Run code in the app** with the data it sends. The app blocks inline scripts, shows text as text,
  and runs drawings and HTML previews in locked-down frames. On Chrome and Edge, Trusted Types also make
  the browser refuse any markup the app's own highlighter didn't write. No path was found.

**Why the last point matters:** the app is one website for all your machines. If code ever did run
inside the app (a poisoned deploy, or a bug), it would have **full access on every machine you have
unlocked**, until each unlock ends — even after you close and reopen the page. It still can't copy the
keys or add a device.

## Public registry guests

Anyone with a public registry's link can read and install its non-code items, without a code or sign-in.
A guest session reaches only that registry's guest routes. It cannot reach the machine's main routes,
member passkeys or other registries. Private and unknown registries give the same refusal. Guests
have their own small pool on every carrier (4 direct or tunnel, 2 relay), are never counted as proved, end after 30 seconds
idle and 2 minutes at most, and share a request and byte budget per source and per registry, and a guest's cache miss never waits ahead of
the owner's writes; opening again checks that the registry is still public. Guest limits are applied to the guest only, after
its first record says it is one: they never refuse a connection, and a guest holds no more than 2 sockets and is admitted at
most 10 times a minute per address. **Declared gaps:** (1) a guest's connection still spends its address's ordinary
30-a-minute connection allowance like any unproven caller's (a proved device's connection hands its place back), so someone with the link who makes 30 connections a minute from the
address a paired device or member also uses can keep that address waiting until the minute ends; it was true of any caller
before guests and is unchanged ([registry](registry.md)). (2) The hosted relay cannot tell a guest from anyone else, so a
stranger with the link can use up the relay's arrival window and daily byte allowance and keep the owner's devices off the
hosted relay until it resets ([registry](registry.md)); direct and tunnel are not affected by that one.
Turning public off closes live guest sessions. Copies already taken stay. The relay sees the same
fingerprint, IP addresses, timing and sizes as for a pairing link, never what the guest reads.

## Plugins from a daemon

A machine can serve the client half of a plugin you added to it; the app runs it in a sealed frame that reaches only that machine's own plugin routes. The app's signed-release check does not cover it: it is trusted because the machine signed it and you approved it. Declared in full on one page: [Plugins from a daemon](security/plugins-from-a-daemon.md).

What an added plugin may do, what its approvals ask, and which bridges, jobs and OS limits are built or still planned: [Code plugins: what it may do](code-plugins.md#what-an-added-plugin-may-do-and-what-nobody-checks).

## MCP Apps, and the two token exceptions

An MCP App is code written by whoever runs the MCP server, drawn inside your chat; and a running ferret can ask for a renewed token in exactly two places. Both are declared on one page: [MCP Apps and the two token exceptions](security/mcp-apps-and-tokens.md).

## What to do when something goes wrong

### Lost or stolen phone

1. **Revoke the device.** At the machine: `fy device ls`, then `fy device revoke <device>`. Or from
   another device: Settings, open the machine and its **Machine** tab, then **Devices**, find the device and tap **Revoke**. This
   closes its connections, ends its unlock and forgets its passkeys, at once.
2. Do this on **every** machine that phone was paired with.
3. Check the audit log for what it did: Settings › ‹machine› › Machine › Security log, or `fy daemon audit` at the machine.
4. If it could have reached an unlocked machine, assume it could do anything there: check sessions,
   terminals and secrets used in the log, and rotate secrets if in doubt. A phone paired as a phone has
   the machine unlock off, so if its screen was unlocked it could do this without any passkey until you
   revoke it (step 1, from another device or at the machine). Do that before you read the log.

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

## Host Antigravity sign-in

Antigravity ferrets share the owner's terminal sign-in in place (`store: host`). Logins asks the kernel to link exactly
one host token and, when present, agy's existing onboarding record into each Antigravity ferret's private HOME.
It never invents or changes the owner's data-use consent: absent onboarding leaves agy's own consent screen intact.
If that host record was removed after launch, revive refuses its stale private symlink until the owner removes it.
The empty unified-session marker is created exclusively at its literal private HOME path without following links;
an existing regular marker is retained and any other kind is refused. Antigravity credential placement is limited to one ferret's
matching scope and uses descriptor paths for creation and cleanup. Hosts without descriptor paths, including macOS
without them, are unsupported and fail closed. Codex retains its existing checked-path fallback. A failed placement
atomically quarantines the destination before checking its identity and link text; only a matching credential symlink
is deleted. A captured replacement stays quarantined and launch refuses. Proof never follows an unrelated destination link.
The daemon never reads or copies either file's contents, and
plugins cannot read through that link or use the capability for another receiver or destination. Other state stays in
the ferret's private HOME. The source must be a regular file with one name; a missing host file means not signed in.

The agy child and its shell tools run as the owner. They can read or rewrite the shared token and onboarding record,
and a sign-out or account change affects the owner's terminal and every ferret sharing it. The kernel admits only the
two named regular host files, proved only at placement, not for the link's lifetime. A later host-side symlink replacing
either source makes a running child follow the new target, including another host file. A future mint refuses that
source; an already running child keeps its pathname link. No copy of the host `.gemini` directory is made. It adds no OS isolation:
see [the credential-link threat model](secrets.md#a-harness-sign-in-file-in-a-ferrets-home).

## What this does not protect

Said plainly, because "zero trust" sounds like more than it is:

- **What an agent does on a worker computer after your yes.** It can do there all that the user it runs as may do, until the time is over, and
  what it changed stays. Commands and the worker run as the same user today, so one that means harm can read the worker's key or start
  something the end does not find. Give the worker a user of its own, and put your passkey's line there with `sudo`.
  **What is started in a live terminal there with `sudo` can go on after the yes is over.** You see such a terminal under Terminals, but what is typed
  in it is written down nowhere. A web page it opens there reaches what that computer reaches, its own addresses among them; of it only the site it
  was opened at is written down.
- **The rolling 5.0 preview is unsigned.** Its update, by `fy update` or one press in the app, trusts GitHub over TLS and the checksums there; a release
  demands a signature and never takes a preview ([updating](updating.md#one-press-on-the-preview)).
- **A test build asks no passkey (try instances and the owner's 5.0 preview).** Compiled in, never switched on: a release build can
  never carry it, and a test build refuses to boot off its own origin, port and marker ([grants](grants.md#test-builds-ask-no-passkey)).
- **The email of a login.** The daemon leaves it out of what it answers a ferret, a limited device, a connector or the Warden, and a
  login's short name ("Claude · work") stands in its place; the owner at the computer and a device holding `fleet.configure` are told
  it. This keeps it out of chats and away from the model makers. It is **no lock**: the harness writes the address into its own files,
  and a program running as the same user can read it there.
- **A folder you allowed in direnv.** In the mode in which nothing asks, a Claude ferret's commands load such a folder by themselves, as your
  own terminal does: every ferret there runs that file and gets what it sets, keys included. A file it reads can change without a new yes,
  by a ferret too. Ferretry refuses a ferret's `direnv allow`, but that stops accidents, not intent: a program running as you can say that yes
  itself ([project tools](project-tools.md)).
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
- **An added plugin you approve.** Approving a plugin trusts its author with your user's rights: Ferretry checks what it can see before it runs, but that check is best-effort, not a jail. A real boundary needs OS limits or a jail, and neither is built yet.
  The same sentence is on the approval screen. A plugin with no red flag means no run-time loading was _detected_, not that none can
  happen. [Details](code-plugins.md#the-principle-everything-here-holds-to).
- **An MCP App is somebody else's code.** The frame it runs in is locked down and every call it makes asks you first, but
  the sheet is only the page's own control: a device you gave `fleet.use` can make the same call without it.
  [Details](security/mcp-apps-and-tokens.md).
- **A plugin you approved is somebody else's code.** It runs outside the app's signed release, in a walled frame, trusted by the
  machine's signature and your approval. It can read what its panel shows and can still leak it. [Details](security/plugins-from-a-daemon.md).
- **A ferret's sign-in yes gates the whole browser profile.** One yes lets that ferret use every site already signed in
  there until it stops or 8 hours pass, not only the sites the request named. Secure mode (a fresh, empty profile) is the answer to
  wanting less ([details](input-requests.md#the-just-in-time-grant)).
- **A saved file can change code that runs later.** A device that may _configure_ `filesystem` can save any text file a read could
  serve in a ferret's folder (scripts, hooks, CI files included), and nothing there asks for a second look. A save is refused
  when the file changed since it was opened, when it holds a private value, and when it is the state home or has a second name.
  A save can also edit `.gitignore` and then read what its line hid (the deny list and the masking of private values still hold).
  A ferret writing in the roughly one millisecond between the last look and the rename is not prevented and not detected
  ([details](grants.md#save-file)).
- **Ferretry approves four Codex hooks for you: its own.** Codex asks before it runs a new hook. For Ferretry's four, which only tell the
  machine's own daemon that a turn ended, a permission is awaited or a compaction ran, the launch answers yes, by their exact text and
  place, in that one ferret's command. Every other hook, yours or a repository's, is still asked about. The approval covers the text,
  not the `curl` program it runs, which is only ever the system's own, never one a ferret could put in its way ([details](harness-dialogs.md#why-codex-asked-hooks-need-review)).
- **Another program of the same user can write into a running agent's input.** An agent that lives in a held pane
  (so it outlives a restart of Ferretry) reads its messages from a named pipe in a private folder. The folder keeps every
  other account out, but not another process of YOUR account, such as a tool another agent runs: it can write into that
  pipe and so type a message, or a yes to a question, as if Ferretry had. A process of your account could already do the
  same to the tmux pane of a Claude or Codex ferret. The folder's name is in no command line and no variable the agent
  sees, but it is not a secret from your own account. No sandbox closes this
  ([details](security/held-pipes-same-user.md)). What Ferretry does do is SEE such a yes: when the agent goes on with a
  question nobody answered through Ferretry, the security log gets one line, the chat says "The agent went on without a yes
  from Ferretry", and the question closes ([audit](audit.md#a-yes-nobody-gave)).
- **Someone at the machine.** `fy` with the token file is never limited. Anyone at an unlocked keyboard
  has the machine.
- **A yes that gives a right comes from the app, but a program of your own user can still get round it.** Four questions take a yes
  only from a paired device, which is the app, on this computer too: may this ferret merge, may it push to the default branch, may
  it start a ferret with no lead (an interactive one only, with the whole brief and its rights on the Request: [pack-mode.md](pack-mode.md#a-start-with-the-owners-yes)), and
  should a topic keep going on its own (its lead then merges without asking). `fy`, the MCP server, the Warden and a ferret are
  refused, and the question stays open; a no is taken from anywhere it was before. **GAP:** a ferret runs as your user, so it can use the
  machine's own token file. With it, `fy topic autonomy <topic> own`, turning Topics on for a ferret and a start with no lead still work as they do for you at
  a terminal, and it could pair itself as a device. The four questions do not close that.
- **The 30-day idle window.** A device used once a month never expires. Revoke devices you stopped
  using.
- **Relay metadata.** The relay sees your machine's fingerprint, IP addresses, timing and sizes.
- **What a device keeps, and what an agenda answer's size can say.** Declared in full, one page each, in [the security details](security/index.md): [agenda answer size](security/agenda-answer-size.md), [held reads](security/held-reads.md), [the last answers shown at the press](security/kept-answers.md), [the chat's held tail](security/held-chat-tail.md), [the Inbox's held roll-up](security/held-inbox-roll-up.md), [the Board's held pages](security/held-board.md) and [what this device keeps of what you answered](security/held-answers.md), [what Device Sync keeps](security/sync-cache.md) and [the device's held drafts](security/held-drafts.md).
- **Being cut off.** A relay or network can drop your traffic.
- **Device health.** Nothing checks your phone's OS version, screen lock or disk encryption.
- **Clone from a machine you don't trust.** The preview shows every command, but only you can decide
  to leave one out.

## Known gaps

The table of declared gaps is [security/known-gaps.md](security/known-gaps.md).

## Reveal and export boundary

| Threat                                                                 | Boundary and remaining gap                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A host admin token, ferret or under-granted device asks to read values | Refused before reading a body. A governed paired device needs configure and a passkey for each exact reveal/export subject. Reveals and exports share one ten-per-hour machine/device cap, names-only audit and alerts to other devices.           |
| A revealed value persists in the app                                   | No-store responses, memory-only display, Hide and a 30-second deadline; copying needs an explicit tap. A clipboard already copied belongs to the operating system.                                                                                 |
| A ferret pairs a fake device                                           | **GAP:** a same-user ferret holding the admin token can pair one, and can already read the key file today. The daemon cannot tell a phone from a laptop browser, so “not on the computer” cannot be promised. Review again when the sandbox lands. |
