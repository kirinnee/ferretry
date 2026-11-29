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

## Departed identities

The bounded ledger is `state/kernel/fence-departed.json`: an atomically replaced, flushed `0600` file in a `0700`
directory. It records device, inode, birth time and old home-relative paths, never file contents. Live private
identities are recorded too, before an index observation succeeds, so a restart immediately after a move cannot
forget a formerly private object. Losing the old name is never proof that the object was deleted.

A rebuild preserves vanished identities. They leave the departed lookup only when re-declared within the same
collection, when a known different birth time proves inode reuse, or when the kernel deletes the identified object.
Removing a hard link while other links remain does not forget the object. A departed identity cannot be exempted
merely because it now lies inside the reading root's own declared subtree.

The departed lookup holds at most 65,536 identities. Its oldest excess entry becomes a stronger, persisted device
refusal. The on-disk history includes live identities as well: at most 262,144 total entries, within a 64 MiB read/write
bound. This separate live allowance keeps a fully populated declared collection from spending the departed budget.
Total-history overflow closes the new identity's device. The existing truncation watcher names the ledger once per
transition. Closed devices persist across restarts; there is no automatic clearing or compaction command in this change.
Corrupt, unreadable or unwritable history refuses openings and guarded members. Its diagnostic names the ledger,
without echoing bytes; unrelated state-port reads do not depend on it.

## Copies and remaining limits

Copies have new inodes. Outbound session file text/base64 and Runtimes' component text/settings additionally mask
unnamed base64, URL-safe base64 and hex runs of at least 32 characters with at least 3.5 bits of entropy per character.
Binary media with such a run is withheld. Named-key rules and known-value redaction still apply. Long ordinary
identifiers, paths and hashes can match this deliberately conservative read heuristic.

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
