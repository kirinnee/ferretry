# Kernel state-home fence (SEC-PF2)

The fence protects what the daemon serves through roots to remote paired devices, the connector and other plugins.
Agents run unsandboxed as the daemon's uid. They can read the disk directly; this fence is not an operating-system
permission boundary. It prevents an accidental same-uid move from exposing private objects through a less-trusted
caller's daemon read.

Every open checks the whole configured and resolved state home, the opened descriptor's device and inode, and the
identities of every ancestor. Ancestor identities are obtained in parallel. Successful walks are never remembered
clear across calls. A scoped internal root is one explicit opening in this whole-home fence; its base and ancestors
must still have the identities proven for that operation. Declared private collections and departed identities
apply inside the opening too, including descriptor-pinned reads, metadata, listings and removal walks.

Person pins enforce this same fence: `fence: none` only retains ordinary public hardlinks. A paired device cannot
read private state through the work browser. Managed worktrees outside the state home retain their anchor proof
and use the whole-home fence. Removing a scoped root alone may open its immediate parent, with every captured
ancestor identity proved again; the deletion still uses the original root guard for all children.

| Opening                                                                            | Holder and purpose                                                              |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `state/<plugin>/agent-homes/<scope>`                                               | Harness plugins' managed ferret homes and shims.                                |
| `state/<plugin>/downloads`                                                         | A declaring plugin's downloaded files and sockets.                              |
| `state/logins/credentials`                                                         | Logins alone, to mint descriptor-backed credentials; no remote file-body route. |
| `state/ferrets/sessions/<ferret>` and its `media`, `attachments`, `channel` scopes | Ferrets' own session files and remote media.                                    |
| `fleet/<scope>`                                                                    | Runtimes' components and assets.                                                |

## Other homes beside the live one

A whole Ferretry folder can stand beside the live one, with the same vault, key and logins. The fence holds each of them as it
holds the home, by the name of this daemon's home and by identity. The names are one list, `isOtherHome` in
`packages/core/kernel/contract/home.ts`:

| Name behind the home                                          | Who makes it                                                  |
| ------------------------------------------------------------- | ------------------------------------------------------------- |
| `-before-<YYYY-MM-DD-HHMM>`                                   | A person who moves the home aside by hand.                    |
| `-before-<YYYYMMDD-HHMMSS>`, with `.part` while it is written | The copy an update takes (`update.sh`, `nix-update.sh`).      |
| `-newer-<YYYYMMDD-HHMMSS>`                                    | The newer data, kept when a person goes back.                 |
| `-back-<YYYYMMDD-HHMMSS>`                                     | The copy that is put in its place; left when that is cut off. |

By name a half name is refused too (`-newer-2026`), and everything that starts with `-before-`. The scripts cannot import the
list: `scripts/release/tests/home-names.test.ts` reads them and turns red when one makes a name the fence does not hold.

## Departed identities

The ledger uses `state/kernel/fence-departed.json` as its immutable checkpoint and exact per-identity rows under
`state/kernel/fence-departed/`: atomically replaced, flushed `0600` files in `0700` directories. It records device,
inode, birth time and old home-relative paths, never file contents. Live private
identities are recorded too, before an index observation succeeds, so a restart immediately after a move cannot
forget a formerly private object. Losing the old name is never proof that the object was deleted.

A rebuild preserves vanished identities. They leave the departed lookup only when re-declared within the same
collection, when a known different birth time proves inode reuse, when the kernel deletes the identified object,
or when `fstat` of a retained descriptor proves its link count is zero. An absent old path alone is never such proof:
the object may have moved outside the home. Unlink witnesses use at most one eighth of the process's actual soft
descriptor limit, capped at 256 (eight if that limit cannot be read), without reading file bytes. The filesystem
adapter reads `getrlimit(RLIMIT_NOFILE)` on Linux and Darwin. Eviction or an unavailable witness preserves the identity conservatively. At its ceiling the
pool evicts before opening; descriptor pressure (`EMFILE`/`ENFILE`) releases half and lowers that ceiling, so a small
host limit cannot leave the witness pool starving normal daemon opens.
Removing a hard link while other links remain does not forget the object. A departed identity cannot be exempted
merely because it now lies inside the reading root's own declared subtree.

