# Conversation

What you say to a ferret and what it says back: the chat, the queue, questions, attachments and search.

## On a slow link (high performance mode)

Three pieces keep the chat usable on a slow, lossy phone link: the held tail, and two folders under `app/features/`.

- **The conversation log** (`chat/use-conversation-log.ts`, `chat/chat-companions.ts`). Log rows, the send ledger and the queue are
  `keep: true` reads in the app shell's sealed device store. The chat draws them at once on a reopen, under "As of 3:42 PM"
  (Pacific) while they are more than 10 s old and no live read has landed, and the first live read of the tail sends the
  held etag (a `304` when nothing moved). **Display only:** nothing painted from the store is sent again; the outbox is the
  only sender. The store, its wipe paths and its honest limit are the shell's:
  [docs/security.md](../../../docs/security.md).
- **Heavy content on tap** (`tap-to-load/`). When the device's link mode (read from `@ferretry/plugin-connections/contract`,
  never published here) is `saver`, images, the parts of a message, attached files and terminal previews are one button, "Tap to
  load (≈ N KB)" (just "Tap to load" when the size is not known). In the normal mode the wrapper returns its children
  untouched. When the link turns slow while the chat is open, a picture, block or file that is drawn or loading stays;
  one that was not asked for yet, or whose read failed, becomes a button.
- **Outbox backoff** (`outbox-backoff/`). The chat outbox retries with full jitter: a random wait below a ceiling that doubles
  from 1 s to a 60 s cap, back to 1 s once something leaves.
