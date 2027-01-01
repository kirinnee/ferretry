---
name: rich-chat-message
description: Write a rich Ferretry text — Durian Markdown with parts (terminal, filetree, editor, chart, graph, sequence, map, tierlist, tabs, interactive and more) and references. Use when you want to show an idea in a chat, an agenda item, a task or a design instead of only saying it.
---

# Writing a rich text

Every text a ferret writes is Durian Markdown, and every page draws it the same: a chat, an agenda item, a topic, a task, a design.

There is one guide, and a ferret reads the same one you do:

- **`fy render guide`** prints the overview; **`fy render guide <topic>`** prints one part. Every example in it is checked and drawn by a test.
- Its source is the `## Guide for agents` section of [docs/hypermedia.md](../../../docs/hypermedia.md#guide-for-agents). Edit it there, then run
  `bun packages/plugins/conversation/tests/support/guide-text/generate.ts` (`guide-drift.test.ts` fails a commit where the copy in the binary disagrees).
- **`fy render check <file|->`** is the doccheck: write the text to a file, run it, and fix every `line N:` it prints before you send.
  Nothing runs it for you. A part with a mistake shows as its source, with the problem named.

A document of this repository is read on GitHub too, which draws no part: there, use ordinary Markdown and a link to an image file.

References are plain text, never links: `:agent @file &F12 ^A3 /skill $skill %terminal:dev %browser:app`. The reader's app proves each one before it
becomes a link ([docs/reference-standard.md](../../../docs/reference-standard.md)).
