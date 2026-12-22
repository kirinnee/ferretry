# Project worktrees

A project's linked worktrees are **part of the project**. Ferretry puts the ones it makes in **one worktree root per
project**, lists every worktree of the project's repositories wherever they sit, and cleans up only the ones it can
prove are finished. This page is the rules; the owner's decisions behind them are D1–D7 of the approved plan
(`!A606`, 2026-11-21).

## Who owns what

| Piece                                                                                        | Owner                                                                                                                         |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Creating, listing, adopting, moving and removing a checkout; the safety check that guards it | Ferrets (`packages/core/ferrets`). It never learns what a project is: it takes an opaque `group` folder name from the caller. |
| Which worktrees belong to a project; the Worktrees panel; the "Move" and "Adopt" offers      | Projects (`packages/plugins/projects`)                                                                                        |
| PR state per branch, merged ones included                                                    | Pulls (`branchPulls`)                                                                                                         |
| "Is it safe to remove?" and the removal itself                                               | Tidy (`GET /v1/tidy/worktrees/:project`, `POST …/remove`, `POST …/clean-merged`)                                              |
| The one line ferrets are told                                                                | Projects (`instructions/worktrees.md`, [below](#how-ferrets-are-told))                                                        |

## One worktree root per project (D1)

A project has **one** common root under the machine's managed worktree folder (`<home>-worktrees`, mode `0700`):

```text
<home>-worktrees/<project-id>/<repo>-<hash>/<branch>-<hash>-<session>
```

- The project folder name is `projectGroup(project)`: the project's id alone, so two projects with the same name never
  share a root and renaming a project never strands the checkouts filed under its old name.
- The root is **outside** the project's own folder. The project's folder stays free of generated checkouts, so they do
  not show up in `git status` or in the file index.
- A worktree there is **still part of the project** when it belongs to one of the project's repositories (see
  [What belongs to a project](#what-belongs-to-a-project)): the project page lists it, and tidy reads it through the
  project.
- `fy worktree fork <branch> --project <project-name>` (`fy worktree add` is the same verb) files a new checkout in
  that root. `--project` picks **the folder only**. The repository the checkout is cut from is the current directory's,
  or the one named by `--from <path>`; fork does not look for it in the project. The project is named by its name
  (case-insensitive) or its id; a name shared by two projects is refused until the id is given.
- A fork from a repository that is not one of the project's lands in that project's folder, but the project never
  lists it: membership comes from the repository, not from the folder.
- Without `--project` the checkout lands in the managed root without a project folder. It is still tracked, and it is
  still listed under whichever project owns its repository.

## What belongs to a project

**Membership is the git common directory.** A worktree belongs to the registered project whose folder or repository
has the same common directory. Git lists every linked worktree of a repository from any checkout of it, so the list
includes worktrees made by hand, in `/tmp`, or next to the project — wherever they are.

## Adopt in place

A worktree Ferretry did not make already **appears on the Projects page** as **not tracked**: the list is Git's, so
nothing has to be adopted for it to show. **Adopt in place** (`fy worktree adopt <path>`, or the button on the row)
records it without moving anything: Ferretry writes a registry row and an ownership marker inside the
worktree's own git directory, and nothing else on disk changes. Adopting is what makes a hand-made worktree tracked,
so it can be moved and removed by the same checks as a Ferretry-made one.

Two different things can stop an adoption, and they look different:

- **The row decides, before any request.** The Projects page shows a reason in place of the button for a detached
  worktree (there is no branch to keep a record against) and for one whose folder is gone (run `git worktree prune`).
  The main checkout and a bare repository get no offer at all, and a worktree that is already tracked has nothing left
  to adopt.
- **The daemon decides, when the button is pressed.** Every other row shows **Adopt in place**, and the daemon may still
  refuse it: the repository is not one it is authorized to read, the folder is inside Ferretry's own state home, the
  checkout's identity or branch cannot be proved, or it already carries an ownership marker. The row then shows
  "This daemon refused it:" with the reason. `fy worktree adopt <path>` meets only the daemon's checks.

A button on the row is therefore not a promise that the adoption will go through.

## Ask first: "Move to the project's worktree root" (D4)

Old worktrees are adopted where they are; each one then **offers** to move into the project's root. The move never
happens silently:

1. The daemon works out the destination and shows both paths. Opening or cancelling the sheet sends nothing. An offer
   is made only when the worktree's list is read (opening the project, or the list read again after an adoption or a
   move).
2. **Confirm** sends one daemon-issued offer, bound to the identity of the checkout the person reviewed (its record,
   branch, folder, Git directory, HEAD and the destination). The daemon checks it again first. If the checkout changed
   since the list was read, the move is refused with "refresh and review it again": the offer is **stale** and is
   replaced only by reading the list again (reload the project page), which then makes a new one. The page does not
   refresh by itself after a refusal.
3. The move is `git worktree move`, then the registry row is re-recorded.

The offer is replaced by the reason it cannot be made when the worktree:

- has **uncommitted changes** (staged, unstaged, untracked, conflicted or a dirty submodule);
- is **locked**;
- has a **live ferret** working in it, or a live terminal inside it (if either list cannot be read, that is a refusal);
- is the main checkout, or the project's own folder;
- is already in the project's worktree root, or its destination already exists.

A move that is interrupted never copies or deletes files. The daemon records its intent before it asks Git to move the
checkout, so if Git renamed the folder and then failed or the daemon stopped, the intent stays. The next read of the
project's list (before it makes offers) settles it for an authorized checkout: it proves the moved folder is the same
checkout, repairs Git's back-pointer if needed and re-records the row, or clears the intent if nothing moved. If it
cannot prove that, the row says "This move needs repair; all files are kept" and offers no move button. Running
the `git worktree repair` command the row names and reading the list again settles it only when the proof then
holds: recovery still refuses a changed checkout identity or ownership marker, and a source path that is occupied.

## What cleanup removes, and what it refuses

Cleanup is **Tidy**. It lists each tracked worktree with a verdict (`removable` and a reason in plain words), and it
re-checks every row at the moment of removal. **Unknown is a no**: a fact that could not be read keeps the worktree.

A worktree is removable only when **all** of these hold:

1. it is tracked (managed or adopted), on a branch, and neither the main checkout nor bare;
2. it is not locked and its folder exists;
3. no live ferret works in it, and the ferret list could be read;
4. the branch's PR is **merged**, and the worktree's HEAD is exactly the PR's merged head (a commit made after the merge
   keeps it);
5. it has no staged, unstaged, untracked or conflicted files, no dirty submodule, **and no ignored files** (the
   removal safety check counts ignored content as content);
6. it has an upstream and nothing unpushed (`ahead` is 0);
7. the removal safety check passes and still names the same path, HEAD and branch.

Refused, whatever the reason: detached worktrees, a branch with no PR or an open or closed one, a PR state that could
not be read (GitHub unreachable, budget used up), and a worktree that changed while it was being checked.

**One-by-one or in bulk.** `POST /v1/tidy/worktrees/:project/remove` and `…/clean-merged` take only the rows a person
reviewed, each bound to its identity (record, branch ref, checkout, HEAD). Each is re-checked and removed or skipped
with its reason; the answer lists both. Nothing is removed that the review did not name. Tidy never sends the
override confirmations (`discard changes`, `accept unpushed`), so dirty or unpushed work cannot be lost through it.
Those stay a deliberate, command-line choice: `fy worktree rm <path>` with its own flags.

## Recovering retained worktrees

`fy worktree trash` lists a deletion with an uncertain outcome as `purge-pending`. A failed journal write may leave
that phase after a file was already removed. Restore first requires the checkout's own `.git` file to point to its
recorded metadata and a fresh, readable Git status. Dirty, staged and untracked work is preserved and may be restored.
If integrity cannot be proved, restore refuses with “may be incomplete: 1 or more files may be missing” and keeps
the journal and remaining files.

Purge records the first successful unlink or directory removal against the checkout root's device and inode, then
records the successful removal of that exact root. Only those durable receipts permit removing its Git metadata.
A missing or moved folder alone proves nothing. If the root was removed but its receipt could not be saved, cleanup
keeps the metadata and journal for manual inspection; it never infers a completed deletion from an empty path.

Declared gap: the purge walks names in sorted order, so a root folder such as `.claude/` or `.direnv/` can lose its
first file before `.git` goes. If that unlink's receipt then fails to save, a pending restore can still pass its
integrity proof with that one file missing. A tracked file shows as deleted in Git status and comes back from `HEAD`;
an ignored file (`.direnv/`, caches) is not shown at all and is regenerable by kind.

## Deleting a project removes its worktrees

Worktrees are project-scoped (owner point 1, 2026-12-14): **deleting a project takes its worktrees with it**, and shows
the work that would be lost first. Only the worktrees go. The folder the project was registered at, every main checkout
and every branch stay.

- **What is listed.** `GET /v1/projects/:id/removal` unions three sets and lists each worktree once: the worktrees of
  the project's repositories (by git common directory), and the checkouts Ferretry filed under the project's group
  folder (`<home>-worktrees/<project id>/…`) whose repository the project no longer lists. A worktree that is not
  listed by Git is not invented.
- **What each row says.** Its folder (the id the request repeats), repository, branch, how many commits are ahead of its
  upstream, which kinds of uncommitted work it holds (`staged`, `unstaged`, `untracked`, `ignored`, `conflicted`,
  `submodule`), whether its branch has an upstream (as of the last fetch: nothing here fetches), and the ferrets
  working in it, by name.
- **What stays.** A worktree made by hand (`tracked: none`, Ferretry holds no record of it) and any worktree that is,
  or holds, the project's own folder are left where they are and said so.
- **`DELETE /v1/projects/:id`** takes `{ worktrees: 'remove' | 'keep', accept?: { unpushed: id[], dirty: id[] } }`. No
  body is `keep`, which destroys nothing. `remove` refuses with a 409 and a sentence, before anything is touched, while
  a live ferret works in a worktree (`worktree_ferret_live`), while anything nothing can clear stands in the way, such as
  a live terminal (`worktree_stopped`), while a worktree's unpushed commits or uncommitted files are not in `accept`
  (`worktree_loss_unaccepted`), or while a repository could not be read (`worktrees_unreadable`). An override is sent
  only for the worktree whose own box was accepted, and only for the class accepted.
- **Order.** Each worktree is proved again and removed through Ferrets (`removeProjectWorktree`, branch kept), one at a
  time, and **the record goes last**, so Tidy and every listing work until the end. A worktree that will not go stops
  the rest, keeps the record and says which went and which did not (`worktree_removal_partial`); the same call again
  asks only for what is still there.
- **Audit.** Each worktree removed is one `project.worktree-removed` line: the project id and the worktree's folder.
- **CLI.** `fy project remove <project>` prints the preview and removes nothing until it is told what to do:
  `--remove-worktrees` (with `--accept-unpushed <folder>` and `--accept-dirty <folder>` for each worktree that would
  lose work) or `--keep-worktrees`. There is no prompt.

## How ferrets are told

Every ferret — lead or helper, Claude or Codex — is told one line, from `packages/plugins/projects/instructions/worktrees.md`
(declared by the Projects manifest as `{ id: 'worktrees', text: 'instructions/worktrees.md', when: { role: 'any' } }`):
run `fy worktree fork <branch> --project <project-name>` from a checkout of the project's repository (or add
`--from <path>`), not bare `git worktree add`; `--project` only picks the folder, and the repository decides which
project it belongs to. Bring an existing one in with `fy worktree adopt <path>`. The path is the same as [every plugin instruction](./jobs.md#how-agents-are-told).
There are no hooks: a ferret that ignores the line still gets a worktree, which then shows as **not tracked** until it
is adopted, so nothing is lost.

## Gaps

- Cleanup is **daemon routes only**: the Projects page lists and adopts and moves, and has no button for removing or
  "Clean up merged" yet.
- Removal passes no branch-delete confirmation, so the local branch stays after its worktree is removed.
- A worktree with ignored files (`node_modules`, build output) is kept: the owner's D7 asked for ignored files not to
  block a merged and clean removal, and the removal safety check does not do that yet.
- The PR evidence is GitHub, through a project repository whose remote is `https://github.com/<owner>/<name>`.
