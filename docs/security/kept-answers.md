---
title: The last answers this device shows at the press
summary: What the app keeps of the last answer of a settings or options page, so it stands at the press, which routes are never kept, and when it is wiped.
---

# The last answers this device shows at the press

A page that was open before draws what the machine last answered in the turn it is opened, and asks the machine again behind it. The new
answer takes the place of the kept one only where it differs, so nothing jumps. The Options of a ferret, its Move page, the runtimes, the
skills, the lessons and the settings of the MCP servers do it (`useKeptRead` in `packages/app/src/kept/use-kept-read.ts`), and so do the
designs of a task: until the machine has said which version counts, no yes is taken on the kept one and no page of it counts as read.

**Where an answer may rest is decided by its route alone** (`packages/app/src/kept/kept-rule.ts`); no page decides it:

| Where  | What                                                                                                                                                                                                                                    |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Device | The answer of a plain `GET`. Sealed in the [held reads](held-reads.md)' own store: the same key, the same generation, the same wipe, no second crypto path.                                                                             |
| Page   | A route the manifest marks `noStore`, and the families logins, accounts, git accounts, configuration files and MCP (which servers are signed in too, never a token). In this page's memory; a reload or a closed app has nothing of it. |
| Never  | Everything else that carries or gates a secret, a right or a yes (grants, approvals, passkeys, pairing, input requests, the security log), and live terminals and browsers. Any part of the address counts for it.                      |

Only a `GET` a compiled manifest declares is ever kept. The parts of a profile come with every value that looks like a secret already cut out
by the machine, and their route is `noStore`: that text stays in the page's memory too, and never rests on the device.

**A kept answer decides nothing.** What a person may do and whether they said yes is asked for at the press, and every press that changes
something is judged by the machine by what is true then. A press sends what the person chose, not what was kept.

**Not every page does it.** What a machine says about itself also says what may be changed there, and its settings forms begin with those
values: an old one would look like a change somebody forgot to save. So that view is asked for at each press, and so are the accounts, and
so are the profiles and their parts on their own pages: a form that began with old words would write them over newer ones. What is left of a
quota is asked for too, for the pages pick a login by it. Where a kept answer is shown beside a form (a ferret's name, a lesson's rule, a
runtime's name, a move), a field follows the machine's answer until the person types in it.

**It goes** in the same step as the held reads: when the machine is unpaired, forgotten, removed or paired again, when it refuses this
device or is not the machine paired, and when the standing of a plugin there changes. One answer goes alone when the machine says that this
device may not read it or that the thing is gone, and when something at its address was changed from here: a read of that address that was
under way beside the change is not kept either. (An address asked with a question behind it, like `?names=1`, is another answer: the change
does not take it along, and the page that made the change asks for it anew.) A read that fails for another reason leaves the old answer
on the screen, and the page says that it could not be read again.

**Bounded per machine** (`packages/app/src/kept/kept-answers.ts`): 256 answers and 8 million characters in the page, the longest unread go
first; an answer over 512 thousand characters is not kept, and an older copy of it goes. On the device the bounds of the held reads hold.

**Read ahead.** The Options of a ferret are made ready a quiet moment after the ferret is opened, and only what is not kept yet is asked
for. A person whose browser asks to save data gets nothing ahead.
