# Spend budgets

A login can carry a **daily and/or weekly budget in US dollars**, each with two levels:

- **Trigger** — once this machine's sessions on the login have spent at least this much in the period,
  **nothing new starts on it**: no `fy new`, `fy start`, Pack sub-ferret, resume, Warden revive,
  auto-resume or migration onto it. Ferrets already running on it keep going.
- **Hard limit** — once they have spent at least this much, the daemon also **stops the ferrets running
  on it**: each is interrupted, then stopped with its turn saved, so it can be resumed after the reset or
  moved to another login. The owner gets **one** notification with a ping per login per period per hard limit (an agenda notice
  naming the login, the limit, the ferrets stopped and how to go on), and each stopped ferret's **lead** is told once. The
  notice **closes itself** when it is no longer true (below).

A day resets at local midnight and a week at Monday 00:00, in the budget's owner-approved time zone.

### How an end is worded (display only)

Every sentence a person reads names an end **in a zone, with the zone's short name**, never as an ISO time: `Wed 4:00 PM PST`
(Intl's short name AS OF that instant, so a daylight-saving change reads `PDT` before it and `PST` after; a zone with no
abbreviation reads `GMT+8`). **A weekly end also names its date**, `Mon, Dec 28, 12:00 AM PST`: a week that ends on a Monday is read on
the Monday it began, and a bare "Mon" would look like today (a daily end is always the next midnight, so `Wed 4:00 PM PST` is
enough). One function words it (`budgetResetWords(ms, zone, period)`, Logins' contract, re-exported by Usage), over `zonedWords` in
`@ferretry/std`, which the Warden's two sentences call directly (it has no dependency on Logins). Which zone:

- **In the app**: the zone of the device that shows the page.
- **In a sentence the daemon writes** (a refused start, the owner's notice, the line a lead is told, a held login's phrase, `fy
login budget`'s "Paused: …"): the zone the owner's device last reported (`state/usage/reminder-zone.json`, below), else the
  budget's own zone. The host's zone is never used for this: a report that never came must not turn into "UTC" on a server. A
  terminal command (`fy login ls`, `fy login check`) has no device behind it, so it words the end in the budget's zone, named.
- **In the Warden's and Packs' sentences** (the Warden's refusal "back at …" and the revive hold "which resets at …", Packs' "back at …",
  and the Warden's paced-cap words "paused until …" / "Try again at …"): the zone a device really REPORTED, then the budget's own zone,
  then UTC, named. The reported zone is one more member of Usage's port, `reportedTimeZone()`: **synchronous and memory-only** (Usage
  reads the stored file as it starts, not waited for, so it cannot hang, throw or delay a start, a sweep or a recommend), and it answers
  only a zone a device really reported — never the computer's own zone, which `reminderTimeZone()` falls back to. It is not a read
  model (nobody outside the daemon needs it). Each plugin reads it once when it builds its facts and passes it in as a value, so the
  wording functions stay pure; Usage off or a Usage without the member is "no zone". Until the first device reports, a UTC computer with
  a Los Angeles budget says Los Angeles, as before. The Warden's app words its paced-cap times in the zone of the device showing the page.
- **Seen and left**: "until midnight UTC" in the daily-cap sentences (true, and it names its zone) and the short quota times such as
  "18:00Z" (Packs' `quota.ts`, the Warden's `foreign-pack.ts`: UTC on purpose, ferrets read them).

Other times that are not budget sentences were seen and not changed: "switched off … until", "Auto-revive is paused until", "waiting until".

This changes only the words. WHEN a day or a week begins and ends is decided from the budget's `timeZone` alone and no device report
ever moves it (the next section's last paragraph).

## The file

```yaml
# config/usage.yaml
budgets:
  claude-office:
    daily: { trigger: 40, hard: 60 } # dollars; either level may be left out
    weekly: { trigger: 150, hard: 200 } # either period may be left out
timeZone: America/Los_Angeles # IANA; absent: the host's own zone
```

`fy config check` refuses a period with neither level, a hard limit below its trigger, an amount that is not
positive, and a zone `Intl` does not know. **Limits live in one place: this file.** A `budget` key in a login's own file (`config/logins/<id>.yaml`) is still allowed by
its schema, but nothing measures it: the meter reads `usage.yaml` only. So a save that puts or changes one is **refused**, at every door
that writes for somebody (a ferret's config tool, `fy config`, Settings › Files, the Logins and Runtimes routes), by one rule in the
kernel's config service (a def's `refuses`); the sentence names the login and the exact lines to write here. A login file that
**already** has one keeps loading and everything else in it is in effect; `fy config check` and Settings show one warning, "This limit is
not in effect", with the same lines and the fix (write it here, then take `budget` out of the login file). Taking it out, or leaving it
untouched in a save, is accepted and loosens nothing, so it never waits for the owner. A login that arrives by a copy from another computer or by the import of this machine's own setup comes without limits (a copied login travels as a descriptor of harness, label and email, and the import writes only the environment), so no copy is ever refused for one. A budget can sit on any login. On a subscription login (Claude
Max, Codex plans) the amount is what the same requests would cost at API prices, so it works as a usage
throttle rather than a bill.

The app reports its device's IANA zone only while the owner is using that device: the page visible and focused, or
a user input — never on a background reconnect, so an idle laptop in another zone cannot move it. The zone is a
reported fact, not a setting: Usage keeps it in its own runtime state (`state/usage/reminder-zone.json`), never in
`config/usage.yaml`, so a report cannot touch a budget key, a held edit or a file the owner is mid-edit on. It
schedules reminders such as the evening sign-in ask; no budget reads it. The normal `fleet.use` grant and machine
unlock apply, without an extra step-up, and a limited (`fleet.use`-only) device may report. A member, ferret or
connector cannot report an owner zone.

The budget's `timeZone` is separate and remains where the owner approved it. Travel never moves a budget's
daily or weekly boundaries or lifts a spend hold. A change to the budget zone requires owner confirmation.

### From a terminal

```text
fy login budget <id>                                   # show it
fy login budget <id> [--daily-trigger N] [--daily-hard N] [--weekly-trigger N] [--weekly-hard N]
fy login budget <id> --daily-hard off                  # remove one level
fy login budget <id> --clear                           # remove the whole budget
fy login budget <id> --time-zone America/Los_Angeles   # usage.yaml timeZone
```

It sends only the login's entry (and, as its own second call, the `timeZone`) to `PATCH /v1/usage/budget`, made from the
budget IN EFFECT, so every other key, every comment and every other login's waiting change are left as they are. It
follows the file's rules below exactly, and says when an edit is held, what still waits and what it replaced. The Budgets
form in the app does the same: its fields are what is in effect, and a waiting value stands beside the field.
`--dry-run` and `--json` work as usual; `--json` always carries `outcome`, `waiting`, `replaced` and `problem`, also
when a call failed. Exit 0 when what was asked IS in effect (a problem elsewhere in the file is said first and does not fail
it); 1 when it is held or a call failed.

**Run by a ferret**, the same verb reads `GET /v1/usage/budgets` through the schemas (the owner's view, else the ferret's
`{budgets:[{login, paused}]}`, which carries no limit and no etag). Any change (`--clear`, a level, `--time-zone`, also with
`--dry-run`) sends nothing and says "Only the owner can change a budget. Nothing was changed." with one way on (exit 1). A plain
read says only paused or not, and for a login that is not in its answer that a ferret sees only the budgeted logins its own
ferrets run on, never an amount, a limit or "no budget"; `--json` carries `login`, `seen` and (when seen) `paused`. An answer
of neither shape is a plain sentence and exit 1. The owner's output and exit codes are unchanged.

**"In effect" is what the kernel says, never the meter.** `GET /v1/usage/budgets` answers `limits` (and `timeZone`, `publicFeed`)
from the version of `usage.yaml` in effect, with the `etag` of the text on disk they were read with, and `budgets`, the METER
(spend, level, pause: the last measurement, which lags a save). A save is built on `limits`, never on the meter, and always
sends that `etag` (the route REQUIRES it: a save without one is a 400): a stale one is a 409 and nothing is written, and the edit's `from` (what it began from) must still be what is in effect, so a limit someone just lowered does not go back up through
a stale copy. **One case is left open:** a confirm puts a waiting text into effect without changing it, so the etag does not move, and a save of a login that started in that same instant sends the login's whole entry, so a value the person did not touch can land over what the confirm just lowered. The save's answer and the next frame show what is in effect (`docs/config-files.md`, "A confirm does not move the etag"). After a 409 `fy` reads again once and applies only the fields the person named to the new values (a second
409 is said, nothing saved); the form keeps what was typed, shows the new values and waits for Save again.

### Who may change it

Lowering or adding a limit **tightens** spending and applies at once. Raising a limit, removing one,
removing a period or the whole `budget` of `usage.yaml` (a `budget` in a login file is no limit: it loosens nothing), and **any** change to the budget's `timeZone` **loosen** it: the
edit is held and the tighter version stays in effect until the owner confirms it (`fy config confirm`, or a
passkey in the app), exactly like every other loosening
([config-files.md](config-files.md#how-a-file-is-read)). The first budget zone set, one changed and one removed
are all held: moving a reset boundary could otherwise lift an over-budget day's hold. A device report writes
no config file at all and cannot do that.

A budget can also be taken away without touching `budget:`, so this is held as a removal too:

- **moving a runtime off a login** (any login: the file judge cannot see which logins have limits, so it fails closed) — its
  `credential` re-pointed, or its file deleted. A budget counts the spend of the runtimes on its login and stops their ferrets, so a
  runtime that leaves takes its week of spend and its running ferrets out of the budget's reach.

**Deleting a login's file** waits for the owner as well, every time: the file judge cannot see whether `usage.yaml` names a limit for
it. The limit itself stays in `usage.yaml` attached to that id (the meter goes by the stored id), and applies to a login made again with
the same id.

The owner's own reviewed changes (`fy login rm`, `fy runtime rm`, a runtime's login changed in the app) are
acknowledged as they are applied and are not asked about again.

**What this holds against, honestly.** An edit to the files — by hand, by `fy config write`, by `fy login
budget` or by the `config.*` tools — that loosens a budget waits for the owner, so a confused or
prompt-injected agent editing configuration cannot raise, remove or sidestep one. It is the same
**honest-client limit** as the secret store's ([secrets.md](secrets.md#what-this-does-not-protect-against)):
every ferret runs as the owner's user with this host's admin token, and the daemon tells a ferret from the
owner's shell only by what `fy` sends. So an agent can still run the owner's own reviewed changes — `fy login
rm` on loopback, which is acknowledged like the owner's — or send raw HTTP that looks like the owner, or edit
the accepted record on disk. A budget is a guard against accidents and runaway spend, not against an agent set
on removing it. The real fix is per-agent credentials (&F259), which would let the daemon refuse a ferret the
owner's changes outright.

## What is counted

**One count, everywhere.** The spend meter adds up the cost cells Context's fold already keeps for every ferret (one cell per
15 minutes, login and model, with the requests that had no price), read by the same background reader as the Context view
and the live cost. So a budget, Context and the live cost show **one number**, and a request is counted by the one rule that
counts it everywhere: once per request (Claude repeats a request's usage on every line it writes for it; Codex states many
requests inside one turn), priced at the rate in force when it ran, cache writes in both lifetimes included. A request is
booked to the day it was **made**: a ferret that runs past midnight counts against each day. A ferret that moved to another
login counts on each, by the login each request ran on. Running ferrets and finished ones count alike.

**Money once counted never falls inside the period.** The meter keeps its own cells for each ferret and takes a new cell over
only when it holds at least as many requests as the one kept. So a re-read from the start, a full fold cache, a new
conversation in the same ferret, an archived ferret or a transcript someone cut or shortened lowers nothing, and a corrected
request (the same count at another price) is taken over. A ferret that leaves the list (archived, gone) keeps its cells until
they are older than the week. **After a restart the meter holds nothing and the past is read again** (the archived ferrets of
this week too, newest archived first), so a transcript that was cut meanwhile is then gone; keeping the cells on disk is a
later change.

**Every tool is counted, whether or not it keeps a transcript.** Claude Code and Codex keep a transcript Conversation reads. OpenCode,
Copilot, Kiro, dsh and the Ferretry harness keep none that Conversation can read; each reports what it spent through its own
usage report (Ferrets' `turnUsage`), and that report is read as one page of requests by the SAME fold, so these tools are
counted by the same rule, in the same 15-minute cells, and priced from the same list. Three things are done for the report, each
said where it applies: OpenCode names a model `provider/model`, so the provider is taken off **only** when the whole name is not
in the price list and the rest is (a near name is never guessed); the ACP tools (Kiro, dsh, the Ferretry harness) name no model
at all, so the model the ferret was selected with stands in (Ferrets keeps no history of a model change, so a ferret that
switched mid-way prices its earlier requests on the later model); and a cache write that comes with no split by lifetime is priced
as the 5-minute one, the cheaper, so the amount is a floor ("at least"). A model name the price list does not hold stays unpriced and is said (Copilot, for one, may spell a model with a dot,
`claude-sonnet-5.5`, where the list holds `claude-sonnet-5-5`); to give such a spelling its price, add it to that model's
`aliases` in the price list (Settings › Pricing), and every request of that spelling is priced from then on. A tool whose report is missing, empty or unreadable
(Antigravity reports no usage at all) is **unreadable**: its login is "at least", never a clean $0, and nothing it spent is
counted. A report is always the whole list of requests, so a report that changed anywhere but its end (a request that finished
late, one that is still growing) is counted again from the start, never twice and never half. A ferret's report is read once a
minute at most, by every reader together, and read again at once when the ferret changes state.

**Read to its end is not the same as exact.** A finished ferret whose figures are a floor for good (a cache write with no split, a
record that could not be read) is read to its end once after its stop and then not asked for again; the login goes on saying "at
least" for as long as a figure is not exact.

**Which ferrets are read.** Once a minute the meter asks the reader about each ferret whose login history holds a budgeted
login, and asks it to read the ones it lacks. A ferret whose history cannot be read is read too, and every budgeted login is
then partial. A stopped ferret is counted **whole only on a read that began after it stopped** (a read made while it ran may
miss its last minutes); until then it is partial and asked for again, and once it has been read whole and has not changed since
it is not asked for again. If a login's history is corrected after a first read (the same requests ran on another login), the
requests are counted on the corrected login only.

**When it is not sure, it says so, and says the hard limit can act late.** A login's amount is **partial** (a floor, "at
least", never quietly whole) when a ferret that ever ran on it has not been read yet or could not be, was read only in part,
lost cells to the fold's cell cap before the meter held them (after a restart), holds requests whose login could not be
read, has a login history that cannot be read, when the archived ferrets of this week are still being read, or when the
period reaches back past the seven days a fold remembers (a daylight-saving week is 169 hours), or when a ferret holds a cell
dated in the future (a clock that is wrong can make the fold forget the week before it). A request with **no price**
counts as unpriced, never as $0, and the amount is then a floor too. A floor is below the truth, so **the hard limit can act
late**: a partial amount that is already past a limit still acts, but one that is not may be past it. Everywhere a floor is
shown it is said as one: the budget page ("At least $X", and "Some older use is not counted, so the hard limit can act
late"), `fy login check`, the owner's notice, and the line that says why a pack start was refused. The budget view carries
the count of unpriced requests and of all requests; when **most** have no price it says "cannot be judged: N of M requests
have no price". The reason a stop gives the ferret (and so its lead, and the cause record every ferret can read) names the
login and its limit, never the amount; the owner's notice keeps the amount.

**How late.** Healthy, a hard limit acts within two checks (about two minutes) of the request that crossed it, plus the
request in flight: each check judges what the check before it asked to be read. A busy reader can take longer (up to about
100 minutes when 2,000 ferrets are queued); the amount is then partial and says so.

**What it does not count, declared:**

- **Sub-agents are not counted yet.** A sub-agent's own transcript is not read; it was 3 to 7 percent of the cost in a sample
  of real conversations. The budget page says so.
- **Other machines.** Each daemon meters and enforces only its own ferrets. The same login used on three machines can
  spend up to three times its budget. The app says so on every budget ("Spent on <machine>").
- Usage of the same credential outside Ferretry.
- A request whose model has no price (see above). Add the price to the catalog to have it counted. **A new price counts from
  then on; requests already read keep the price they were read with until the daemon restarts.**
- Overshoot: a check runs once a minute, and a turn in flight finishes its current request before the interrupt lands.
  The hard limit can be passed by that much.
- A very busy ferret keeps 1,024 cost cells (15 minutes x login x model) in the fold; past that the OLDEST go. While the
  daemon runs the meter already holds them, so nothing is lost; after a restart the period reads partial.

## Enforcement

| What                                              | Past the trigger                                                     | Past the hard limit                                                         |
| ------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `fy new`, `fy start`, resume, revive, auto-resume | Refused: the login is published unavailable, with the reason         | Same                                                                        |
| `fy recommend`, Pack routing                      | Skipped; a Pack start that names it is refused with `over_budget`    | Same                                                                        |
| Warden autoMigrate, `fy recommend`                | Skip it                                                              | Same                                                                        |
| Ferrets already running on it                     | Keep running                                                         | Interrupted, then stopped with their turn saved                             |
| The owner                                         | Sees the state on the login (app, `fy login check`)                  | One notification with a ping, naming the ferrets stopped                    |
| The leads of the ferrets stopped                  | Nothing                                                              | One line per lead per login per period; none for a ferret with no live lead |
| The reset                                         | The next check (within a minute) publishes the login available again | Same; stopped ferrets stay stopped until someone resumes or moves them      |

A login held by its budget uses the same "published unavailable, with a reason" path as a `disabled` one
([disabling.md](disabling.md)), so every launch path honours it without a check of its own. The published
reason names the limit and the reset, never the running amount, so a fleet is republished only when a login's
standing changes.

**What the owner is told, once.** The hard-limit notice is ONE Asks notice (raised once per login per period per hard limit under the
key `budget:<login>:<period>:<reset>:h<limit in cents>`, so a restart or a second tick never raises it again, and a second,
different limit reached in the same period is a new notice) with a ping. It names the login,
what it spent against which limit, the ferrets stopped, when the period resets (in the budget's time zone) and the ways on:
start the same work on another login, wait for the reset and `fy resume <id>`, or raise the limit with
`fy login budget <id> --daily-hard <amount>` (or `--weekly-hard`; a raise waits for the owner's confirmation).

**The notice closes itself.** Every tick Usage reads its own open limit notices and closes (as withdrawn, telling nobody) each one
whose limit no longer holds: that login is no longer past THAT hard limit for THAT period because the limit was raised and is in
effect, was removed, the period reset, or the login has no budget any more. Passing the new limits' trigger does not keep it open.
Nothing is closed on missing data: a login not measured completely (a ferret not read, a pause restored after a restart, no read yet),
a configuration that cannot be read, or Asks being off leaves the notice as it is, and an item the owner answered or dismissed is never
touched. A raise that still waits for the owner's confirmation changes nothing here. Told keys written before the limit was part of
the key (`login|period|start`) are not carried over (the owner is told once more at an update, at worst, and the file is never reset), so an old key never hides a later, different limit; an open item of an earlier build (no amount in its key) closes as soon as the item of this build stands for the same period. A usage.yaml that is not in effect (no file) closes nothing, and one that is broken with no version ever accepted skips the tick (the budget keeps what it holds).
Known limit: raising a limit and then going back to the earlier one in the same period does not tell the earlier hit again.

**What each lead is told, once.** The Warden hears `usage.budget-reached` and tells every stopped ferret's live autonomous
lead ONE line per lead per login per period per hard limit, naming that lead's stopped ferrets, the limit and the reset (the Warden's
lead-telling, deduplicated and kept across a restart). A ferret with no live lead (a top-level ferret, an interactive lead, a
lead that has finished) is skipped: the owner already has the notice above, and no second owner notice is raised for it.

**What the stop says.** Each ferret is stopped with the reason `login spend limit: "<login>" is past its hard limit of $B this
day|week on this machine`, so its cause record (`fy status <ferret>`) names the cap and not "stopped by client"
([ferret-causes.md](ferret-causes.md)). It carries **no amount spent**: every ferret can read the cause record. One pair of functions
builds and reads it back (`budgetStopReason`, `parseBudgetStopReason`), so the page and the daemon cannot disagree about it.

**What the stopped ferret's page says.** The ferret's chat page says why, in two places that each read only what their plugin owns:

- the **Warden's chip** says who stopped it: "Stopped by a spend limit" when Usage did, and for any other plugin its name and the
  reason it gave ("Stopped by projects: its folder was removed"), never a bare name;
- **Usage's own panel** (`ferret.toolbar:budget-stop`) reads the cause record and `GET /v1/usage/budgets` and says the login, the
  limit (daily or weekly, in dollars), what was spent (a floor is "at least") and when the hold ends, in the device's zone:
  "bud hit its daily spend limit of $0.10. Spent $0.12 today. Held until Wed 4:00 PM PST."
  **Whether the login is held is the daemon's own `pause` on the login's row**, not the level of the period that stopped the ferret:
  a day that reset can leave the weekly limit holding it ("bud hit its daily spend limit of $0.10. Now its weekly limit of $5.00 holds it
  until Mon, Dec 28, 12:00 AM PST."), and a hold restored after a restart stands while the amount is still unmeasured (the amount is then not
  said: "… Held until Thu 8:00 AM UTC."). A row with no `pause`, or a login with no limits left, reads "bud hit its daily spend limit of
  $0.10. It no longer holds the login." and Resume simply works. In the first minute after a restart the meter has no row for a login
  that still has limits: only the first sentence is said, no claim either way. Resume stays while the login is held, and is refused
  with the same reason. Usage off, a refused read or a ferret no budget stopped: nothing is drawn, never an error. It reads both
  answers loosely (only the members it uses), so a page opened before an update still reads a newer daemon.

**Ferretry never moves a ferret at a hard limit.** The hard limit only stops. The Warden's setting "move when its login
passes its hard budget" (`budget_exceeded` in `autoMove.when`) is **not active yet**: Usage never asks the Warden to move a
ferret at a hard limit, so no surface offers it, the defaults leave it out, and `fy config check` says "not active yet" for
a `warden.yaml` that still names it (the file is read as written, never refused). The notice says the way on instead: start the
same work on another login (it names one that is not held), or wait for the reset and `fy resume <id>`, or raise the limit. A person
who wants an existing ferret on another login moves it with `fy ferret move <id> -a <runtime>`. A ferret stopped for its budget is not
a crash: the Warden does not revive it and auto-resume after a restart skips it.

The budget check runs on its **own timer**, not the Warden sweep, so it holds with the Warden switched off.

**The check never hangs.** One step a minute, and every wait inside it has a time limit on the kernel's clock, so one thing that never
answers can never hold the next minute (a second call used to join the running one, so a stuck wait stopped every later minute until a
restart). The limits are numbers with a reason: a polite stop takes at most about 12 s today (5 s of grace for the CLI to leave by itself, spent only by one that does not,
then two steps of 2 s for what is left of its tree), so a stop gets 20 s; the configuration 5 s; the measure 15 s as a whole; the publish
10 s; no new stop of a login starts after 20 s; every wait is cut to what is left of the step, which ends before 58 s whatever answers. The step runs in this order:

1. **Read the configuration.** One that is late or refuses leaves the LAST limits in force (and nothing is closed on it).
2. **Measure.** The meter limits each of its own waits (the list of ferrets, the read of the cells, 5 s each; the login histories of every ferret that
   needs one are asked BESIDE each other within ONE limit of 5 s together, so forty that hang cost 5 s, not 200). A wait that is late is NOT
   "nothing spent": what was held stays and every login is still counted on. **Before the first whole refresh after a start nothing is measured: every
   amount reads "at least" and every restored pause stays**, so a first list that is slow, or never comes, can never open a login that was stopped. A list that
   did not come marks that refresh only (the next one that answers makes every login what it was, no restart needed); a history that did not come leaves
   what was known and is asked again next time. A measure that is late as a whole is the same: **the old spend stays, but the limits, the periods and the
   clock are those of now.** A raise by the owner takes effect at once; a period that is over stops nobody on its old spend.
3. **Stop, and publish beside it.** Every login past its hard limit is stopped at the same time, each login on its own, with 4 workers per login MINUS the stops of
   that login that never ended (but never fewer than one, so a few stuck stops cannot switch the limit off for the rest), and the publish of the holds runs beside the
   stops (remember and republish are two waits of their own). A stop that is late counts as not stopped yet for this minute ("could not stop yet") and is looked at again
   next minute; a ferret the 20 s of starting stops did not reach is NOT counted as failed: it is asked next minute. A wait that ACTS is never started a second time beside one that
   still runs: a ferret is never asked to stop twice at once, a raise or a publish is never repeated beside itself, the meter never refreshes twice at once.
4. **Tell the owner, outside the step.** What the stops found is kept, and a telling pass tells one login at a time after the step has ended, each wait (the told
   record, the last session, the alternative, the raise) within its limit. The one notice goes once every ferret has been asked to stop, or after 3 minutes at the latest
   (a notice never says "could not be stopped" for a ferret that had only not been asked yet). A ferret stopped in an earlier minute before the notice went is still named.
   The raise of an item that lands after the minute gave up on it counts as told; a repeated raise that Asks refuses as "this request id was used with other words" (the words
   change every minute) means the item stands, and the Warden's event and the told record go on from there. The told record has ONE writer at a time, is never reset, and
   keeps its 14-day clean-up. A told record that does not answer is not "not told": nothing is raised until it does.
5. **Close old items**, after the telling (a new item first, then the old ones), each wait within its limit, as before.

**A read that never answers is let go.** A wait that only READS (the configuration, the list of what runs on a login, the list of ferrets, the cells, a login history, the
told record, the list and roster of open notices) is limited per call, and a read that has been out for 3 minutes is let go: its key is free, its late answer is never used,
and it is asked anew. At most 3 dead ones per key; then one try every 10 minutes; the count goes back to zero with the first answer. Every hang is said once in the daemon
log ("the wait … has had no answer for N min; it is let go and asked anew") and so is its end ("… answers again"), so a check that went blind is not silent. Without this one
read that never settles would keep its key busy for ever and the check would be blind (the spend of every login standing still, or nothing on a login ever stopped again)
until a restart.

**A read that always answers a little too late is not a read that never answers.** Under load a read may answer every time, but after its limit. For what only MEASURES (the
configuration, the list of ferrets, the read of the cells, a login history) an answer that came late is KEPT and used the next minute when the same question is late again — never one
older than 3 minutes, and never over a newer one (amounts only grow within a period; the limits, the periods and the clock are still those of now). The list of what runs on one login
is never taken from an old answer (a ferret may have moved to another login): it gets 15 s instead, which is free inside the minute because it holds only its own login. The
third late answer in a row of one key is said in the log once, for EVERY wait (the list of one login too: there it says that nothing of it is used). The two reads of the telling
(the told record and the last session of a login) keep a late answer as well: only this process writes the told record, so a late answer of it is safe, and without it an owner would never
be told while those reads are slow. A history used from a kept answer is asked again next minute (the ferret may have moved since). A late answer, and a read that refuses, both end the
count of let-go reads of a key: it is asked every minute again, not once in ten. Without this a check that is always a second too slow would never see a spend and nobody would be stopped.

What is left running after a step (a late stop, a late raise) holds nothing: the daemon's shutdown does not wait for it. Declared: a stop that never ends keeps its ferret out of
later stops and takes one of the 4 workers of its login until it does (never the last one); a raise that never answers keeps the owner from being told until a restart (the
stops go on, and no second raise is made beside it).

A check whose configuration cannot be read in time keeps the last limits; one whose sessions or prices cannot be read leaves the last standing
and holds, rather than reading as nothing spent and lifting every hold.
Which (login, period) the owner was told about is kept in `<FY_HOME>/state/budget-told.json`, so a restart
never sends a notice twice, and the daemon also remembers them itself, so a record it cannot write does not
turn one notice into one a minute. The holds last published are kept in `<FY_HOME>/state/budget-holds.json` and read
back at boot, so a fleet published before the first count of the week finishes cannot hand a held login back.

## Where to see it

- `fy login ls` and `fy login check <id>` print each budget: spent today and this week on this machine
  against the limits, the zone, any unpriced requests, and what holds the login and until when.
- The app's Settings › Machines › Sign-ins shows the same, with an editor — on a machine that keeps budgets
  (its `/v1/health` lists `login.budget.1`). A machine older than budgets refuses `budget` and `timeZone` as
  unknown keys, so there the app offers no editor and says the machine needs `fy update`.
- `GET /v1/fleet/credentials`: each login's `budget` (`FleetCredentialBudgetSchema`).

## Code

- `packages/fleet/src/lib/account/budget.ts`: the schema, the period arithmetic (DST-safe, `Intl`), levels and
  holds. Pure.
- `packages/fleet/src/lib/config-files/kinds.ts` `loginLoosening`, `runtimeLoosening`: what a budget edit loosens
  (applied by `evaluate.ts`, a deletion included, and by the daemon's checked write).
- `packages/daemon/src/lib/budget/`: the meter (`meter.ts`, `spend-fold.ts`), the standing (`state.ts`), the
  service with its tick (`service.ts`) and the notice (`notice.ts`).
- `packages/daemon/src/adapters/budget/ports.ts`: sessions from storage, the told record.

When a raise waits for a login and nothing is typed there is nothing to save, so the form offers `Keep $300` (the limits in effect, sent as the person's own word, which takes the waiting change out of the file); with something typed, `Saving replaces it` stays. A read that a newer read overtook answers what the newest one says, so "Now in effect" is never an old value after a failed newer read; `fy login budget --json` names no `budget` (null) after a 409 whose read again failed.
