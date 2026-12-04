# Conversation

What you say to a ferret and what it says back: the chat, the queue, questions, attachments and search.

## On a slow link (high performance mode)

Three pieces in the app half keep the chat usable on a slow, lossy phone link. Each lives in its own folder under
`app/features/`.

- **Offline copy** (`offline-copy/`). The last 50 text messages of each of a machine's 10 most recent ferrets are kept in the
  browser's IndexedDB `fy-conversation-offline`, sealed with AES-GCM, and drawn with "Offline copy, as of 3:42 PM" (Pacific
  time) until the live read lands.
  - **What is kept:** only plain `user` and `assistant` rows, as text (`select-copy.ts` is a whitelist), as the chat shows
    them: only values the Vault knows are masked, so a ferret's reply can quote anything the ferret saw. Never tool output,
    images, attachments, `fy-render` blocks, terminal previews, hand-offs, peer rows, events, or the unsent words of the local
    outbox. A ferret's question, a permission request, a harness dialog and a vault input request are separate reads that
    never pass through a transcript row, so they cannot reach the copy.
  - **Wipe:** the person's own unpair (the shell's `forget`) AND a `4403` refusal delete a machine's rows and key (the database
    itself goes with the last machine). The refusal arrives through the shell's `refused` hook, which the shell calls from the
    first read of that machine that meets the refusal (a refused machine draws the stop page, so no chat mounts to see it); the
    chat's own refresh is a second trigger. So the wipe happens when this device next reaches the machine and is refused: a
    device that never comes back online keeps its copy, as any offline copy does. The outbox of unsent messages is wiped on the
    person's own unpair only, never on a refusal.
  - **THE HONEST LIMIT.** The browser stores the encryption key beside the data (a non-extractable WebCrypto key in the same
    database). The seal stops a casual read of the raw IndexedDB files and a page-less backup. It does **not** stop script
    running on this origin, or anyone holding the unlocked phone. It is a speed bump, not a vault. A person can also paste
    anything into their own message, and that text is in the copy: an accepted risk (at most 10 x 50 text rows). See
    [docs/security.md](../../../docs/security.md).
- **Heavy content on tap** (`tap-to-load/`). When the device's link mode (read from `@ferretry/plugin-connections/contract`,
  never published here) is `saver`, images, `fy-render` blocks, attached files and terminal previews are one button, "Tap to
  load (≈ N KB)" (just "Tap to load" when the size is not known). In the normal mode the wrapper returns its children
  untouched.
- **Outbox backoff** (`outbox-backoff/`). The chat outbox retries with full jitter: a random wait below a ceiling that doubles
  from 1 s to a 60 s cap, back to 1 s once something leaves.