The first observation writes one checkpoint within 262,144 rows / 64 MiB, avoiding per-row cold-start fsyncs.
Each later changed identity updates only its shard: at most 64 exact rows of 16 KiB each, plus bounded JSON overhead
(1,064,960 bytes per shard). A proven-gone row is removed. Ordinary atomic
rewrites with witnesses therefore do not accumulate departed rows or rewrite the full history. Real departures and
identities without a deletion proof remain exact: there is no cardinality cap and no new device-wide overflow
refusal. Disk and startup-memory use can grow by one row per retained identity (at most one new shard file, plus filesystem allocation
overhead). Unlinks while the daemon is stopped, or after witness eviction, may retain stale rows. The checkpoint
is read within its old 262,144-row / 64 MiB bounds; deleting one of its entries writes an inode-only removal override. Existing
checkpoint device refusals remain because their discarded identities cannot be reconstructed.
Malformed or checksum-mismatched shards refuse their exact 64-identity bucket with unknown birth times; other buckets remain
available. A directory at a canonical shard name also refuses that bucket; unrelated names and subdirectories are ignored.
I/O errors refuse the current look and retry the complete load. Observations during failures, or in corrupt buckets,
are written to checksummed 64-row side shards, unioned after the original shards on load. These additions
survive trusted shard restoration; keep them during repair. Conflicting birth times retain an unknown-birth refusal.
One deterministic side filename per bucket per store epoch holds the conservative union; unchanged sightings do not
write again. A complete healthy load folds sides into the main shard, flushes it before deleting the sides, and
keeps corrupt buckets' sides. Repeated identical refusals cannot grow file count; distinct fault epochs and retained
identities can still grow history. Normal unlink witnesses apply after folding.
Both checkpoint and shard rows are covered by SHA-256 checksums. An unreadable, unchecked or checksum-mismatched checkpoint,
shard I/O error or failed write refuses all guarded file reads, including public work/project files. Its diagnostic names
that consequence and the trusted-backup restoration remedy; [grants.md](../grants.md) describes recovery. Unrelated
state-port reads do not depend on it.

New observations are saved inside a narrow dirty epoch: flush `state/kernel/fence-departed.dirty` before the
first data write, then remove and flush the marker only after the full pending union is durable. Failed saves
retain both the loaded history and pending observations in memory and keep refusing until their union is saved.
The marker names the entries being saved, so a start after a crash finishes that save; only a damaged marker refuses all fenced reads until explicit trusted-history recovery or quarantine; merely rescanning
declarations cannot recover already moved identities. Clean saves leave no marker, so normal restarts are unaffected.
If a total write fault also prevents the marker, the process reports the risk and keeps refusing, but restarting
can lose those unsaved sightings. Restore storage in-process; this ruled gap and the exact dirty-start remedy are
documented in [grants.md](../grants.md).

## Copies and remaining limits

Copies have new inodes. Outbound session file text/base64 and Runtimes' component text/settings additionally mask
unnamed base64, URL-safe base64 and hex runs of at least 32 characters with at least 3.5 bits of entropy per character.
Binary media with such a run is withheld. Named-key rules and known-value redaction still apply. Long ordinary
identifiers and paths can match this deliberately conservative read heuristic. Exact 40/64-character hexadecimal
Git object ids are exempt **only in component text**; work, media and settings continue masking hexadecimal
credentials. Named-key and known-value masks still apply to component text. A copied unknown hexadecimal credential
of those lengths can therefore escape the component-text heuristic. Component text applies
the unnamed scan after the write-rule line net, preserving the existing line-withholding and placeholder behavior.

