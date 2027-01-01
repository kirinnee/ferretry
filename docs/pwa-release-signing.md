# Signed PWA releases

The hosted app at Ferretry's Pages address is a website, and a website is whatever its host serves
today. This page explains how an **installed** copy of the app refuses to update to anything Ferretry
did not sign, and where that protection ends.

The design is section D, "Signed PWA releases", of the zero-trust design (`docs/design/zero-trust.md`,
on the `feat/zero-trust` branch until it lands). This page is the runbook: the contract, the key,
and what to do when something goes wrong.

## What it does

- **Every deploy carries a signed list of its files.** The build writes
  `release-manifest.json`: the version, the commit, a release **sequence** that CI owns, the worker's
  file name, and the SHA-256 of every file in `dist/`. CI signs the exact bytes of that file with an
  Ed25519 key and writes `release-manifest.sig`.
- **The service worker serves only checked bytes.** `sw.verified.js` fills its cache only with
  files whose hash the signed list names. Once installed, it serves the app from that cache, even if
  the site changes or goes away.
- **Every page load is answered from the installed release.** Once a verified release exists, no
  navigation reaches the network: a listed page, an app route (through the `_redirects` rewrites), or
  the release's own `index.html` for any other path — the signed list and its signature included. A
  deploy that serves its own HTML at some address cannot put that document in front of anyone who has
  the app installed.
- **The headers are the signed worker's, not the host's.** The build compiles the rules in
  `public/_headers` into the worker, and every answer from a release carries exactly those headers —
  the security policy included — with a content type taken from the file's extension. Whatever the
  host sent when the file was fetched is never replayed.
- **Nothing the worker stores is trusted.** IndexedDB and Cache Storage belong to the site, so any
  script that runs on it can rewrite them. The worker stores the signed list and its signature as
  bytes, never a conclusion like "this key is trusted". It checks them again, from the key compiled
  into itself, every time it reads them. It re-hashes every cached file before serving it, and fetches
  a fresh copy of any file that no longer matches.
