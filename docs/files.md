# Files of any size and kind

A person can send a file of **any size and any kind** to a ferret (a video, a song, a PDF, a disk image) and point at it
later by name. This page owns the numbers, the pace over the relay, what a file does on the way, and the holes that are
declared.

The owner's words: uploads should not be capped ("allow video, pdf, music, everything, don't cap them to 2 MB or whatever"),
and they should be reference-able ("there's a little + button where I can reference them in my convo so I know what I'm
talking about").

## What is decided

- **No size limit of ours and no list of kinds**, in the app, the daemon or the picker. A kind nobody knows is
  `application/octet-stream`. The only things that refuse a file are the disk (below) and an empty file.
- **The disk keeps 5 GB free.** The room is checked before the first piece and again on the way, and every running upload
  counts together. The sentence: "This file needs 12 GB. Only 9 GB are free, and Ferretry keeps 5 GB free."
- **Up to 32 MiB** a file is stored exactly as it always was (the same two places, the same id `att_<sha256>`).
  Nothing stored before changes.
- **Above 32 MiB** a file is stored **once**, at `attachments/large/<id>/<name>` in the ferret's own folder. Nothing else
  ever lies in `large`, and Ferretry never rewrites a file there. The agent is handed that path, with no second copy. A
  small note (Conversation's own state, `attachments/*.large.json`) says what was sent, under the name the person gave it; a
  note whose file is gone says "This file is not on this computer any more" and breaks nothing.
- **Pieces of 1 MiB.** Neither side holds the whole file: the app cuts with `File.slice`, the daemon hashes and writes as
  the pieces come. The app never sends a hash of the whole. A file chosen again after the page was closed goes on where
  it was when its name, size, first piece **and last-modified time** are the same; anything else is a new upload.
- **An unfinished upload** lies at `uploads/<upload id>` in the ferret's session folder, outside everything the agent may
  read, and goes with the ferret when it is purged. The upload id is made by the daemon. Finish answers "checking" at
  once; the check (the file on the disk against the hash of the pieces, then the move onto its name, synced) goes on in the
  daemon and the app asks "how far". Only a wrong size or hash is "damaged"; any other fault keeps the bytes, says why in
  one sentence and tries again by itself. A restart in the middle starts the check again.
- **Up to 4 MiB a file goes in one request; above it, in pieces.** A one-request upload or download over the relay is counted
  by the daemon, which holds its answer for the wait (at most 5 s). A file up to 20 MiB may wait on the device for a connection
  and is put aside after 2 breaks in a row; a larger one waits in the page and fails only after 8. The wait after a break
  ends as soon as the page's live feed is back.
- **Leaving the chat changes nothing.** The files of a chat sit on a **shelf** outside the message box (`composer/attachment-shelf.ts`,
  one per chat): the upload goes on while the app is open, and coming back shows the chip with its progress, also for a file that was
  ready but not sent. Only these forget: a send that was taken (that chat's shelf), a press on Cancel (that file; the computer is told
  to forget the upload), and a machine that is not paired any more (every shelf of it, stopped). The three uploads at once count per
  machine, not per chat. A page that is closed loses its shelf (it is memory of the page); the same file chosen again then goes on
  where it was. Cancel while the file is being checked is answered "This file is already being stored": it is kept, and is in the
  files of the chat.
- **Rights are exactly today's** (the same capability, the same actions, one audit record at the finish).

## The pace over the relay

A computer's relay closes every connection above **512 MiB a minute** or **20 GiB a day** (UTC; encoded, so a third more
than the file). A file must never close the chats, so the **daemon** sets the pace for all files of all devices together,
up and down, and says with every answer when the next piece may come.

| Number                                  | Value                                                                   |
| --------------------------------------- | ----------------------------------------------------------------------- |
| Pace of files over the relay            | at most 4 MB a second, two pieces in the bucket                         |
| Minute share of files                   | 70% of 512 MiB, the rest is the chats'                                  |
| Day share of files                      | the day's 20 GiB less 5 GiB kept for the chats                          |
| Over a connection that is not the relay | no pace and nothing counted; if the daemon cannot tell, it is the relay |

- **A read goes while the bucket holds a quarter piece and may take it below zero** (a read larger than the bucket must still
  be able to go); the next one waits. The app waits the time the daemon names and counts "slow" answers only in a row.
- **Every piece that arrives over the relay is counted, first thing**, whatever is then done with it. A piece that is here
  is never refused for the pace: it is taken, the bucket goes below zero and the answer carries the longer wait.
- **The day count is kept on the disk, sparingly**: a mark that is always ahead of the count (written as the count plus
  256 MiB before the count goes past the old one; after a restart the count begins at the mark). A mark that cannot be read
  counts the day as nearly full and says so.
- **Before the day is near its ceiling** (at least 5 GiB stay for the chats) files **pause** with one sentence and go on
  by themselves after the change of day (UTC midnight, shown in the person's own time). The app then asks only "how far"
  until it may go on.
- Files always ride whatever connection the device has; the app never asks anyone to change network. One line, above 100
  MB over the relay: "This goes over the relay. Another connection can be faster."

## Looking at a file

A sent file shows under its message in a small box. For a **large** file (above 32 MiB) the box shows its name, its kind and its size,
and **Open**; it loads nothing by itself (the old one-request route does not have a large file). The box learns "large" and the
size from the list of the chat's files (one read per chat, shared, quiet), never from a new field of the message, so an older app
still reads the message. A file up to 32 MiB is drawn as it always was, and **a picture never waits for that list**: until the list
answers, a message's files are drawn as they always were, and the box of a large file takes their place when the list says "large".

A press on a file chip, on a box's **Open**, or on a row of "Files in this chat" opens it **beside the chat**:

- a picture, a clip, a song or a text file is shown;
- a **PDF is not drawn**: it is offered to **open in a new tab** and to **download**. The app's own policy has no `blob:` frame
  source (and a phone shows one page of a frame), and the policy is not touched for a file;
- every other kind, and every kind that is active content (an HTML page, a vector picture), is offered for **Download** and is
  never run. An unknown kind up to 1 MiB whose bytes are valid UTF-8 without a zero byte is shown as **text** (in a `<pre>`, where it
  cannot run); there is no list of endings.

The daemon serves the bytes as `application/octet-stream`, `attachment`, `nosniff`, with a sandbox policy: a file a person
sent is never a page of the daemon's origin.

**The hole with video and music.** Nothing streams. A clip or a song is **loaded first**, with its progress, and then played from
what was loaded. Each loaded piece is a Blob, so the browser may keep it on its disk instead of the page's memory. A file above
100 MB asks before it loads ("then shown", or "then you can save it" for a kind that is only downloaded). Over a relay the load goes
at the pace above. The service worker is not touched: a range request from a media element is not answered.

A clip or a song the **browser cannot play** (an iPhone's HEVC in many browsers) says "This browser cannot show this file." with
**Download**, never a black box; a picture the browser cannot draw says the same.

Every stored file that is there has **Open** on its box, which shows it beside the chat, and its line says "Video · 4.7 KB"
(every video is Video, every audio Audio recording; the raw kind only when nothing better is known, never twice).

**A break** asks for the same piece again after a wait (five times in a row on one piece), then the panel says why and offers
**Try again**, which goes on from what is already loaded. Closing the panel stops the load and makes no address for it.

**The panel on a phone:** the header clears the status bar and the bottom clears the home bar; Back and Escape close it, the focus
goes to the panel and returns to what was pressed; going to another page closes it.

## A connection lost on the way

A daemon restart, or a line lost while a request is on its way, ends a request with "The connection to this machine was lost before
it answered." (status 0, carrier outage). It is **a moment, not a final no**: an upload goes on from the piece the computer says it
holds, a load asks for the same piece again, and a small photo with no connection waits for it (the outbox), exactly like a dropped
connection. Only an answer of the daemon itself with a reason is final.

## A file that is only named

A message that names a stored file with `%attachment:<digits>/<name>` but did not attach it carries no path, so an agent that lost the
chat to a summary could not find the file again. The send therefore adds, to the list of files under the message, **one line per
different file the words name and that is not attached** — at most 20, only files of THIS ferret that are really there. The app
writes the first 10 digits of the id; ONE rule reads a token (`fileOfToken`, shared by the app and the send): `att_` may stand or
not, at least 8 digits, and they must be the start of the id of exactly one of this ferret's files with that name. A token that fits
none or two stays plain text and refuses nothing. **The list of the ferret's files is read once** per send, and only when the words
hold a token (at most 500 different tokens are looked at): never one read of the disk per token. The app draws such a path as a
box when it is the ferret's own stored file.

## Declared gaps

- The copy before an update leaves large files out: they stay in the Ferretry folder, and going back moves them over.
- A message that only NAMES many small files by tokens reads up to 20 of them into memory to hand them over (at most 640 MB at once).
- The same bytes sent under a second name are stored twice (the note of a large file points at the one name on the disk).
- **macOS** writes a part by the held folder's own `openat` (the second way `openFile` has), tested on Linux with the
  descriptor path off and the descriptor calls on. **It has not been run on a Mac (none was available).**
- The relay line ("This goes over the relay. Another connection can be faster.") is a sentence, not yet a link to the
  machine's Connection panel.
- The relay day count is per daemon process and per computer; two daemons on one computer count apart.
- A file another device sent is listed after the next read, not at once. The list has icons, no thumbnails. `@` and a part of a name
  finds the chat's files at the top of its menu, beside the folder's files; inside a folder it adds nothing.
- A **fork** copies no large file: its notice says "2 large files (6.4 GB) stay with the first chat." The Agenda's own page
  proves `%attachment:` for the ferret an item is from. In the gallery's picture viewer, swiping through a message's pictures can
  still reach a large picture, which only its box opens.
- Moving a ferret to another computer **leaves the large files where they are**: the move says "2 large files (6.4 GB)
  stay on this computer. The moved ferret cannot open them." Nothing is deleted. Taking them along in pieces is later work.
- A file above 32 MiB is read back whole by nothing: a ferret's own tools read it from its path.