Copies remain identity-public in media, attachments, downloads, agent homes, fleet assets and owner roots. Session
file bodies (including media and owner work folders) and component text/settings pass through the outbound masks.
The internal credentials, agent-homes, downloads, attachments and channel roots are trusted plugin capabilities,
not generic remote file-body endpoints. Their raw RootHandle reads must preserve real configuration bytes. Existing
explicit original-attachment downloads are separate stored uploads, not a directory listing of a sessions opening.
Short unknown credentials, split/encoded values and compressed/encrypted containers can evade the heuristic. A
copier already has disk access, so this does not claim to confine a malicious same-uid agent.

An ancestor rename-exchange between the descriptor open and the path-based ancestor walk remains possible for an
unindexed leaf inside a private folder. The opened private leaf itself is checked by descriptor and is refused.
Closing the ancestor race requires a descriptor walk at every hop. Unknown/zero birth time fails closed on inode
reuse, potentially refusing an innocent new file. Files created and moved between index observations without ever
being observed remain outside identity history; kernel writes pin their private creations before returning.

The memory-only testing host has no filesystem identities. Tests that need this rule use real-disk roots and the
production adapter; their temporary ledger survives a fresh adapter just as it survives a real daemon restart.

## Folders that change their inode number

The fence pins a folder by `(device, inode)`. On an overlay filesystem whose layers are on different filesystems with
`xino` off (or an inode that overflows `xino`), the kernel gives a **folder** the overlay's device and a number from
`get_next_ino()`, and a **file** the layer's device and inode. The folder's number is not persistent: after the kernel
drops the in-memory inode and looks the folder up again it has a new one, the stale pin names nothing, and a bind mount of
the folder is served until the next look re-pins it (the train-3 `private-files-alias` flake had this shape).

**The rule** (`host/fence-overlay.ts`, read-only: `lstat`, `readdir`, `statfs`): a pinned folder is closed when its
`statfs` type is overlayfs (`0x794c7630`) **and** it answers a device different from a regular file with one name inside
it (the folder's own entries, then one level of subfolders, at most 64 looks), or no such file is found or the type cannot
be read (every doubt fails closed). Either test alone is wrong: split devices alone fire on an ordinary disk with a bind
mounted file, and the type alone would close `xino=on` and same-filesystem overlays, whose folder inodes are persistent.
macOS never answers the overlay type, so it is never closed.

**What closing is.** The fence keeps the overlay's **folder** device in its own set (`unpinnable`), apart from the
budget-closed devices (those judge the leaf only). An owner or work root refuses a walk that passes through **any folder**
on that device, at every component at or below the root's base and never above it (in a container `/` itself is the
overlay). A bind-mount alias of a pinned folder keeps the overlay's folder device whatever layer its files are on, so it
is refused. No file device is closed: a file device can be the real disk under the upper layer, and a workspace on that
disk is served. Every internal root inside the home is exempt by the existing `nested` rule, so the daemon's own state
keeps working. The answer is asked once per disk and home and kept for the
process; the fence, the boot log, the doctor and `fyd --check` read the same one.

**Declared residuals** (each is a row in [known gaps](../security/known-gaps.md)):

1. A pinned folder on a **separate overlay mount deeper in the home** (a sessions folder mounted from elsewhere) is not
   found, because only the home, `state`, `config` and the other homes beside it are asked.
2. A **remount after boot** is seen at the next restart.
3. With `xino=on`, an inode **overflow** can renumber some folders while the compared file still shows one device.
4. **Other filesystems with non-persistent inode numbers** (FUSE without `use_ino`, `fuse-overlayfs`) are not found.
5. An alias made **inside the home's internal roots** is not closed: they are exempt, as they are for a budget closure.

Pinning by an open descriptor instead was weighed and deferred: it needs one held descriptor per pinned folder for its
whole life (up to ~70,000), and releasing one reopens the bug.
