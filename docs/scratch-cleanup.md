# Scratch cleanup (Warden disk guard)

Claude Code keeps a scratch folder per conversation under `/tmp/claude-<uid>`. This is how Ferretry removes the ones that
**provably belong to a finished ferret of this daemon**, and nothing else. It is **off by default**: it runs only when
`mayActAlone.cleanUpWorktrees` is on ([config-files.md](config-files.md)), the same switch as the worktree cleanup, and
only on Linux (it needs `/proc` to see open files).

## What it touches

Exactly two shapes, and the folder as a whole, never its parent:

| Folder                                                 | Proved by                                                                                                                                                                                                                                  |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/tmp/claude-<uid>/<project slug>/<conversation uuid>` | the ferret record: `harnessConversation` is the uuid, and the slug is Claude's spelling of the ferret's work folder                                                                                                                        |
| `/tmp/claude-<uid>/s/<12 digits>`                      | an id **recorded while the ferret lived**: Claude's own transcript names the folder (`environment` attachment, `snapshot.scratchpadDirectory`); Core stores `{ferret, conversation, path, device, inode}` and takes it only for one ferret |

A copied `forkedFrom` line is never read; two ferrets naming one folder make it unprovable.

## When

1. **Ended**: one owner, stopped over seven days ago, archived (so a pinned ferret, or one on a task or open agenda item, is
   out), `mode: auto`, born from an agent or the daemon, on this machine, conversation its own (a start that only continued an earlier conversation, or any later launch that replaced it, is never proved). The newest file inside is
   also over seven days old.
2. The folder stays at its real path for those seven days.
3. Then it is moved to a hidden sibling (`.fy-remove-<sha256>`) and **held one day**, restorable.
4. After that day it is removed.

## How it reuses the worktree trash

The act is the worktree trash's: a journal row written **before** the move (`state/ferrets/scratch.json`), phases
`moving → held → purge-pending → purging`, the caller's `TrashAuthorization` asked afresh and again synchronously before
every rename and unlink, identity-bound (`device:inode`) rename and removal with a receipt per delete. The kernel root is a
**new, narrow `scratch` root** (Ferrets alone): it looks and removes; it reaches only the two shapes above and the held
name, refuses every other name (`briefs`, `heavy`, the base itself, locks, loose files, a slug folder, `s`), refuses a link
anywhere on the path, a folder not owned by the daemon's user and a base anyone may write.

## What keeps a folder

`.git` at any depth, and a bare or mirror repository (a folder holding `HEAD`, `objects/` and `refs/`); a process whose working folder or open file is inside (checked before the move, after it and before the
purge; a same-user process that cannot be read, or a host that cannot look, keeps it); anything written in the last seven
days; a changed `device:inode`; a held name that is taken; a roster that could not be read in full; the switch turned off
or Warden disarmed (a purge stops where it is and resumes later); a journal write that fails (nothing is moved or deleted).
**The whole owner proof is repeated by the purge** — before it looks at anything, as the first act of the delete walk (before the first delete) and every second after: every ferret read, exactly one owner record, still ended and archived with the very end time the journal names, no other ferret naming the conversation, the folder still the owner's, the owner not blessed (Warden hands the purge its blessed list; one that cannot be read keeps everything). A missing, unread, doubled or changed owner keeps the folder (absence is not proof); an owner running again, or blessed meanwhile, gets it put back; a walk already begun stops and keeps the rest.

**Own conversation is proved positively**: the ferret's record must carry a first launch that began a NEW conversation, with no later launch naming another and no adoption. A start that failed (not found, a failed resume or lease), a start that only continued a conversation, and a record from before launch evidence existed prove nothing, so their conversation folder is never theirs.

A fork never takes its parent's `s/<id>`: the environment line the fork copies is marked as copied (`forkedFrom`), and a scratch folder is read only from the conversation's own lines.

## Declared gaps

- Only ferrets of the **5.0 daemon** are provable; v4 ferrets are never touched.
- A ferret that lived under an hour may not have had its `s/<id>` recorded (kept).
- A task or agenda item attached to a ferret after it was archived does not un-archive it (see session-archive.md), so it does not stop a purge; a pin does.
- A session folder (`s/<id>`) is recorded and proved only when its twelve digits are the ones Claude derives from the recorded conversation (first 16 hex of the sha256 of the id, mod 10^12): a copy made by an account move or a fork names another conversation and proves nothing. If Claude changes the formula nothing matches and every session folder is kept.
- A session folder (`s/<id>`) is a conversation's, so any other ferret naming the recorded conversation, live or stopped, keeps it (at the move and again in the purge's proof).
- A put-back that loses the race to a folder Claude made at the name leaves both folders and holds the row again; a ferret pinned or put on a task during the hold gets its folder put back by the next purge pass.
- How the `claude` binary itself treats the `forkedFrom` mark Ferretry's fork adds to a copied environment line is not tested; our own readers ignore it.
- `restoreScratch` has no route or CLI verb yet: "restorable" means Core can put it back (a revive, a blessing), not that a person can ask.
- A revive does not restore a held folder on its own (`restoreScratch` does); if Claude has already made a new folder at the
  name, the held one is kept.
- A conversation id shared by an archived ferret outside the window being read is not seen by the uniqueness check.
- A crash between the first permitted delete and its receipt leaves `purge-pending` with a folder that may be missing a file;
  restoring it brings that back as it is.
- A process that only memory-maps a file in the folder is not seen.
- A mount of the same filesystem inside a folder has the same device and is not seen (as the worktree trash).
