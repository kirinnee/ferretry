---
title: The device's held drafts
summary: Text typed into a file and not yet saved, kept sealed on this device so a killed app does not lose it, and when it is wiped.
---

# The device's held drafts

iOS kills a backgrounded app without asking, and the text a person was typing into a file went with it. So the editor
keeps a **draft** — the text typed into a file and not yet saved — on this device, in this browser (`fy-drafts`, IndexedDB),
and offers it back. It is a store of its own, built on the same seal as [the device's held reads](held-reads.md).

**What is kept.** One row per file that has a draft: `{ ferretId, path, baseVersion, baseText, text, at }` — the version and
text the file had when the person began, what they typed, and when. Only text the editor can save back (the file's own
`version` came with it): never a masked, ignored, denied, binary or too-large file. A draft is **written** about half a second
after typing stops and at once when the page is hidden or leaves (`visibilitychange`, `pagehide`), and only while it is unsaved
(typing back to the file's own text does not end a draft while a save is on its way, after a lost connection or once the file is
gone). It is **deleted** when it is saved, discarded, replaced by "Use theirs", or equal to the file again; a write already on its
way never brings a deleted draft back (the store runs one operation after another, in the order asked). A page deletes only the
row it wrote or resumed: a kept draft nobody has chosen yet is never deleted by closing the file's tab, by Edit followed by Done,
or by a second tab. **Edit never starts a new draft over a kept one:** Edit always asks the machine about the file's draft first (the control
shows busy meanwhile) and, if it cannot be answered, begins nothing and says why, naming only the file it was pressed on.

**How it is sealed.** Exactly as the held reads are: AES-GCM under a **non-extractable** per-machine key, additional data = the
machine's id and the row's name. The row's name is a hash of (machine, ferret, path), so neither the ferret nor the path is in
the clear (the machine's id is: it is how the machine's rows are found). A second sealed row per ferret lists its paths, because
the ferret's Files view must ask which files hold a draft. **A read verifies, never trusts:** a row that does not open under this
machine's key and this file's binding, names another machine, or says another ferret or path inside is treated as absent and
deleted, and a key row that is not a non-extractable AES-GCM key wipes the machine's drafts and key. It is **a speed bump, not a
vault** — the browser keeps the key beside the data, so it stops a casual read of the raw browser files and a backup taken without
the page, and does **not** stop code running on this origin or anyone holding your unlocked phone (a script on this origin can ask
the stored key to open a draft, or to seal a row of its own). Only Ferrets is handed the door to the store, so another plugin
cannot ask it for a draft by mistake; **plugins share the page's origin, so that is a guard against mistakes, not a wall.**
**Declared gap:** an older, valid copy of a draft put back whole opens; the machine still decides what comes of it (below).

**Differences from the held reads, on purpose.** (1) **Nothing is dropped to make room.** The read cache evicts its oldest rows; a
draft is somebody's work. Per ferret 50 files and 1 MiB a draft: past the count, a draft of a NEW file is refused and the editor
says so, and no older one goes; a draft over the size that already has a kept copy replaces nothing and **deletes that file's
older copy** (it would now be a wrong answer), and the editor says so. (2) **Its own key.** The read cache is wiped whenever a
plugin's standing on the machine changes, and a locked device (a refused plugin list) is such a change; a locked phone must not
lose typed text.

**What comes back is the machine's to say.** The file is read from the machine FIRST, every time, and nothing of a draft is shown
until it has answered. The same version: the editor opens with the typed text, unsaved. Another version: the conflict view. The
file's text already equal to the draft: the draft is deleted, there is nothing to restore. Deleted (404): the typed text with the
"deleted" words. **Masked, denied, ignored or `403` for this file or this device:** the row is deleted, nothing of it is shown, and
one line (it names the file) says a draft was removed because this device may no longer read it. **Readable but no longer
editable** (mixed line endings, over 1 MB, a hard link, not text): the text is kept, offered as a refusal with the editor's own
reason, and its row stays until Save or Discard. **Offline, locked (`401`, a passkey step-up), the daemon failing or no answer within 10 seconds:** the row stays
and nothing of it is shown until the machine answers; an offer already on screen is taken away while the machine does not
answer, and asked about again whenever the page comes back or the network does. The person sees "Unsaved changes from <time>"
with **Continue editing** and **Discard** when they open the file and in the ferret's Files view. An answer that was already on its way when the person settled the draft (Discard, Continue editing, Save and Done) is ignored, so a
slow machine cannot bring a discarded or saved draft back. What was offered under one
pairing is not offered under the next: a new pairing clears the offers, ignores an answer still on its way from the old one and
writes the drafts still open on screen again.

**When it is wiped** (the machine's drafts and key, and the database itself when it was the last machine): when you unpair, forget
or remove the machine or pair it again (`packages/app/src/shell/runtime.ts`, `#drop`), and when the daemon at its address is not
the one paired (`#refuse`, "replaced"). **Not** on a `4403`: it is a cleartext word a relay can forge, so — as with
[what you answered](held-answers.md) — a refusal deletes nothing; the rows stay sealed, nothing of them is shown (the page cannot
reach the machine, and a restore asks it first anyway), and an unpair or a new pairing deletes them. **The consequence:** a device
the owner has revoked keeps its sealed drafts until somebody unpairs it on that device. **Not** when a device is locked, a plugin's
standing changes or the connection is lost. A draft write that began before a wipe cannot land after it. Clearing site data does the
same by the browser's own hand.

**Where it cannot be kept** (no IndexedDB, a private window, a full disk, a draft over the limit) typing is never slowed and never
throws: the editor says, beside that draft, that it is kept only while the page is open.

**The New ferret page is another, plainer kind.** Its first message, name and folder are kept in this browser's `localStorage`
(`fy:ferrets:new-ferret:<daemon>`), **not sealed**, like the unsent words of a chat's box: anybody who can read this browser's
files can read them. Up to ten per machine. One goes when its ferret has started or its box is emptied; all of a machine's go when
it is unpaired. The runtime, model, mode and
switches chosen beside the words are kept with them and stand again only over a reload; a page opened anew chooses anew. A start
that was sent and not yet confirmed keeps its request id and exact body there too, so pressing Start again after a reload is the
same request and never a second ferret. Where the browser has no room, one line on the page says that a reload would lose the text.

**Declared gaps.**

- **A grant taken away does not wipe.** A device that loses access to a file keeps its sealed draft of it, with no end date, until
  that ferret's Files view is opened (the machine's `403` then deletes the row and nothing is shown) or the machine is unpaired.
- **One row per file for the whole browser.** Two tabs on one file overwrite each other's copy; and two tabs that keep their first
  drafts of two files of one ferret at the same moment can leave one file off the list until its next keystroke.
- **Merge by hand:** killed in the middle of a merge, the text from before the merge (what Back returns) is not on the device;
  the merged text is.
- **A save that landed and an app killed before the answer:** a draft typed further after pressing Save comes back as a conflict
  against the person's own saved text; no text is lost.

**What it does not protect.** Text sits on this device, sealed with a key beside it, until it is saved or discarded: anyone who can
run code on this origin, or open your unlocked phone and this app, can read it. **iOS itself may clear a site's storage after a
long time unused**, so a draft is a safety net for an app that was killed, not an archive.
