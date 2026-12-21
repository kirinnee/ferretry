---
title: Known gaps
summary: Declared gaps in the security model, one row each.
---

# Known gaps

| Gap                                                                                                                           | Where it is declared                                                             |
| ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Another machine cannot link to a daemon yet: the host link has no relay dial, and the direct listener takes this machine only | [pairing](../pairing.md#pairing-a-host)                                          |
| A linked Tail host's key sits in a `0600` file on its machine, not in a non-extractable store like a phone's                  | [pairing](../pairing.md#pairing-a-host)                                          |
| No ferret runs on a linked Tail host yet: its peer exists, and nothing places a ferret there until FT-24                      | [process bus](../process-bus.md#a-tail-host-on-another-machine-ft-7b-part-3)     |
| Code in the app has full access on every unlocked machine                                                                     | [zero-trust](../design/zero-trust.md)                                            |
| On a ferret set to `allow-once`, an unlocked `fleet.use` device can run an MCP App's tool with no person looking              | [grants](../grants.md#declared-gaps)                                             |
| A refusal before a route runs (no credential, switched-off grant, missing step-up) isn't in the audit log                     | [audit](../audit.md)                                                             |
| A real authenticator's passkey ceremony is tested only with software authenticators                                           | [zero-trust](../design/zero-trust.md)                                            |
| A clone made with `fy` (no browser) records the source only by the name it gave itself                                        | [cross-daemon](../cross-daemon.md)                                               |
| A machine chooses the words after its own name in its notifications                                                           | [cross-daemon](../cross-daemon.md)                                               |
| Compressed answers are not padded to a size bucket, so a length can still differ by a byte                                    | [relay-protocol](../relay-protocol.md)                                           |
| A pinned folder on a separate overlay mount deeper in the home is not checked for non-persistent folder inode numbers         | [kernel fence](../design/kernel-fence.md#folders-that-change-their-inode-number) |
| A remount after boot that makes folder inode numbers non-persistent is seen only at the next restart                          | [kernel fence](../design/kernel-fence.md#folders-that-change-their-inode-number) |
| An `xino=on` overlay with an inode overflow can renumber some folders while the check sees one device                         | [kernel fence](../design/kernel-fence.md#folders-that-change-their-inode-number) |
| Other filesystems with non-persistent inode numbers (FUSE without `use_ino`, `fuse-overlayfs`) are not detected               | [kernel fence](../design/kernel-fence.md#folders-that-change-their-inode-number) |
| An alias made inside the home's internal roots on such a disk is not closed (they are exempt, as for a budget)                | [kernel fence](../design/kernel-fence.md#folders-that-change-their-inode-number) |
| Public HTTPS reads may reach this machine's own public address on port 443                                                    | [public HTTPS reads](../public-web.md)                                           |
| The hosted relay cannot tell a public-registry guest from a device, so a link holder can use up its arrival window and bytes  | [registry](../registry.md)                                                       |
| A public-registry guest's connection spends its address's ordinary 30-a-minute allowance, as any caller's does (unchanged)    | [registry](../registry.md)                                                       |