- **An update is checked before it is used.** On every page load, when the app opens, and each time
  the tab becomes visible, the worker fetches the list and its signature, verifies the signature, fetches every listed
  file, checks every hash, writes them into a new cache, and only then moves one pointer to it. The
  pointer is one IndexedDB record written in one transaction, so a check interrupted halfway changes
  nothing.
  A page load first finishes that check, but for **at most 2.5 seconds** (`RELEASE_CHECK_DEADLINE_MS`), so one
  reload after a newer signed release was published shows it. A site that is down, slow or serving something the
  worker refuses is waited for no longer than that: the installed release answers, exactly as an offline start
  does, and the check finishes behind the load (so the reload after it shows the new release). The wait changes
  nothing about what is trusted — the answer is still chosen by `respond`, from bytes re-verified from the
  compiled-in key.
  **The wait is paid only when a check is due.** The check runs on every page load, but a load waits for it only if
  the site has not answered a check in the last **10 minutes** (`RELEASE_RECENT_CHECK_MS`). The worker keeps the time
  of the last answered check (`checkedAt`, any answer but "unreachable") in its one IndexedDB record, so a phone on a
  slow-but-connected network pays up to 2.5 seconds on the first open after a while, not on every open. The price:
  a release published within 10 minutes of the last answered check is shown by the second reload, not the first.
  The **Reload** button of the line "Some parts are closed until you reload." does not pay that price: it has the worker check and
  install first, waits up to **25 seconds** (`NEWEST_WAIT_MS`), then loads the page in any case. When the page in front is
  itself a closed part of a newer computer, the app does this without a press, once the site has the new release, but not
  while a voice call runs or a request window stands open (`shell/takes-new-app.ts`).
  Like everything else in that record the time can be written by any page on the origin, which can only shorten or
  lengthen a wait — never change what is trusted — and a missing, unreadable or future-dated time counts as "due".
  **A failed check is remembered briefly, and a slow link skips the wait.** Two more fields sit in that record, in the
  same trust class as `checkedAt`:
  - `triedAt` — when a check found the site **unreachable**. A load inside the next **2 minutes**
    (`RELEASE_RECENT_TRY_MS`, never longer than the 10 above) does not wait, so a phone whose checks keep failing stops
    paying 2.5 seconds on every open. The next check the site answers clears it, so a link that came back picks up a
    release at once.
  - `noWait` — written by the page from the link mode (`fy-release-no-wait`, sent at start and on every change; the
    mode is Connections' "saver", `@ferretry/plugin-connections/contract`). While it is true a load **never** waits for
    the check. **The check still starts on every open and finishes behind the load**; only the wait is gone.
    **The trust bound, exactly.** `noWait` and `triedAt` can only remove a wait. They touch nothing that decides what is
    trusted: `verifyReleaseManifest`, `verifyReleaseFile`, the key chain, the re-hash of every stored byte on every read
    and the swap are unchanged, and a stored release that does not verify is still dropped. What they allow is that a page
    load is answered from the installed release without first waiting for the check, so `noWait` can serve an **older
    release** only for as long as `checkedAt` already allows — any page can write `checkedAt` today, which skips the wait
    the same way. Nothing a page writes can make the worker serve an unverified release, accept an older one over a newer
    one it has confirmed (the floor), or skip a hash. A missing, wrongly typed or future-dated `triedAt` counts as "due"
    and only a real `true` counts as `noWait`.
    **Every write of the record is serialized.** The record is one value and each write is a read followed by a save, so
    two that overlapped could put back the older one's view: a page's `noWait` write that had read the record before an
    install, saved after the swap, would have left a raw network (no active release) or an older release. The keeper
    therefore runs EVERY write of the record (the swap, the outcome and `triedAt` stamps, and `noWait`) one after
    another, and the `noWait` write patches only that field onto the record as it is when its turn comes; it never
    carries a release from an earlier read. (An earlier revision of this document called the `noWait` write safe
    without that; it was not.)
    **Files are fetched four at a time, and a check ends at its first failure.** An install fetches the changed files
    with a concurrency of 4 instead of one by one (a slow, high-latency link spends most of its time waiting on round
    trips). Each file is still hash-checked and the install is still all-or-nothing before the swap. The first file that
    fails (missing, or not matching the signed list) ends the check at once and aborts the requests still in flight, and
    every request has its own deadline (`RELEASE_REQUEST_DEADLINE_MS`, 5 minutes), so one stalled request cannot pin the
    check: the failure is recorded (`triedAt`) and the next open starts a fresh check.
    **Refusals are recorded, not shown.** What the check concluded (`lastOutcome`: current, updated, unverified,
    unreachable, or refused with its reason) is stored in that record and answered to a page that asks the worker
    (`fy-release-status`, `fy-release-check`). 5.0's page does not ask and has no release notice, so a refusal today
    is visible only in that record: the installed release keeps running and nothing is weakened.
- **Speech runtimes are listed but fetched later.** The speech runtimes (`assets/ort-wasm-simd-threaded-*.wasm`,
  12 MB, and Vosk's `assets/vosk-*.wasm`, 3 MB) are used only by people who install an on-device
  engine ([voice.md](voice.md)), so the update skips downloading them (`isDeferredReleaseFile`). It is still in the signed list: a request for it is
  answered only with bytes that hash to that list, fetched at that moment and not kept in the release
  cache. The landing page's files (`landing/`, about 2 MB) are deferred the same way, so an installed app that opens
  `/?stay` offline shows that page without its pictures.
- **A failed check changes nothing.** The installed version keeps running, and the worker records why
  (`lastOutcome`). 5.0 shows the reader no sentence about it yet: there is no release notice.
- **Every machine's push worker is the same signed file.** Each paired machine gets its own
  registration of `sw.verified.js` at `/push/<daemonId>/` for its own push subscription
  ([cross-daemon.md](cross-daemon.md) §4b). Those copies run the same release check over the same
  storage, so a page under a push scope is still answered from the verified release, and the page
  audits each copy's script the way it audits the app-wide one. The audit fetches the file without the
  copy's `?machine=` query, so it proves the signed file, not what a host might serve for that query.
- **A replaced checker is sometimes reported.** If the browser starts installing a new worker script
  while a verified tab is open, that tab asks the running worker to compare the script with the signed
  list, and warns the reader if it is not the signed worker. This only **sometimes** works. See
  [what this does not protect](#what-this-does-and-does-not-protect-against).

## The model catalog rides on it

The hosted app also serves `catalog/models.json` and `catalog/version.json` (docs/model-catalog.md §
Live updates). They are ordinary listed files, so the same signature covers them, and a daemon checks
that signature itself — with the release key compiled into it — before it takes a newer model catalog.
No second key exists for it.

## The pieces

| piece                                             | role                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------- |
| `packages/pwa/src/lib/release-manifest.ts`        | the list's format, the signature file's format, request → listed file |
| `packages/pwa/src/lib/release-headers.ts`         | the `_headers` rules, and the headers a verified file is served with  |
| `packages/pwa/src/lib/release-verification.ts`    | the verifier: signature, key chain, release order, file hashes        |
| `packages/pwa/src/lib/release-keeper.ts`          | fetch, check, cache, swap, serve; the page ↔ worker messages          |
| `packages/pwa/src/lib/release-storage.ts`         | IndexedDB, Cache Storage and same-origin fetch, behind small ports    |
| `packages/pwa/src/worker/service-worker.ts`       | the worker's composition root (wiring only)                           |
| `packages/pwa/src/hooks/use-release-integrity.ts` | the page side: asks for checks, audits a new worker                   |
| `packages/pwa/scripts/build-release.ts`           | builds the worker, writes the list and the UNSIGNED marker            |
| `scripts/ci/sign-pwa-release.sh`                  | signs the list with openssl; the key arrives on stdin                 |
| `scripts/ci/check-pwa-release.sh`                 | proves the list says only what the run decided, before signing/deploy |
| `scripts/ci/verify-pwa-release.sh`                | proves the signature before a deploy                                  |
| `packages/pwa/release-signing-key.pub`            | the public key, compiled into every worker                            |
| `.github/workflows/pwa-pages-v5.yaml`             | four jobs — build, sign, verify, deploy — key never meets the build   |

### Wire formats

`release-manifest.json` (written by `serializeReleaseManifest`; the signature covers the bytes as
served, so a verifier never re-serialises):

```json
{
  "version": "3.38.0",
  "commit": "5a2e9c7…",
  "sequence": 1234,
  "createdAt": "2026-10-13T18:18:15.000Z",
  "worker": "sw.verified.js",
  "files": { "app/index.html": "<sha256 b64url>", "…": "…" },
  "nextKey": "<optional: SPKI b64url of the next signing key>"
}
```

`files` lists every file in `dist/` except `_headers` and `_redirects` (Pages configuration, never
served as bytes) and the list and its signature themselves. `scripts/ci/build-pwa.sh` fails the
build if the list and `dist/` disagree, and the deploy job checks every hash again before it uploads.

`release-manifest.sig` is one line: `<SHA-256 of the signing key's SPKI, b64url>.<64-byte Ed25519
signature, b64url>`. The fingerprint lets the verifier say "signed by a key this app does not trust"
honestly instead of "bad signature". A build with no key writes the single word `unsigned`.

### Which release is newer

Releases are ordered by `sequence` and nothing else. The deploy workflow passes its own run number
(`PWA_RELEASE_SEQUENCE`): a counter GitHub owns and only ever raises, so neither a commit's
self-reported time nor a version number decides anything. A release whose sequence is lower than the
installed one is refused as `older`. So is a release with the **same** sequence but a different
commit — one of the two is a replay. A local build is sequence 0, which every deployed release
outranks.

Two consequences to know:

- **Re-running an old run of the 5.0 workflow is refused**: its deploy job sees that the release is older than the live one and
  publishes nothing. Deploy a fix by pushing a new commit to `rebuild/preview` (the workflow has no manual trigger).
- **Renaming `pwa-pages-v5.yaml` restarts the counter at 1**, and every installed copy would refuse every
  later release as `older`. Do not rename it. If it must be renamed, add the old workflow's last run
  number to `PWA_RELEASE_SEQUENCE` in the build job.

## What the worker refuses

| refusal         | meaning                                                                     | words the reader sees                               |
| --------------- | --------------------------------------------------------------------------- | --------------------------------------------------- |
| `unsigned`      | the `unsigned` marker, on any origin but a developer machine                | "it was not signed"                                 |
| `malformed`     | the signature file or the list is not well-formed                           | "its signature or file list was damaged"            |
| `unknown-key`   | signed by a key the worker does not trust, or one a later release retired   | "it was signed with a key this app does not trust"  |
| `bad-signature` | claims a trusted key, does not verify                                       | "its signature did not match"                       |
| `older`         | a lower sequence than the installed release, or the same one from elsewhere | "it is not newer than the version you have"         |
| `hash-mismatch` | a listed file's bytes are not the signed bytes                              | "one of its files was not the file that was signed" |

The signature is checked over the raw bytes **before** they are parsed, so nothing an unsigned list
says can influence the decision.

### Which keys a worker trusts

The **one anchor is the key compiled into the running worker** (`release-signing-key.pub` at build
time). A worker also trusts a key announced as `nextKey` by a release that verifies under a key it
already trusts. It keeps those announcing releases as signed bytes and re-verifies them every time it
reads them, so a key list written into IndexedDB by a page is never read at all. Keys are ranked in
the order they were announced. Once a release signed by a later key is installed, a release signed by
an earlier one is refused as `unknown-key`, which is how a planned rotation retires the old key.

### Unsigned builds

Local builds and pull-request builds have no key. They write the `unsigned` marker so "unsigned" is a
decision the build made out loud, never a missing upload.

- On a loopback hostname (`localhost`, `*.localhost`, any `127.x.x.x`, `[::1]` — the shared
  `isLoopbackHost` rule in `@ferretry/protocol`), the worker answers "unverified": it
  caches nothing and lets every request reach the network, so a developer sees their own build.
  This is decided from the page's hostname, which a deploy cannot change — a production origin can
  never accept an unsigned release, whatever the build said.
- Anywhere else, `unsigned` is a refusal like any other.
- **Production cannot deploy one.** The `sign` job fails when `PWA_RELEASE_SIGNING_KEY` is missing, and
  the `deploy` job runs `scripts/ci/verify-pwa-release.sh`, which fails on the marker.

## The key

### Where it lives

- **Private key:** the GitHub Actions secret `PWA_RELEASE_SIGNING_KEY` (PKCS#8 PEM), defined on the
  `pwa-release-v5` **environment**, not as a repository secret. Protect that environment **before the
  workflow first runs**: **Settings → Environments → pwa-release-v5 → Deployment branches and tags →
  Selected branches and tags → branch `rebuild/preview`, tag `v*.*.*`**. Add required reviewers if you want a human to approve each deploy.
  GitHub creates a referenced environment that does not exist yet with **no** branch policy, so
  until this is set, a workflow on any branch could name the environment and read the secret.
- **Only the `sign` job holds it.** `pwa-pages-v5.yaml` runs the jobs below (the version 4 workflow is gone: its Pages project keeps its last deployment, and a push to `main` deploys nothing):
  - **`build`** installs dependencies and builds the release, and holds no secret. Any dependency's
    install script or build plugin runs here, so nothing it produces is trusted downstream.
  - **`sign`** holds the key. It installs nothing and runs no build: it checks out the repository for
    the scripts and the public keys, downloads the built release, and signs with openssl. **It never
    signs what it has not read.** A signature makes the list's trust fields permanent for every
    installed copy, so `scripts/ci/check-pwa-release.sh` first proves the list says only what this
    run decided, from facts the sign job knows on its own. Any refusal stops before the key is read:
    - only the fields of the format, and an `x.y.z` version;
    - `sequence` is this run's number and `commit` is this run's commit;
    - `worker` is `sw.verified.js`;
    - `nextKey` is the checkout's `release-signing-key.next.pub`, or absent when that file is;
    - every path is plain and none is Pages server code or configuration (`_worker.js`,
      `_routes.json`, anything starting with `_`, `functions/`);
    - the list names exactly the files built, each with its real hash, and nothing in the release is
      a symlink;
    - `_headers` and `_redirects` are byte-for-byte the checkout's.

    So a compromised build cannot get a real signature on an attacker's next key (as good as the
    stolen key) or on a huge sequence (every later release refused as older, forever). At worst it
    spoils one release's app code, which the list still names exactly.

  - **`verify`** holds no secret and has the checkout. It runs the same check, proves the signature, and hands
    the verified bytes to `deploy` as an artifact.
  - **`deploy`** holds only the Cloudflare token, and **never meets checkout code**: it has no `actions/checkout`,
    no local action, no `nix develop` and no `bun`/`bunx`/`npx`, so no flake shellHook, bun resolution or script
    from the pushed commit runs with the token in its environment. It downloads the verified artifact and runs
    wrangler from an exact-version npm install (`WRANGLER_VERSION`, `--ignore-scripts`, in a step that holds no
    token). `scripts/validate/release-guards.sh` holds all of that for both PWA deploy workflows. Declared gap:
    wrangler's own dependencies are resolved by npm at install time, not from a lockfile.
    Every action in the workflow is pinned to an exact SHA.

- **In the `sign` job** the key reaches the signer on **stdin** (`printf`, a shell builtin, so no
  process's arguments carry it), and the signer runs without it in its environment. The signer writes
  it only to a `0600` file inside a fresh `mktemp -d` directory, which an `EXIT` trap removes. It is
  never echoed, never an argument, and never in the workspace. The signer refuses a key whose public
  half is not the committed `.pub`, and proves the signature before it returns.
- **Public key:** `packages/pwa/release-signing-key.pub`, committed. The build compiles it into the
  worker.

### Generating a key

```bash
openssl genpkey -algorithm ed25519 -out pwa-release-signing-key.pem   # keep this OFF the repo
openssl pkey -in pwa-release-signing-key.pem -pubout -out packages/pwa/release-signing-key.pub
chmod 600 pwa-release-signing-key.pem
```

Paste the whole `.pem` (including the `BEGIN`/`END` lines) into the `PWA_RELEASE_SIGNING_KEY`
secret of the `pwa-release-v5` environment, commit the `.pub`, then delete the local `.pem` or move it to
offline storage you trust.

### Rotating a key (planned)

A key is added to an installed app only one way: **announced by a release signed with a key it
already trusts.**

1. **Try the whole change first**, on a site of its own and with an app that is open and stays open. Nobody has seen yet what the
   change does to an open app: its worker may lose the release it keeps once the new worker is installed, and its pages then
   load from the site until every tab is closed.
2. Generate the new key pair (above). Do not change the secret yet.
3. Commit the new public key as `packages/pwa/release-signing-key.next.pub`. The build puts it in
   the list as `nextKey`.
4. Deploy. Every installed copy that accepts this release (signed by the **old** key) now trusts both
   keys.
5. Give installed copies time to see that release — they check when the app is opened.
6. Swap: move the new public key to `release-signing-key.pub`, delete `release-signing-key.next.pub`,
   and replace the secret with the new private key. Deploy. This release also carries a new
   `sw.verified.js`, because its compiled-in key changed; the running worker accepts it as the signed
   worker of a release it trusts.
7. Once an installed copy accepts a release signed by the new key, it refuses any later release
   signed by the old one. Its next worker carries only the new key.

A copy that was **not opened** between steps 4 and 6 never learned the new key. It refuses the new
releases as "signed with a key this app does not trust". When the browser then installs the new
worker on its own, that copy reports it as a replaced worker. Then it moves to the new worker, which
trusts the new key. Clearing the site's data (below) gets there at once.

### If the key is compromised

Someone holding the private key can sign a release every installed copy will accept, if they can
also get it served from the Pages address. Act in this order:

1. **Remove the secret** from the `pwa-release-v5` environment and revoke the Cloudflare token used by
   `pwa-pages-v5.yaml` if the same machine or account was involved.
2. **Generate a new key pair** and commit the new public key as `release-signing-key.pub` (do not
   announce it through `nextKey` — that would be signed by the compromised key).
3. **Deploy** a release signed with the new key. Installed copies refuse it ("a key this app does not
   trust"). The release also carries a new worker, compiled with the new key. The browser installs it
   on its own schedule, and while a tab is open the old worker reports it as a replaced worker, which
   in this one case is expected.
4. **Tell users to reinstall:** open the app's address, then use the browser's site settings to
   **clear the site's data**, and reload. On a phone with the app on the home screen, remove it and
   add it again after clearing the data. That installs the new worker and its release in one step.

There is no remote way to make an installed worker distrust a key it compiled in, by design: anything
that could would also be a way for an attacker to make it distrust the real one.

## What this does and does not protect against

**It protects an installed copy** against a deploy that changes the app's files, pages or headers —
a compromised Pages project, a hijacked Cloudflare token, or a CI run on the wrong ref — **as long as
that deploy keeps the signed worker.** Such a release is refused; the reader keeps the version they
had and is told. A page the deploy adds, or HTML it serves at any other address, is never loaded for
an installed copy, because every navigation is answered from the installed release. A weakened
`_headers` changes nothing either, because the worker serves the headers it was built with.

**It also protects an installed copy against a script that once ran in it** (an XSS) trying to
outlive the tab through the worker. The script cannot make the worker serve bytes it wrote into the
cache (they are re-hashed against the signed list). It cannot make the worker trust a key or a release
it wrote into IndexedDB (both are re-verified from the compiled-in key). And it cannot make a good
update look like a bad deploy (a tampered cached copy is fetched again, not refused).

**It does not protect:**

- **The first install (trust on first use).** A browser that has never installed the app trusts
  whatever the site served at that moment, the worker and its key included.
- **Against a deploy that ships a new service worker.** A browser installs a changed `sw.verified.js`
  on its own schedule, and the worker is the checker, so a deploy that ships its own worker replaces
  the check itself. The new worker need not be in charge for that: once the browser has installed it, the worker still in
  charge may no longer find a release it can verify, and pages then load from the site, although it has recorded the refusal.
  The audit described above is the only defence, and it is weak:
  - It runs **only if a verified tab is open** while the browser installs the new worker. The browser
    also checks for a new worker on its own (on navigations, on push events, and at least every 24
    hours), so the new worker can be live before the app is next opened, with no audit at all.
  - A hostile worker can always win the race. One that calls `skipWaiting()`, claims the open tabs,
    and reloads them is in control before the old worker has fetched the script to compare it. The
    tab that would have shown the warning is gone.
  - The warning is page state. It does **not** survive a reload, so even when it is shown, the next
    load under the new worker shows nothing.
  - **Nothing reaches the daemon.** The page has a typed hook for it (`onUnsignedWorker` in
    `use-release-integrity.ts`) that nothing is wired to yet; the audit log is zero-trust PR C.

  So this is **not prevented, and only occasionally detected**. Preventing it needs a client the
  deploy cannot rewrite (a native app or a browser extension), which is out of scope.

- **A server that lies only to the browser's worker install.** The audit compares the bytes the
  running worker fetches for the new script with the signed list. A host that answers the browser's
  own worker-install request (`Sec-Fetch-Dest: serviceworker`) differently from an ordinary fetch can
  pass the audit even when it does run. A static deploy cannot make that split, but as above, it does
  not need to.
- **Code running in the open app.** An XSS acts with the app's full authority while the tab is open,
  as everywhere else in the zero-trust design. What it can still do to the worker's storage:
  - **wipe it**, after which the worker has no release, lets requests reach the network, and
    installs whatever signed release the site serves at the next check;
  - **put back an older release it kept a copy of** — genuine signed bytes. Once this worker has
    installed or confirmed a newer release from the site, it remembers that release's sequence and
    never serves a stored one below it. But that memory is the worker's own, and the browser stops an
    idle worker within minutes. **The first page load after the worker restarts serves the restored
    release.** That load also re-checks the site and moves forward again, but the restored release has
    already run once. So an XSS in release N, fixed in N+1, can keep coming back: it runs again on the
    first load after each worker restart, for as long as it keeps writing N back. Clearing the site's
    data ends it. Ending it for good needs storage a page cannot write, which a website does not have;
  - **break the database** (for example by upgrading its version), after which the worker cannot read
    its record and lets requests reach the network.

  None of these lets it serve its own code, but combined with a compromised deploy, wiping the
  storage turns the next load back into a first install.

- **A browser with no service worker** (an insecure origin, some private windows): nothing is
  checked and nothing is shown.
- **The daemon.** Daemon requests never go through this cache: the worker answers only same-origin
  `GET`s, and passes everything else through untouched. A same-origin fetch of a file the release does
  not list also goes to the network; only a navigation never does.
- **A compromised signing key** — see above. The key is the root of this whole check.
- **A copy that is never opened.** Checks happen when the app is opened or brought back into view;
  there is no timer.

## Plugins a daemon serves

**The signed release covers the app's own files, and only those.** A paired daemon can also serve the client half of a
plugin its owner added to it. The app fetches that half and runs it, **outside** the signed release: nothing in the release
list names it, and the service worker does not touch it (daemon requests never pass through the worker's cache).

What covers a fetched half instead:

| Check                                      | By whom                                          | What it stops                                                             |
| ------------------------------------------ | ------------------------------------------------ | ------------------------------------------------------------------------- |
| The daemon's signature on the list         | The app, against the key this device paired with | A list or a half that this daemon did not sign                            |
| The half's SHA-256 against the signed list | The app, on every read, cache included           | A swapped, damaged or stale file                                          |
| The owner's approval of each version       | The daemon (an agenda ask and a passkey step-up) | A version nobody read; a ferret approving its own                         |
| A sealed frame with one port               | The app                                          | The half reaching the app, a device key, another daemon or another plugin |

What this does **not** give, said plainly:

- **A daemon that is itself compromised can sign any half.** The signature proves which daemon, not that its code is good.
- **No release signer vouches for it.** A half is not reviewed by whoever signs the app, and a poisoned deploy of the app
  is a different problem from a poisoned plugin.
- **The frame is a speed bump to some leaks** (navigation, prerender, WebRTC). See [plugin-loading.md](plugin-loading.md#declared-gaps).
- **Security-path plugins are the exception that keeps this small:** pairing, the passkey screens and the other
  security-path plugins run from the signed app only and are never fetched.

The contract is [plugin-loading.md](plugin-loading.md); the summary for a reader is
[security/plugins-from-a-daemon.md](security/plugins-from-a-daemon.md).

## The 5.0 preview app

`rebuild/preview` (that one branch and no other) deploys its own app to its own Pages project,
`ferretry-v5` (https://ferretry-v5.pages.dev), from `.github/workflows/pwa-pages-v5.yaml`. **This is Ferretry 5's one
hosted app** (a passkey and each browser's device key belong to the address, so it stays); version 4 keeps
`ferretry.pages.dev` for itself and no 5.x build names it. It touches none of version 4's project:

- **The preview app follows the owner's slot, not every merge.** The app refuses a daemon whose plugin contracts differ
  ("Reload to get the new app"), so deploying on every merge to `rebuild/5.0` / `rebuild/5.0-after` broke the slot-8
  daemon after any contract-changing merge, until the next slot upgrade. A merge now deploys nothing. The workflow
  triggers only on a push to `refs/heads/rebuild/preview`, a ref nobody pushes by hand (and on a stable release tag, see "The app follows releases"): the sweep kit's `upgrade-v5` and
  `reset-v5` (`migration/v4-to-v5/fixtures/sweep`), given a build stamped with commit X, fast-forward it to X, wait for
  this workflow's `Deploy PWA` job to succeed for X, and only then stop and swap the daemon. Every deploy goes to the
  project's production alias (`wrangler pages deploy --branch=rebuild/5.0`, the Pages project's production branch, a
  project setting and not a git ref this workflow reads); the signed list names the real built commit and this run's
  number.
- **The public test build follows the app.** Before the deploy, `public-build` finds the finished `v5-preview` files of the same code (none:
  no deploy); after `Deploy PWA` succeeded, `publish-build` replaces the release ([CI/CD](standards/ci-cd/index.md#rolling-preview)). If only
  that last job fails the RUN is red and the app IS live, so a consumer reads the `Deploy PWA` job, never the run.
  `served-app` and `outcome` can also make the run red after a green `Deploy PWA`. A green `Deploy PWA` says "uploaded, or already live": a re-run
  of the live commit and a release that a newer one overtook upload nothing. `served-app` says "and the right one is served"; it checks the commit
  `verify` handed on (this run's own, or the newer release's). Red `Deploy PWA`: do not assume that nothing arrived, look at which commit is live,
  then re-run all jobs. Red `served-app`: look in the run whether it uploaded anything and which commit `verify` named, wait a minute and re-run that
  job. Roll back only a bad upload of this very run, never a newer release that overtook it.
- **Never backwards, in two layers.** An installed copy refuses a release whose sequence is lower than the one it holds,
  so an older commit behind a newer run number would strand the preview. (1) The `gate` job is a **fast pre-filter**:
  it downloads the live site's `release-manifest.json` and `.sig`, proves the signature with
  `scripts/ci/verify-pwa-release.sh` and requires the pushed commit to be the live commit or a descendant of it
  (compare API), so an obviously older push builds nothing. It reads no run history (which misses a deploy made by the
  old per-merge trigger, a cancelled run and a failed re-run) and not `event.before` (which moves with a refused
  force-rewind), and it fails on anything it cannot read, prove or relate, except a 404 for the manifest, which it passes
  on because it holds no Cloudflare credential and cannot tell a never-deployed project from a wrong origin. It is not the
  authority: GitHub can re-run the `deploy` job alone, reusing a stale "allow" after the live release has moved on.
  (2) The `project` and `verify` jobs are the **authority**, in two steps before the upload, on every attempt, and
  neither the token nor the checkout is ever in the same job: the `deploy` job has no checkout at all. Their
  hand-off artifacts (`pages-project-<attempt>`, `pwa-release-verified-<attempt>`) carry the run attempt in their
  names, so a re-run of `deploy` alone finds nothing of an earlier attempt's decision and **fails closed**; re-run the
  whole workflow or push again.
  **`Read the production deployment`** (job `project`) holds the Pages-only token (in that step's environment alone, sent to `curl` on
  stdin, never as an argument) and runs nothing from the checkout: it asks the Cloudflare Pages API for the project's
  `canonical_deployment` and leaves only the fields the decision reads in an artifact (the rest of the project answer,
  its deployment configuration, never leaves the job). **`Refuse a release that goes backwards`** (job `verify`) holds no secret, so
  the scripts it runs from the pushed commit (`hosted-app-origin.sh`, `verify-pwa-release.sh`) never see the token. It
  checks the deployment is of `ferretry-v5` and that its URL is `https://<first 8 characters of its id>.<alias host>`,
  then reads and proves the signed record **from that deployment's own URL** (the alias is mutable and not bound to the
  deployment, so the alias's record must additionally agree with it, commit and sequence, or the job fails). The live
  commit is the API's recorded commit hash (this workflow passes `--commit-hash`; the old per-merge trigger's wrangler
  inferred it from its checkout), which the deployment's own record must match; a deployment with no recorded hash is
  decided by its own record. Then the live commit must be an ancestor of the commit being deployed
  (`git merge-base --is-ancestor`, on a full-history checkout; a live commit missing from it is a failure); the **same**
  commit is a no-op (the upload step is skipped and the job stays green, so the kit still sees a green `Deploy PWA`);
  otherwise this run's sequence must **exceed** the live signed sequence. The API is the only first-deploy signal: **no
  production deployment** (`canonical_deployment: null`) means nothing is older and the deploy proceeds; anything else
  that is missing, malformed, unverifiable or disagreeing (an absent field, a missing record, a stale alias) **fails the
  job**, as does any API error or answer it cannot parse. There is no bootstrap marker and no manual trigger
  (`workflow_dispatch` is gone and `release-guards.sh` refuses it, and refuses a deploy job without these two steps or
  with a secret in the second). A skipped run is green with no deploy: read the `deploy` job's own conclusion, not the
  run's. (3) A stale commit never deploys last, below.
- **A stale commit never deploys last.** The shared, non-cancelling concurrency group serialises the runs but does not
  order them: pushes A then B can run B first, and re-running an older green run does the same, so A would overwrite the
  production alias with older app code. So the `deploy` job's `Refuse a stale commit` step, the one right before
  `wrangler pages deploy`, reads the CURRENT head of the run's own branch (read-only
  `git ls-remote --exit-code --heads origin refs/heads/<branch>`) and lets the deploy proceed only when it equals
  `GITHUB_SHA`. Otherwise it logs "a newer commit `<sha>` is on `<branch>`; its own run deploys it" and **exits
  non-zero, so the `deploy` job concludes `failure`, never `success`**: a consumer that needs a green "Deploy PWA" job
  for an exact commit (the kit's upgrade gate) correctly reads a refused deploy as not deployed. A branch read that
  fails, or returns anything but one `<sha> refs/heads/<branch>` line, fails the step too: never a guess, never a
  deploy. `scripts/validate/release-guards.sh` refuses a workflow whose deploy job lacks the check before the deploy
  command (and any job `if` whose one-ref guard is followed by a top-level `||`).

- **Its own counter, key and environments.** A workflow file of its own has its own run number. It signs with a key of
  its own, kept in the `pwa-release-v5` environment (signing) while the Cloudflare credentials live in `pwa-deploy-v5`
  (deploying), so the job that signs never holds the token and the job that deploys never holds the key. Both
  environments allow `rebuild/preview` and the tags `v*.*.*` and nothing else. `scripts/local/setup-pwa-release-v5.sh` creates them and the
  key; the owner runs it once, before the first run, and commits the printed public key as
  `packages/app/release-signing-key.pub`. An environment made for the old triggers
  (`rebuild/5.0`, `rebuild/5.0-after`) gains `rebuild/preview` (and drops the others) with
  `scripts/local/setup-pwa-release-v5.sh --rules-only`, which touches no secret. Until it does, a `rebuild/preview` run
  passes `gate` and `build`, and `sign` is rejected at the environment gate ("Branch `rebuild/preview` is not allowed to
  deploy to pwa-release-v5 due to environment protection rules"): nothing is signed or deployed and the run is red.
- **One switch decides which app a build belongs to.** `FY_HOSTED_APP_ORIGIN` is read by `scripts/ci/hosted-app-origin.sh`
  and nothing else. Unset, every build is the default app's (the origin in `hosted-app.ts`), with
  `packages/app/release-signing-key.pub`, and `--defines` ALWAYS prints the origin and the key, so no build depends on a define
  being absent. Only a try app names another origin. The script names the origin, the key file and the daemon's build
  defines, so the app's links, the release key and a daemon compiled for it (`scripts/release/compile.sh`, the Nix build) agree.
  A test build is known by its switch (`FY_TRY_INSTANCE=1`), not by the address: the same address without it is a real build. The origin itself is spelled in
  one module, `packages/core/kernel/contract/hosted-app.ts`, and `scripts/validate/hosted-app-origin.sh` refuses a second
  literal.
- **One main address, and a list of others a build also accepts.** `hosted-app.ts` holds ONE main address (links, notices and the catalog
  name only that one) and `ALSO_ACCEPTED_HOSTED_APP_ORIGINS`, a list that is part of the build (never a setting, the environment of a
  running daemon or the network) and EMPTY today. Everything that ACCEPTS an address asks `ACCEPTED_HOSTED_APP_ORIGINS` (the main one
  plus the list): passkeys and step-up, the direct and tunnel connection, registry member passkeys, the browsers' pairing-screen guard. A
  daemon knows only the addresses it was built with, so a new name must be in the list of the first release that should accept it. The
  same bytes and key are right at every address; a device key and a passkey belong to ONE address, so the same phone at the second one pairs
  once more. The test build is stricter: exactly the preview's own address, never "any accepted one".
- **The served bytes are checked at every accepted address.** `scripts/ci/check-served-app.sh <origin>` reads the signed list from that
  address, proves its signature with the committed key, fetches EVERY listed file as a browser gets it and compares its SHA-256. A wrong
  byte names the file and says a Cloudflare helper may have changed it: a name behind a Cloudflare zone can have Email Address
  Obfuscation (on by default), analytics or script helpers rewrite the HTML, and the app refuses a file that is not the signed one.
  `pwa-pages-v5.yaml` runs it after each deploy (job `served-app`, no secret) and `int-after.yaml` once a night (a helper can be switched
  on later; that schedule fires only from the default branch).
- **What keeps it from releasing, and where that stops.** `scripts/validate/release-guards.sh` holds the workflow files
  to `main`: Release is triggered only by CI on `main` (and a `workflow_run` workflow runs the DEFAULT branch's file, so
  main's copy governs and this branch's copy decides nothing), CD's `main-only` job proves a tag is on `main` before it
  compiles, and nothing else can write, use an environment or read a secret except behind
  `github.ref == 'refs/heads/main'`. That is **not** "impossible from `rebuild/5.0`": a tag run uses the workflow file at
  the tagged commit, so CD's guard covers commits made after this merge only, and a tag on an older commit runs the
  unguarded file. A `v*` tag on a 5.0 commit made before the guard would still publish; no agent ever creates or
  pushes a tag (team rule), and releases are tagged only by CI's semantic-release on `main`.
- **Its Cloudflare token is its own.** The deploy reads `CLOUDFLARE_PAGES_V5_API_TOKEN` and
  `CLOUDFLARE_PAGES_V5_ACCOUNT_ID` from `pwa-deploy-v5`, names no repository-level secret has, so it never falls back to
  production's token; the setup script requires a Pages-only token for `ferretry-v5`. The signing key is still only as
  safe as push access to `rebuild/preview`: anyone who can push that branch can edit the workflow.

### The app follows releases

Once 5.0.0 is out, the app at this address must follow the release, not the preview slot: a newer preview app would tell
every real user "Update <machine> to keep using it". So the workflow has **two ways in**, and only two. The rule for both:
on the day of a release the app goes live by itself, or the run is **red** and says what to do. Never a green run without the
app, never an older app over a newer one.

1. **The preview** — a push to `rebuild/preview`. It deploys as before **until a stable tag `vX.Y.Z` of major 5 or higher
   exists** (`git ls-remote --tags`) or a stable release of it is public. The tag ends the preview, not the public release:
   the release run needs 30 to 50 minutes, and a preview push in that time could put an older app over the one that run is about to
   deploy. From then on a preview push deploys nothing; the gate stays green and says why. If the tags or the releases cannot be
   read, the run is red and nothing deploys.
2. **A release** — a push of a stable tag `vX.Y.Z` of major 5 (never one with a `-`). The commit must be on `origin/main`
   (what `cd.yaml` proves for a release). A 4.x repair or a later 6.0.0 skips quietly, with the reason.

What a release run does, in this order:

1. `gate` decides the way in and relates the tag's commit to the live app. Only `ahead` or `identical` goes on. `behind` or
   `diverged` is **red**, with the way out in the text. One green exception: the live commit itself carries a newer stable tag of
   major 5, so a newer release is live already (`scripts/ci/pwa-live-is-newer-release.sh`). A preview push keeps its quiet green skip.
2. `build` and `sign` run, and `wait-release` waits until the GitHub release is public (up to 50 minutes, read-only, no secret). An
   asset counts when its state is `uploaded` and its size is above 0. `checksums.txt` and `install.sh` must be there; `checksums.txt`
   must be whole (every line 64 hex digits and a name) and name at least the archive of every platform and a `.deb` and a `.rpm`;
   every file it names must be an asset. The `.sig` is not waited for: it exists only once a release key is set. An empty or cut-off file
   is "not yet", and one bad answer from GitHub, a broken answer included, is asked again; only five minutes of wrong answers in a row end the run (red).
3. **After** the wait, `project` reads the Pages project and `verify` proves the signed release and approves the live deployment's id. (A
   preview run does not wait: `wait-release` is skipped there.)
4. `deploy`, the one job in the concurrency group, takes a **last look** right before the upload, with curl, jq and `git ls-remote` only:
   it reads the project's live deployment id again and compares it with the id `verify` approved (`none` counts as a value). Different or
   unreadable is red: "the live app changed since this was checked: re-run ALL jobs of this run". A preview run also looks for a stable
   tag once more; one that exists is red, never a green run that deployed nothing. It also refuses a ref that moved (a branch whose head
   is not this commit, a tag that no longer names it).
5. `served-app` compares every served file with the signed list.
6. `outcome` runs last, whatever happened, with no checkout, no secret and no permission. It is **red** unless the gate said "nothing to
   deploy", or `deploy` and `served-app` and `publish-build` (unless a newer release overtook this one) succeeded; a failed, cancelled or silent gate is red too. So a
   green run of the tag means the app is live and checked.

Facts that hold in both:

- **Skipped jobs.** GitHub skips a job whose `if` has no status function when _any_ ancestor was skipped, not only a direct need
  (actions/runner#2205). `wait-release` is skipped on a preview push and `public-build` on a release, so every job below them carries
  `!failure() && !cancelled()` and names each direct need's result. `release-guards.sh` computes that from the file's own `needs`, and
  `pwa-pages-needs.test.ts` evaluates `if` and `needs` the way GitHub does for each way in, each failure and "nothing to deploy".
- The major (`5`) is held in one place: `env.FY_APP_MAJOR` of the workflow.
- On a release the build gets `FY_RELEASE_TAG=<tag>`, which `packages/app/vite.config.ts` reads for the install lines; on a preview
  push it gets nothing, so a preview app never offers a release that does not exist yet.
- `public-build` (it finds the rolling test build's files) runs for the preview only. For a tag `publish-build` puts the files of the GitHub release on
  the page `v5-preview`, so a computer that follows the preview takes the release with the button it knows ([Updating](updating.md#from-the-preview-to-the-release)).
- The concurrency group `pwa-pages-v5` is on the `deploy` job alone. A group around the whole run would hold every preview
  push behind a release run that waits.
- The owner runs `scripts/local/setup-pwa-release-v5.sh --rules-only` once so both environments also allow the tags `v*.*.*`.
  Until then a release run is stopped at the environment gate and nothing is published.
- **Merge day:** from `merge-check.sh` until the app of 5.0.0 is live, nobody moves `rebuild/preview`. The app is live when the run of the tag
  is green, and `outcome` makes that true.

#### When the app of a release did not go live

- **(a) Red before the upload** (rules missing, GitHub slow, the live app changed): repair the cause, then **re-run ALL jobs of the same
  tag**, not `deploy` alone. A deploy-only re-run finds none of the earlier attempt's hand-offs and fails on purpose.
- **(b) The live commit is not in the tag's history** (gate or `verify` red, "behind" or "diverged"): merge the live commit into `main` by a
  normal pull request with a `fix:` title; the next 5.0.x release brings the app.
- **(c) Uploaded, but the served bytes are wrong** (`served-app` red): a re-run of the same commit uploads nothing, because the live commit is
  then the run's own commit and `verify` skips. Only when this very run uploaded the bad app; an overtaken or repeated run uploaded nothing.
  Roll back to the deployment before in Cloudflare Pages first, then re-run ALL jobs: the live
  sequence is then lower than the run's, so the build is uploaded again. (A new patch tag does the same with a new sequence.) An app that
  received wrong bytes refuses them: every file is checked against the signed list.
- **(d) More than two uploads waiting:** GitHub keeps one waiting run per group and drops the middle one; it shows as cancelled. Re-run it
  if it was the newest.

An older release checks a newer live app with its own copy of the check, so a change of the signing key, of the address or of the signed list's
format makes that one check red although the newer app is healthy.

**Two gaps, said plainly.** After 5.0.0 the preview slot no longer moves this address; it needs an address of its own, and that is a later part, not built here.
After 5.0.0 a Nix user follows `main`; between a push to `main` and its release (about 30 to 40 minutes) the machine is newer than the app and reads
"The new app is not here yet" (`packages/app/src/shell/machine-stop.ts`). That is expected and is not built for.

## Try apps (one per pull request)

A reviewer can open **a pull request's own app** at `https://try-pr-<n>.ferretry-try.pages.dev`, built from that PR's
test-merge commit (the PR merged onto `rebuild/5.0-after`). It is a Pages **branch alias** (branch `try-pr-<n>`) of a
third Pages project, `ferretry-try`, deployed by `.github/workflows/pwa-pages-try.yaml`, beside production and the
preview and touching neither. It is started on request, never for every PR:

```
gh workflow run pwa-pages-try.yaml --ref rebuild/5.0-after -f pr=<n>
```

- **Dispatched from the base, so PR code never meets a secret.** On a push, GitHub runs the workflow file from the pushed
  commit, which for a PR is unreviewed. A `try/*` branch rule would check only the branch **name**, not what the workflow
  does, so a PR could edit the workflow and read the key and the token. The try workflow is therefore
  `workflow_dispatch` **run from `rebuild/5.0-after`**: the file, and every script that runs next to a secret, is
  reviewed base code. Every job opens its `if` with `github.ref == 'refs/heads/rebuild/5.0-after'` and a dispatch event
  (`release-guards.sh` holds it, and `token-jobs.sh` pins the three jobs that hold a secret). The workflow also lists a
  push to that branch **only so GitHub registers the file** for `gh workflow run`; every job is skipped on a push, so a
  push run is green and reads no secret.
- **The same token also publishes the model feed.** The `pwa-deploy-try` Pages token is read by one more job: the model feed's
  `deploy` (`model-feed.yaml`, docs/model-catalog.md), on the same branch and with no checkout.
- **A fork's PR never gets one.** `resolve` requires the PR's head repository to be this repository (a deleted fork has
  none and is refused too), and `deploy` repeats the check right before the upload: the test-merge commit exists for a
  fork PR as well, and a try app is signed code on an origin where the owner's paired device key works. The refusal says
  "a try app is built only for a branch of <repository>".
- **A PR that edits `_headers` or `_redirects` cannot get one.** The release check compares the built `_headers` and
  `_redirects` with the **base's** `packages/app/public` copies, never the PR's, so the signer cannot be made to sign a
  PR's own headers; the price is that a PR which changes either file is refused by that check (its message says so) until
  it lands on the base.
- **Six jobs; exactly one runs PR code.** `resolve` (API only: the PR is open, from a branch of this repository and aimed
  at `rebuild/5.0-after`, and GitHub has a `merge_commit_sha` for it) -> `build` (the **only** `actions/checkout` of PR
  code, **by the resolved commit's id**, `persist-credentials: false`; no secret, no environment) -> `sign`
  (environment `pwa-release-try`; checks out the **base**) -> `project` (token, no checkout) -> `verify` (no secret;
  base) -> `deploy` (token, no checkout, the exactly pinned wrangler). `sign`, `project`, `verify` and `deploy` consume
  the build artifact only.
- **The address is derived once, from a validated number.** Every job refuses unless `pr` matches
  `^[1-9][0-9]{0,6}$`. `resolve` derives `https://try-pr-<n>.ferretry-try.pages.dev` and the merge commit; the other
  jobs take them from `resolve`, never from `build`. The release names **this run's number** and the **resolved merge
  commit** (`scripts/ci/check-pwa-release.sh --commit <merge sha>`, not the base's `GITHUB_SHA`), and the try key.
- **One key per origin shape, and no fallback.** `scripts/ci/hosted-app-origin.sh` maps an origin to its key through an
  explicit allowlist: the default origin -> `release-signing-key.pub`, `^https://try-pr-[1-9][0-9]{0,6}\.ferretry-try\.pages\.dev$` ->
  `release-signing-key.try.pub`. **Any other origin fails with a sentence** (it used to fall back to the preview key
  without a word). Building the merge ref means an older PR picks the mapping up once it is on the base.
- **Never backwards, per branch.** The preview reads the project's _production_ deployment and requires ancestry; both
  are wrong for a branch alias, and a rebased PR would be refused as "diverged". Here `project` reads the latest
  **successful deployment of `try-pr-<n>`** (the Pages deployments API, paged, filtered on the branch), `verify` proves
  its own signed `release-manifest.json` and `.sig` with the **try key** (read from the deployment's own address
  `https://<first 8 of its id>.ferretry-try.pages.dev`, not from the mutable alias) and requires only
  `run_number > live sequence`, which is what an installed copy enforces. **No ancestry rule.** No deployment of the
  branch is the first deploy; paging stops at the first page whose oldest deployment predates the PR, so a new PR's first
  deploy reads a page or two. Anything unreadable, unverifiable or disagreeing **fails the job**. Right before the
  upload, `deploy` reads the branch **again** and refuses unless its latest deployment is the one `verify` decided on.
  **Every hand-off is bound to this attempt's producer, not to a name** (the build job runs PR code and could create an
  artifact of any name ahead of time, for a later attempt too): `project` passes the branch's deployment as a job output,
  and `verify` outputs the id of the artifact it uploaded, which `deploy` downloads by id. A re-run of the very run
  that is live is a green no-op.
- **A stale run never deploys.** Before the upload, `deploy` re-reads the PR and refuses unless its _current_
  `merge_commit_sha` is the one this run built: "PR <n> moved on; its next run deploys it". The job **fails**, so a
  refused deploy never reads as deployed. One run per PR at a time (`concurrency: try-pr-<n>`, not cancelled half way);
  two PRs deploy side by side. A push run, which only registers the file, has a group of its own.
- **Only the alias is shown.** `wrangler pages deploy` also prints a per-deployment `<hash>.ferretry-try.pages.dev`
  address. The daemon accepts no origin but the one compiled in, so the workflow writes wrangler's output to a file and
  prints it with that address hidden, then prints the branch alias.

### Key custody and what the try key can and cannot sign

- **Where it lives.** The try Ed25519 private key lives only in the `pwa-release-try` GitHub environment as
  `PWA_RELEASE_SIGNING_KEY`; its public half is committed at `packages/app/release-signing-key.try.pub`. The Cloudflare
  credentials live in `pwa-deploy-try` as `CLOUDFLARE_PAGES_TRY_API_TOKEN` and `CLOUDFLARE_PAGES_TRY_ACCOUNT_ID`: two
  environments, so the job that signs never holds the token and the job that deploys never holds the key.
- **Both environments allow only the ref `rebuild/5.0-after`.** No PR branch, `try/*` branch or other ref can enter
  either, so the secrets are reachable only by a dispatch from the reviewed base. `scripts/local/setup-pwa-release-try.sh`
  makes this reproducible: the rules (and `--rules-only`, which touches no secret), the key (generated into a `0600` file
  in a `0700` temp directory and handed to `gh` on stdin; it refuses to replace an existing key without `--force`) and
  the two Cloudflare values (read from the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` environment variables of
  that process and handed to `gh` on stdin, never an argument and never echoed). `--dry-run` prints every step and calls
  nothing.
- **What the try key can sign: try apps only.** Each service worker verifies with the key compiled into it, so a release
  signed with the try key is refused by the preview and by production. It cannot ship an app to either. What it _can_ do
  is sign an app for a `try-pr-<n>` origin, and a try app is unreviewed PR code on its own origin: with the passkey off
  it can use the device key it holds there. That is the reach of a PR's code, not of the key.
- **Rotating or losing it** works like the preview's: replace the secret (`--force`), commit the new
  `release-signing-key.try.pub`, and every installed try app is reinstalled on its next visit. There is nothing long-lived to
  protect beyond that, and a compromise reaches only try origins.

### The same-account decision

The try deploy token is the same Cloudflare token that already sits on the build box and already reaches every Pages
project in that account, so using the same account adds no new exposure; a separate Cloudflare account remains the later
hard wall. (A Pages token cannot be limited to one project: it covers the account. Until a separate account exists, a
leaked try token could deploy to `ferretry-v5` or production's project, which is exactly what the build box's token can
already do, and what the section above already says is "not prevented and only occasionally detected" for a new service
worker.) The token has its own secret names, so the workflow can never fall back to a repository-level one.

`pages.dev` is on the Public Suffix List, so all `try-pr-*.ferretry-try.pages.dev` origins are **same-site** with each
other. That is harmless while passkeys are off and nothing uses cookies; if passkeys ever return for try apps, one PR's app
could register a passkey for the shared parent.
