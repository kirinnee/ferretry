---
title: Known gaps
summary: Declared gaps in the security model, one row each.
---

# Known gaps

## SSH grant agents

while a grant lives, a same-user process can reach that grant's agent socket and get signatures for the ONE approved destination only; it cannot extract the key or sign for another host.

[SSH key accounts](../secrets.md#an-ssh-key-for-any-server-w3-3b-accounts) declares the per-grant lifetime, authenticated loading and host-key/user destination restriction. Servers intentionally sharing a host key cannot be distinguished by the agent alone.

On an accounts-file reload, new SSH grants stop at reload start; Never waits up to 2 seconds for the old agent's confirmed exit after TERM, socket unlink and KILL, then publishes anyway and audits names and pid if exit is unconfirmed. Only confirmed exit guarantees an in-flight signature cannot finish after Never is published.

| Gap                                                                                                                                         | Where it is declared                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Another machine cannot link to a daemon yet: the host link has no relay dial, and the direct listener takes this machine only               | [pairing](../pairing.md#pairing-a-host)                                          |
| A linked Tail host's key sits in a `0600` file on its machine, not in a non-extractable store like a phone's                                | [pairing](../pairing.md#pairing-a-host)                                          |
| A ferret on a linked machine can be started and stopped, but has no conversation view, send or restart, and nothing in the app asks for one | [pairing](../pairing.md#what-the-daemon-does-with-it)                            |
| Code in the app has full access on every unlocked machine                                                                                   | [zero-trust](../design/zero-trust.md)                                            |
| On a ferret set to `allow-once`, an unlocked `fleet.use` device can run an MCP App's tool with no person looking                            | [grants](../grants.md#declared-gaps)                                             |
| A refusal before a route runs (no credential, switched-off grant, missing step-up) isn't in the audit log                                   | [audit](../audit.md)                                                             |
| A real authenticator's passkey ceremony is tested only with software authenticators                                                         | [zero-trust](../design/zero-trust.md)                                            |
| A clone made with `fy` (no browser) records the source only by the name it gave itself                                                      | [cross-daemon](../cross-daemon.md)                                               |
| A machine chooses the words after its own name in its notifications                                                                         | [cross-daemon](../cross-daemon.md)                                               |
| Compressed answers are not padded to a size bucket, so a length can still differ by a byte                                                  | [relay-protocol](../relay-protocol.md)                                           |
| A pinned folder on a separate overlay mount deeper in the home is not checked for non-persistent folder inode numbers                       | [kernel fence](../design/kernel-fence.md#folders-that-change-their-inode-number) |
| A remount after boot that makes folder inode numbers non-persistent is seen only at the next restart                                        | [kernel fence](../design/kernel-fence.md#folders-that-change-their-inode-number) |
| An `xino=on` overlay with an inode overflow can renumber some folders while the check sees one device                                       | [kernel fence](../design/kernel-fence.md#folders-that-change-their-inode-number) |
| Other filesystems with non-persistent inode numbers (FUSE without `use_ino`, `fuse-overlayfs`) are not detected                             | [kernel fence](../design/kernel-fence.md#folders-that-change-their-inode-number) |
| An alias made inside the home's internal roots on such a disk is not closed (they are exempt, as for a budget)                              | [kernel fence](../design/kernel-fence.md#folders-that-change-their-inode-number) |
| Public HTTPS reads may reach this machine's own public address on port 443                                                                  | [public HTTPS reads](../public-web.md)                                           |
