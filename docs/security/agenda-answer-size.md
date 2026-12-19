---
title: What a compressed agenda answer's size can say
summary: Agenda lists are compressed, so their size depends on their words; what is kept out and what is accepted.
---

# What a compressed agenda answer's size can say

The agenda lists (a ferret's board, the roll-up and the machine
agenda) are sent compressed, so their size depends on their words, and someone who sees sizes and can also get a ferret to
put text of its choosing in the same list could guess the other words in it, a byte at a time. We keep out of these lists
everything that is a credential: an input ask's list words are one fixed sentence (never a secret's name, length or
source) — in the words it has now and in every wording its edit history kept (`revisions[].previous.subject` and `.why`, left
behind when you reword an open input; the one-item read keeps them) — and no pairing code, token, secret value or pane, page or vault text has a field in them. These stay in, each
accepted on purpose:

- **Opaque ids** (an input, plan, 2FA-stage or phone-approval id): they authorise nothing, since acting on one needs your
  own unlocked credential, and every ferret can already read them.
- **Names a ferret supplied in a sign-in or paste plan** (a program, a site, the secret a paste goes into): the ferret chose
  them, so the list tells an observer nothing the ferret does not already hold.
- **The digest of a held configuration change** (`confirms.etag`): a digest of a settings file that cannot hold a raw
  secret, and Allow still needs you; the same class as the hashes in the ferret list.
- **Account and place metadata on an ask** (a paste plan's route names, taken from the line you submitted; a task plan's
  candidate count, place and fixed reasons a candidate is unavailable; an approve-on-phone ask's place and whether the
  account is known): the daemon's words about where, and for which account, a sign-in happens, never a credential. Accepted
  because guessing one of them tells an observer a site or an account name, which opens nothing, and the route names are
  the ones the ferret itself put in the line you submitted.
- **Your own answers, notes, held replies and form values** on an ask: words you chose to send a ferret, not credentials.
  Nothing asks you to type a password, code or secret there (those go through the input form), so **don't paste one into
  an answer or a reply**.
- **The tail of an ask's conversation** and the ferret's own text: the ferret wrote it, or you said it to the ferret.
  We did not add padding to a size bucket; that is a gap (see [Known gaps](known-gaps.md)).
