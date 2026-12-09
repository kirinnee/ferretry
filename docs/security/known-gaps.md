---
title: Known gaps
summary: Declared gaps in the security model, one row each.
---

# Known gaps

| Gap                                                                                                              | Where it is declared                   |
| ---------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| Code in the app has full access on every unlocked machine                                                        | [zero-trust](../design/zero-trust.md)  |
| On a ferret set to `allow-once`, an unlocked `fleet.use` device can run an MCP App's tool with no person looking | [grants](../grants.md#declared-gaps)   |
| A refusal before a route runs (no credential, switched-off grant, missing step-up) isn't in the audit log        | [audit](../audit.md)                   |
| A real authenticator's passkey ceremony is tested only with software authenticators                              | [zero-trust](../design/zero-trust.md)  |
| A clone made with `fy` (no browser) records the source only by the name it gave itself                           | [cross-daemon](../cross-daemon.md)     |
| A machine chooses the words after its own name in its notifications                                              | [cross-daemon](../cross-daemon.md)     |
| Compressed answers are not padded to a size bucket, so a length can still differ by a byte                       | [relay-protocol](../relay-protocol.md) |
