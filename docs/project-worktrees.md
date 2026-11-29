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
<home>-worktrees/<project-slug>-<id8>/<repo>-<hash>/<branch>-<hash>-<session>
```

- The project folder name is `projectGroup(project)`: the project's name as a short slug plus the first eight characters
  of its id, so two projects with the same name never share a root.
- The root is **outside** the project's own folder. The project's folder stays free of generated checkouts, so they do
  not show up in `git status` or in the file index.
- A worktree there is **still part of the project**: the project page lists it, and tidy reads it through the project.
- `fy worktree fork <branch> --project <project-name>` files a new checkout in that root. The project is named by its
  name (case-insensitive) or its id; a name shared by two projects is refused until the id is given.
- Without `--project` the checkout lands in the managed root without a project folder. It is still tracked, and it is
  still listed under whichever project owns its repository.

## What belongs to a project

**Membership is the git common directory.** A worktree belongs to the registered project whose folder or repository
has the same common directory. Git lists every linked worktree of a repository from any checkout of it, so the list
includes worktrees made by hand, in `/tmp`, or next to the project — wherever they are.

## Adopt in place

A worktree Ferretry did not make shows as **not tracked**. **Adopt in place** (`fy worktree adopt <path>`, or the button
on the row) records it without moving anything: Ferretry writes a registry row and an ownership marker inside the
worktree's own git directory, and nothing else on disk changes. Adopting is what makes a hand-made worktree listable,
movable and removable by the same checks as a Ferretry-made one.

Refused, with the reason on the row:

- the main checkout;
- a worktree of a repository Ferretry is not authorized to read;
- a folder inside Ferretry's own state home;
- a checkout whose identity or branch cannot be proved, and one that already carries an ownership marker;
- on the Projects page, a detached worktree (there is no branch to keep a record against) and one whose folder is gone (run `git worktree prune`).

## Ask first: "Move to the project's worktree root" (D4)

Old worktrees are adopted where they are; each one then **offers** to move into the project's root. The move never
happens silently:

1. The daemon works out the destination and shows both paths. Opening or cancelling the sheet sends nothing.
2. **Confirm** sends one daemon-issued offer, bound to the identity of the checkout the person reviewed. If the
   checkout changed meanwhile, the move is refused and the offer is made again.
3. The move is `git worktree move`, then the registry row is re-recorded.

The offer is replaced by the reason it cannot be made when the worktree:

- has **uncommitted changes** (staged, unstaged, untracked, conflicted or a dirty submodule);
- is **locked**;
- has a **live ferret** working in it, or a live terminal inside it (if either list cannot be read, that is a refusal);
- is the main checkout, or the project's own folder;
- is already in the project's worktree root, or its destination already exists.

A move that is interrupted leaves every file in place and is verified on the next confirmation.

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

## How ferrets are told

Every ferret — lead or helper, Claude or Codex — is told one line, from `packages/plugins/projects/instructions/worktrees.md`
(declared by the Projects manifest as `{ id: 'worktrees', text: 'instructions/worktrees.md', when: { role: 'any' } }`):
make a worktree with `fy worktree fork <branch> --project <project-name>`, not bare `git worktree add`, and bring an
existing one in with `fy worktree adopt <path>`. The path is the same as [every plugin instruction](./jobs.md#how-agents-are-told).
There are no hooks: a ferret that ignores the line still gets a worktree, which then shows as **not tracked** until it
is adopted, so nothing is lost.

## Gaps

- Cleanup is **daemon routes only**: the Projects page lists and adopts and moves, and has no button for removing or
  "Clean up merged" yet.
- Removal passes no branch-delete confirmation, so the local branch stays after its worktree is removed.
- A worktree with ignored files (`node_modules`, build output) is kept: the owner's D7 asked for ignored files not to
  block a merged and clean removal, and the removal safety check does not do that yet.
- The PR evidence is GitHub, through a project repository whose remote is `https://github.com/<owner>/<name>`.
