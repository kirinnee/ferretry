# Loops: what stops when a loop ends

A task's rounds end in one of four ways: **passed**, **completed** (somebody moved the task on), **stopped** or **tripped**. Every one of them stops the ferrets of that run too. This page owns that rule. The code is `packages/plugins/loops/daemon/lib/rounds/run-family.ts`.

## Who stops

The run's **family**: its role ferrets of all rounds (builder, fixer, reviewers, verifiers, design reviewer) and everybody started below them, a helper's helper too. The lead and what the lead started itself are not family.

The stop is polite. The folder, the branch and files not saved yet stay.

## Who is left alone

- A ferret a person started, or that the owner started or resumed last, whenever that was.
- A ferret that somebody outside the family started again **after** the end. For a lead that is `fy resume <name>`: a message alone does not start a stopped ferret, only the owner's own does. What such a ferret starts then stays with it. When the daemon, a reboot or the Warden bring a ferret back later, the start before that decides.
- A member that leads another run which goes on, or which ended later, with everybody below it. That run answers for them, and a lead that was just told how its own run ended can still finish: merge, or tell the owner.
- A helper whose start and stop record cannot be read. The daemon log says so once. The others still stop. (A role ferret in that state is still stopped within a minute of the end.)

## How

1. The end is written first, in one transaction with what is told: a short message to the lead with who stops, and a note on the task with every name and folder. Both are said once.
2. Then the ferrets are stopped, side by side. One that is slow or fails holds back neither the end nor the others. `fy round stop` waits for them, 15 seconds at most.
3. Every look of the rounds (15 seconds) looks again at the runs that ended in the last 24 hours. So a failed stop, a restart of the daemon and a new run of the same task are all caught. Nothing extra is stored for it. The daemon log names whom a look stopped.

Right before a stop, who started the ferret last is read once more, in that ferret's own queue. If the lead or the owner started it meanwhile, it is not stopped.

## Known limits

- **A helper you only write to is stopped too.** Typing to a ferret that is already running leaves no record, so the rule cannot see that you work with it. Its work is kept, and your next message starts it for good.
- A helper started after the lead's line was written is stopped, but the line does not name it.
- A member that led another run which ended later stays when that run ends too. Its lead sees it in its own list of helpers.
- A run that ended while the daemon was off for more than 24 hours is not looked at any more.
