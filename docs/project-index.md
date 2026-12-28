# Project file index

A project's **file index** is a list of the file names inside a registered project folder that Git does not ignore. It is
found once and **searched on the machine**, so a phone over a relay is sent the top matches and never the list. The list is
made, kept in memory and searched in a process of its own beside the daemon (`fyd work`, [process bus](process-bus.md#what-the-work-host-does));
the daemon decides who may ask and looks at every name again before it is shown. This page is the contract for what it lists, what it leaves out, how big it can get, when it
refreshes, who may read it, and what it cannot promise. The code is `packages/plugins/projects/daemon/features/files/`;
the wire shapes are `packages/plugins/projects/contract/files.ts`. Where this page and the code differ, fix the page.

**Names only.** An entry is a relative path and a file name. No contents, no hashes, no sizes, no times, no file types.
The index routes return names only. Opening a file reads it through `GET /v1/projects/:id/files/content`, which checks the path again, applies the file list's privacy rules and masks secret values; it reads as a person and never for a ferret.

## Who may read it, and where

Four routes, all `filesystem.use`, `caller: person`, `noStore`, guard `secrets`, audit skipped (see
[grants.md](grants.md)):

| Route                                                    | Does                                                                                    |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `GET /v1/projects/:id/files?q=<text>&limit=<1..200, 50>` | The best matches, `total`, `more`, `rebuilding`, `reduced`, and the `index` summary     |
| `GET /v1/projects/:id/files/status`                      | The summary alone, for a badge; never waits for a build                                 |
| `POST /v1/projects/:id/files/rescan`                     | Starts a rebuild (or joins the one running) and answers at once with `rebuilding: true` |
| `GET /v1/projects/:id/files/content?path=<relative>`     | One file's content, read by a person through Ferrets' own file read (masked, read only) |

`q` is validated like every file search and matched as a case-folded substring over the name and the path; a name that
contains the text ranks above a path that only does, and within a rank the order is shallow first. No `q` lists the top of
the index. An unknown parameter is `400 unknown_parameter`; a bad `limit` is `400 invalid_limit`.

**Every name is looked at again.** Whoever listed a name, the daemon judges it on the disk as it is at the request, through a folder it
holds itself: every folder on the way by the shared folder policy, the name by the secret-name list, and that it still is a plain file. The
largest folders and the nested worktrees of the summary pass the same look. A name that does not pass is left out and not mentioned. If the look
runs out of its 5 s the answer is `503 index_busy`, never a shorter list. `total` counts what is shown; `more: true` says that more matched.
Only with no `q` and `more` is `total` the size of the whole list, which nobody judged again, so the app says "about".

**While the list process does not answer** the daemon makes a small list itself (20,000 files, 15 s, never patient). If that is partial the answer
carries `reduced: true` and the page says why. An answer that breaks the agreed shape is thrown away whole and treated the same.

`/files/content` takes only `path` (relative; an empty, absolute, `.`/`..`, control-character or backslash path is `400 invalid_path`).
A ferret's token is refused (`403 person_only`). Before a file is opened the place is admitted as for the index, the project
folder and every folder on the way are judged by the file list's own privacy policy (`403 project_folder_private`), and a
path the list never shows (a key, a sign-in file, `.env`) is `403 project_file_private`. Ferrets then reads the file with the
same service, pinner and masking as `GET /v1/ferrets/:ferretId/fs/file`, with no edit offer and no version; the member that
does it is given to the `projects` plugin alone.

**A project folder outside the owner's home needs `filesystem.configure`** (owner decision D3), on top of
`filesystem.use`. A remote device needs the passkey step-up that registering a project already needs; the owner's `fy`
over loopback is ungoverned. The gate is asked ONCE per request and is decided twice over: on the registered spelling and
on where the folder really resolves, so a spelling under the home that is a link out of it is outside. **Admission comes
first**: nothing is listed, scanned or read from the file-index cache, and no build starts, until the gate has passed.
(For a spelling inside the home the daemon resolves the canonical path first, to ask the second question; that is a
look at where the folder is, not a read of it.) The home itself counts as inside, so a **use-only device can read an
index registered at the home folder**; a project at `/` or `/home` is outside, and registering it does **not** open the
file routes to a use-only device. What a refused caller sees depends on the route:

- **The three file routes** answer the gate's refusal (`403`, step-up or grant) and nothing else: no names, no partial
  index (`files/routes.ts`, `admit`).
- **The repository scan** (`GET /v1/projects/:id/repos`) answers `200` with the repositories already **saved** on the
  project and `truncated: true`, and scans nothing. Only the gate's own `403` becomes that answer; `503
folder_gate_unavailable` stays an error (`repos/routes.ts`).
- **The folder picker** (`GET /v1/projects/folders?path=/…`) answers the gate's refusal and lists nothing.

Reading below the home stays `filesystem.use`.

A registered folder that now resolves somewhere else than it was registered (a link was repointed) is no longer the
project: what was indexed is forgotten and the answer is `404 project_folder_unavailable`.

| Answer                           | Means                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------ |
| `403 project_folder_private`     | The project folder is a key store or a secret-named folder, or holds a sign-in file  |
| `404 project_folder_unavailable` | Nothing verified is there, it is in a skipped tree, or it moved                      |
| `403` step-up / grant refusal    | Outside the home without `filesystem.configure` (the refusal names the demand)       |
| `503 folder_gate_unavailable`    | The daemon could not decide the gate; nothing outside the home is read on a guess    |
| `503 index_busy`                 | The list, or the look at its names, needs longer than one request; try again shortly |

## What is listed

**Inside a Git repository, Git's list is taken whole, at any depth** (owner decision D1). One
`git ls-files -z --cached --others --exclude-standard` per repository, so Git's own rules decide: nested `.gitignore`,
`.git/info/exclude` and the owner's global ignore file. Depth does not cut it: on this repository 58% of the tracked
files are more than five folders deep. Ferretry does not re-implement `.gitignore`; a file ignored only by `.ignore` or
`.rgignore` (ripgrep's files) **is** listed.

**Outside a repository the walk is ours and is five folders deep** (the project folder is 0). It looks for repositories
and plain files, breadth first, skipping hidden folders and the noisy roots the ferret file index also skips
(`node_modules`, `dist`, `build`, `target`, `vendor`, `.venv`, …). A folder holding a `.git` **folder** is a repository
and is indexed whole. A repository more than five folders down is not entered and is counted `excluded`.

**Nested repositories** (Git prints `dir/` and does not enter one) each get their own `ls-files`, all under the one
project cap and the one candidate budget.

**Nested linked worktrees and submodule checkouts are not indexed** (owner decision D4). A checkout **inside** the project
folder keeps a `.git` **file**; one repository's thirty worktrees would be thirty copies of the same files (on this
checkout: 1,027,574 names with them, 14,002 without). Each is counted `excluded` and named in `nestedWorktrees` (at most
50 names; the count past that is still in `skipped`). The rule is for nested checkouts only: **a project folder that Git
itself recognises as a linked worktree is the project and is indexed** (`files/build.ts`, the root's own
`isInsideWorkTree`). The named list holds what Git prints as `dir/` and the pinned walk finds with a `.git` file. A
**tracked submodule** is a gitlink that Git lists **without** a trailing slash, so it never reaches that path: it is
counted `unsupported`, its contents are skipped, and its name is **absent** from `nestedWorktrees`.

**Global ignore rules come from Git itself.** Git reads the owner's own `HOME` and `XDG_CONFIG_HOME`; no
`-c core.excludesFile` is passed, because that would outrank a repository's own setting. Before each list the daemon asks
whether the owner's global config could be READ; if it could not (a permission error, a bad line, an unreadable include)
the repository is counted `unreadable` rather than listed without a rule the owner wrote. A repository Git will not read
(unsafe ownership, a broken repository) is `unreadable` too, and **the daemon never falls back to a plain walk of it**,
which would list what `.gitignore` hides.

**Every name passes the one secret-name list** (`@ferretry/std` `secret-names.ts`, shared with the folder picker and the
ferret file reader): `.env*`, `*.pem`, `*.key`, `id_*`, `.netrc`, `.npmrc`, sign-in files such as `auth.json` and
`hosts.yml`, and anything under a key store folder. Matches are dropped and counted `denied`.

**The Files list shows less than the index holds, and the secret set never.** One predicate (`visibilityOf` in
`folders/fence.ts`) is read by the build and by the route:

- **Secret (never listed, never searched, toggle or not, on the host too):** everything above, plus `.secrets*`, `.okta*`,
  `.aws`, `.kube`, `.docker/config.json`, `.config/gh`, `.config/gcloud`, `.git-credentials`, `*_history`, the known sign-in
  names `credentials`, `credentials*.json` and `.credentials*`, `.ferretry*` and `.claude.json`, at any depth, and
  `.claude*` and `.codex*` directly in the person's home folder (not in a repository, which keeps its own `.claude/`). The build
  drops them (counted `denied`); the route filters again, so an index that held one still never answers it.
  `.env.example` and `.env.sample` are NOT secret (exact names); `src/credentials.ts` is ordinary source. **The ferret file
  routes use the same predicate** (`isSecretPath` in `@ferretry/std`): the conversation's file list, index (`@file`),
  file and media routes refuse these names for everyone, so a ferret working in a home folder serves none of them. A
  project's own `.claude/` is served (hidden by default); only the home folder's is not, and `.credentials.json` and `auth.json` stay secret anywhere.
- **Hidden (default):** every other dot-entry at any depth, except `.github`, `.gitignore`, `.gitattributes`, `.editorconfig`,
  `.prettierrc*`, `.eslintrc*`, `.nvmrc` and `.tool-versions`. `.envrc` is hidden, not allow-listed. `?showHidden=true`
  (the app's "Show hidden files") lists them. A ferret never gets them, whatever it sends. The plain walk (a folder that is
  not a repository) still does not enter dot-FOLDERS; it lists dot-FILES.
- The app's footer says "Private files are never listed here."

## What is not read: the skip list

**Shared path rules.** One policy judges the **real** path (links resolved) for the picker, the repository scan and the
index alike (`daemon/features/folders/fence.ts`, `policy.ts`). These rows are the same for all three readers:

| Skipped                                                                                               | Counted as / answered as |
| ----------------------------------------------------------------------------------------------------- | ------------------------ |
| Ferretry's own home (`~/.ferretry`: secrets, tokens), refused by the kernel's `imports` root          | refused                  |
| The owner's private folders (`.ssh`, `.gnupg`, `.aws`, `.kube`, `.config/gh`, …), also through a link | private (`denied`)       |
| A folder holding a sign-in file (`id_rsa`, `auth.json`, `hosts.yml`, …), anywhere on disk             | private (`denied`)       |
| Another user's home: `/home/*`, `/Users/*`, `/root`, `/var/root` (not the owner's own)                | private                  |
| macOS `~/Library` (Mail, Messages, Keychains, browser profiles), by name, on every platform           | private                  |
| `/proc`, `/sys`, `/dev`, `/run`, `/var/run`, `/nix/store`, `/System`, `/private/var`                  | refused                  |

**Per reader.** The rules below are not shared: each belongs to the reader named, and a reader that is not named does
not apply it.

| Rule                                                                                | Folder picker                                                                                                                            | Repository scan                                                                                                                                                         | File index                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Another disk** than the project folder (a different `st_dev`), like `find -xdev`  | No such rule                                                                                                                             | A child on another device is not entered; the answer is `truncated`                                                                                                     | A folder below the project on another device is not entered, none of its contents are indexed, and it is counted `excluded`. The device is compared **after** the sign-in look, so that bounded look (known markers by name, then a bounded listing of names) may open and list a mounted folder first                                                                                       |
| **A link**                                                                          | A listing never shows one. A path someone **types** that is a link is resolved, and its real target is judged by the gate and the policy | A project folder that is itself a link scans nothing; a link below it is never listed or entered, at any depth                                                          | The walk outside a repository counts a link `unsupported` at any depth and never follows it                                                                                                                                                                                                                                                                                                  |
| **A folder whose sign-in look saw only part of its names** (too wide to prove safe) | The folder, or an ancestor, is refused: `403 folder_too_large`; nothing is listed                                                        | The project folder or an ancestor: the scan saw nothing, the saved repositories are kept and the answer is `truncated`. A child: skipped, and the answer is `truncated` | A **descendant** is not entered: counted `truncated`, so the index is partial. A **nested repository** is judged as a descendant first (`files/build.ts` `indexNested`, `Judge.dir`), so a wide one is skipped and counted `truncated`. Only the **registered root** uses the verdict **without** the completeness flag, so the same wide repository registered as the root can return names |

**Anchors are not looked at.** The sign-in look starts below an anchor: the owner's home for a path inside it, `/` for a
path outside it (`folders/policy.ts`). The anchors `/` and the home are never inspected for sign-in markers; their
descendants are, one folder at a time.

Registering a **broad root** (`/`, the home, `/home`, `/Users`) is a **warned, explicit choice**: `POST /v1/projects` refuses it
with `422 home_folder` unless the request carries `confirmHome: true` (an `existing-folder` request from a person; a ferret that
sends it gets `403 home_folder_person_only`). The app says "This is your whole home folder. Ferrets and paired devices could see every file in it. Pick a project folder inside it instead." with **Pick a folder inside** first and **Use my home folder anyway** second; a confirmed registration writes one `project.home-registered` audit line (project id and folder). A project that already is the home folder shows the same warning on its page (computed from the folder, never stored). Suggestions never offer the home or a folder above it. The caps below keep an index of a broad root finite.

## The cap, and what "partial" means

| Bound                                      | Value       |
| ------------------------------------------ | ----------- |
| Files kept per project (owner decision D2) | **100,000** |
| Candidate names looked at, whole project   | 200,000     |
| Folders opened (non-repository walk)       | 10,000      |
| Walk depth below the project folder        | 5           |
| Names read per folder (walk)               | 5,000       |
| Git output per repository                  | 8 MiB       |
| Scan budget of a build a reader waits for  | 15 s        |
| Scan budget of every later build           | 60 s        |

**Two budgets.** The first read of a project waits for its build on an open connection, so that build has 15 s. If the time
ran out, what it found is answered with `rebuilding: true` and a build with 60 s starts at once behind it (once; the page
asks `status` and reads again when it is over). Every build behind an index already held has 60 s, because nobody waits for it.

**Each folder is opened once.** Every folder of a Git list is judged by the shared folder policy (a sign-in file closes it).
The look opens the folder through the held root and reads its names and its device from that one descriptor, 16 folders at a
time, and four probes prove the names Git listed, and the walk indexes four repositories at a time. Until 2026-12-27 each look went by path (about 13 ms a folder on a busy
machine), so a large folder ran out of its 15 s long before its end. A folder with more names than one look reads (5,000), or with an entry the listing leaves out (a pipe, a socket, an entry whose kind the disk does not tell), is still asked by path for the known markers.

The 15 s is a **scan budget**, not a hard stop on the work: when it runs out the build answers what it has and counts the
rest `truncated`, but a read already in flight at that moment may still be running, and **it keeps the build's slot until
it ends** (`files/build.ts` `holdSlot`, `files/cache.ts`). Time spent queued for a slot is not part of it.

The ferret file index keeps its own, smaller bounds (20,000 files). **At the cap the order is shallow first, then
byte order by path**, so `README.md` is kept before `a/very/deep/file`. What is cut is counted as `truncated`.

The summary says what the build could and could not see:

- `coverage`: `complete` or `partial`. It is **partial exactly when** some skip was `unreadable` or `truncated`
  (a bound bit, a repository could not be read, the time ran out). `denied`, `excluded` and `unsupported` alone leave it
  `complete`: those are decisions, not blind spots. The schema refuses any other combination.
- `skipped`: `{reason, count}` for `denied`, `excluded`, `unsupported`, `unreadable`, `truncated`.
- `indexed`: files held. `biggestFolders`: the five top-level folders holding the most, so the app can say WHERE a cap
  bit. `nestedWorktrees`, `builtAt`.

**A partial index must never be shown as "no results" or as a complete count.** The same rule the ferret file index
follows.

## When it refreshes

There is **no file watcher in 5.0** (owner decision D5): on Linux inotify costs one watch per folder from a per-user
budget every editor shares. Instead:

1. **First read builds and waits.** After that, reads answer from memory. `status` and `rescan` never wait.
2. **Stale while revalidate.** The 30 s is a **threshold for the next read**: a read that arrives when the index was last
   checked more than 30 s ago answers the old one at once and starts a rebuild; the answer carries `rebuilding: true`.
   Nothing rebuilds by itself on a timer, so 30 s does **not** bound how old the returned names are: with no read, the
   index stays as it was, and a rebuild that queues for a slot or fails extends it. A failed rebuild keeps the old index
   and is not retried until a read comes after the next 30 s.
3. **A ferret that stops working in the project marks it out of date.** On `ferrets.changed`, when a ferret's state is
   `idle` (its turn ended) or `stopped`, every project whose folder holds the ferret's folder is marked. The match is on
   where the ferret's folder REALLY is: a ferret in a linked worktree under the project counts; a link that merely sits
   inside the project but points elsewhere does not. A burst of turn ends is one rebuild.
4. **The project is registered again, or its repository list changes:** marked out of date. **Removed:** forgotten at once.
5. **Rescan** (the button) starts a rebuild now.

One build per project runs at a time and a second request joins it. At most **2 builds run at once** across projects
and the rest queue; at most **16 projects** and **400,000 names** are held (the oldest idle list goes first), and if all are building another gets
`503 index_busy`. The list process ends after ten minutes without a question, and the lists with it: the next read builds again. Marking a
project that is not held does nothing (a quiet project is never kept in memory by a ferret's activity). A rebuild the
privacy policy now refuses **discards** the old index; one that merely failed keeps it.

**Memory only.** The index is not written to `state/`: a list of every file name on disk is one more place names could
leak from (backups, copies), and a rebuild of an ordinary project takes a second or so.

## The app (written from the plan; U7 is still being built)

The project page's Files section becomes a finder: a search box, the top matches (file name and folder), and a banner when
coverage is partial: how many files were kept, the biggest top-level folders, what was skipped (nested worktrees, secret-looking
names), a **Rescan** button, and a tip to add large generated folders to `.gitignore`. The command bar gets **Go to file**
for the current project. It calls the routes above and keeps nothing; nothing in the app changes what is indexed.

## Declared GAPs

- **G1 Names are data.** A file called `prod-db-password-hunter2.txt` is listed. Only pattern-matched names are dropped.
- **G2 A use-only device reads names across a broad root registered at the home folder** (`~`). That is the feature; the
  warning before registering, and `filesystem.configure` on registering, are the only mitigations. A root **outside** the
  home (`/`, `/home`) is not this gap: the file routes refuse a use-only device at the outside-home gate.
- **G3 A snapshot, not live.** There is no timer: an index is refreshed only by a read after 30 s, a ferret's turn end, a
  re-registration or Rescan, so a list can be older than 30 s plus one build, and longer while a rebuild queues
  or fails. A deleted file is not shown all the same (the look finds it gone); a NEW file can be missing until the rebuild.
- **G12 A page can look complete after many refusals.** The list process sends up to 250 names for a page of 200; if the daemon refuses 50 or more
  of them, `more` can be missing. It needs a list badly out of date, and the next rebuild cures it.
- **G4 Same race as the folder explorer.** A local process racing renames can move a folder between a check and its
  read. It already has the disk; nothing is added for it.
- **G5 Only Git's ignore rules.** `.ignore` and `.rgignore` are not honoured.
- **G6 Other users' repositories** answer `unreadable` (Git's `safe.directory`) rather than being indexed.
- **G7 Windows** is not considered; there is no Windows daemon.
- **G8 A name inside the home that links to a folder outside it** answers the outside-home gate's refusal where a missing
  name answers `folder_refused`, so a use-only device can learn that such a link exists by guessing its name (a link is
  never listed). Stated in `folders/browse.ts`.
- **G9 No sizes or times.** The kernel's file probe says "a regular file", not how big or how new, so none are stored;
  sorting by recency is not available.
- **G10 Full-text search is out of scope.** This is names; contents stay behind the ferret file route and its masking.
- **G11 Overlapping repository scans can miss an invalidation.** `GET /v1/projects/:id/repos` compares its result with the
  repository list as it stood when that scan began, and marks the file index out of date only if the two differ. Two scans
  of one project running at the same time can interleave: the newer scan sees a repository added and marks the index out
  of date; the older scan, which began on the earlier list and never saw it, then writes its own result, restoring the
  earlier list, and finds it equal to its own snapshot, so the second change (the removal) is never marked
  (`repos/routes.ts`, `registry.recordRepos`). The index then heals at the next trigger: a ferret's turn end in the
  project, a re-registration, Rescan, or the next read after the 30 s threshold, which starts a rebuild. Accepted at U6
  (F6061): it needs two concurrent scans.
