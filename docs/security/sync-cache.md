---
title: What Device Sync keeps on this device
summary: The sealed copies of synced objects this browser keeps between visits, what stays in the clear, the bounds, and when they are wiped.
---

# What Device Sync keeps on this device

So a screen can draw what this device already has before the machine answers (an "As of 3:42 PM" copy), the app keeps
the last state of each object it follows (`fy-sync`, IndexedDB), per machine. **Every row is sealed** with the held reads'
own vault (`packages/app/src/storage/held-store.ts`: AES-GCM under the machine's non-extractable key, additional data =
the machine's id and the row's name; one key, one generation, one wipe, no second crypto path). Sealed: the object's id,
its value (a ferret row, a status, an agenda summary), whether it is the whole state, and which records are known missing.
**In the clear** are only what a transaction must read to do its work: the row's name (a hash of the machine's id and the
object's id), the version `(epoch, seq)`, the sealed size, the machine's id and when the object was last used. Nothing a
person wrote and no object id rests in the clear. **What the echo ledger holds** (the text of an act just made, drawn until
the machine's own row shows it) lives in memory only and is never written.

**It is a speed bump, not a vault,** for the reason the held reads say: the browser keeps the key beside the data, so this
stops a casual read of the raw browser files and a backup taken without the page, and does **not** stop code running on
this origin or anyone holding your unlocked phone. **A row verifies, never trusts:** any page on this origin can write
IndexedDB, so a row of another format, naming another machine, that does not open under this machine's key and its own
name, whose sealed id does not hash to its name, or whose sealed version differs from the one beside it, is a miss. **Declared
gap:** a script on this origin can ask the stored key to seal a row of its own, and that row is drawn (as it can ask the key
to decrypt); an older valid row put back whole opens, and the live link then replaces it by its version.

**Wiped with the held reads, everywhere they are:** when the machine is unpaired, forgotten, removed or re-paired; when it
refuses this device (`4403`) or is not the daemon paired; and when a plugin's standing there changes. The sync store hears
the same wipe: every value and echo text leaves memory at once, what had not been written is dropped, a write in flight is
followed by a wipe of the rows, and every followed object is asked for again as new. A wipe starts a new generation: a load
or a write that began before it is dropped, and a key a page replaced with its own is a wipe too.

**Bounded** (`packages/app/src/sync/limits.ts`, the only place the numbers are): 128 rows and 8 MiB sealed per machine, a row
at most 128 KiB, least recently used out first and **never an object being followed**; 64 objects followed at once; 64
copies of objects nobody follows kept in memory; a list that grows past 1,000 appended items is asked for again as a fresh
bounded page; the newest 16 gap reasons per object; 64 echoes of 16 KiB of text at most; one write in flight and the
changes that arrive meanwhile are one more, never a queue.

**Six chats are followed before anybody opens them:** of the interactive ferrets on the machine on screen, first the ones
opened last on this page, then the ones that moved last. They come by the same link, rest in the same rows under the same
bounds and are wiped by the same wipe as an opened chat; nothing is kept of them that an opened one does not keep. While
the page is hidden none of them is followed.

**An older view never replaces a newer one:** the version is compared inside the cache's own transaction, so a delayed
write from another tab cannot leave an older state than the one held. On screen only a rollback the machine made explicit
(a reset it sent in answer to the version this device asked from) lowers a view. In the cache a reset older than the saved
copy never replaces it: it deletes it, and the next save writes the true one.

**What the ferret list keeps** (`fleet:rows`, the first screen to read this): a lean row per ferret — its name, title,
state, mode, folder, who started it and which login it runs on, and, only while it waits on someone, who and what for (80
characters at most, masked as the machine masks any read). **A folder is a path on the machine and rests sealed here like
everything else**; the only thing in the clear is the row's hashed name. The copy **stays drawn while the machine is
locked**, because the page already draws a held read on a locked machine and nothing in a copy can be acted on: every act
(open a menu's act, pin, restart) is still a request the machine refuses until it is unlocked, and the list says "Locked.
Unlock to see your ferrets." beside it. A device the machine refuses the stream to (a limited device, an older machine) asks for
the list the way it always did, and that is decided once per page and again only on a retry or when its standing changes.
