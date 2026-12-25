---
title: The copy made before an update
summary: Where your chats and settings lie a second time, what it never holds, who can read it, and the one gap its skip list has.
---

# The copy made before an update

A daemon of another build than the last one copies the Ferretry folder into `backups/` before it opens it
([Going back to an older build](../updating.md#going-back-to-an-older-build)). What that means for safety:

- **A second place your chats and settings lie.** The copy holds `state/` and `config/` as they were. Its folders are `0700` and its files
  `0600`, so only your account reads them, the same as the folder it came from. Delete the copy's folder to remove it; two are kept.
- **`backups/undone-<time>/` is a second place too.** After a put-back it holds what the newer version wrote since the copy, whole chats included. It is `0700`/`0600`, only you can read it, and the program never removes it: the sentence after a put-back says where it is and that you may delete it.
- **No sign-in, key or token is in it.** Everything a plugin declares private (`privacy.private`, the list the fence already reads) is left out,
  and so are the money ledgers and the daemon's identity. A way back never puts such a file back, never overwrites one and never sets one aside.
  The same one list decides both, so a secret added tomorrow is already out of the copy.
- **What another program writes is left out** (a harness's own home, the shared chat history pool, the conversation leases), so a way back cannot hand a harness a chat that went back in time.
- **No private place holds a database today.** A private file's form is read from its first bytes, which only a json or jsonl file has; a test
  turns red the day a plugin declares a database private.

**Declared gap: an undeclared secret with an innocent name.** The skip list is built from what plugins declare. A secret kept in a file that no
plugin declares, under a name that says nothing (no `key`, `secret`, `token`, `passkey`, `password`, `credential`, `oauth`, `auth` or `cookie`), is in neither list:
the copy would hold it, and the gates that refuse an undeclared secret-named file cannot see it.
