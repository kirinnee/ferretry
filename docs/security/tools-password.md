---
title: The password for installing tools
summary: Where the computer's password goes when a person installs tools from the app, what holds it, and what it never touches.
---

# The password for installing tools

When a computer's `sudo` asks for a password, the tools page (first run and Settings › Computer tools) shows one field. A
person types the password and presses the install button. **Only a person can do this**: not a ferret, a connector or a
limited device; from another device it needs the same right as installing from a registry and a **fresh passkey for that one
press**.

- **Asked first.** The daemon asks `sudo -n -k true` before the page draws a field. If sudo asks nothing, or the daemon is
  root, there is no field and a password that arrives anyway is never read.
- **One sudo, one line.** The password is the whole standard input of ONE `sudo -k -S -p '' -- /bin/sh -c <fixed text>`
  (one line, then closed, never trimmed). `-k` leaves nothing remembered, so no ferret can use a sudo opened here. The fixed
  text's first line closes the commands' own input, so none of them can read what is left. The page shows the exact text
  before the press.
- **Never kept.** Not an argument, an environment variable, a file, a log, an event, an audit row, an answer or a retry. The
  route is `noStore` and is never kept by the kernel for a replay. The byte buffer the daemon built is overwritten as soon as
  sudo has begun (or at the child's end). **Declared GAP:** the request body's JavaScript string cannot be overwritten; it
  lives in the daemon's memory until the garbage collector frees it, as any request body does.
- **Wrong passwords.** Said plainly; three wrong ones start a 15-minute pause counted in the daemon. Another refusal (not
  in the sudoers file, a password is not wanted) is not counted and shows only the line for the person's own terminal.
- **The field.** Uncontrolled (the page never holds the text), emptied on Send, when the page goes to the background, when
  it goes away and after two minutes without an answer.
- **The other way.** Beside the field, always: "Or paste this into your own terminal" with the one line and Copy.

A marker-password test (`tests/sit/tools-password.sit.test.ts`) types a made-up password into a real daemon with a stand-in
`sudo` and searches the child's `/proc` entries, the whole home, the log and the answers for it.
Agent programs still never use sudo ([account model §8.6](../design/account-model.md)).
