## Loops

- Start a loop when the owner asks for one, or when a mistake would hurt and the plan's checks cannot show it is right. Else build it yourself. The owner says no loop: there is none.
- Each round a fresh ferret builds the whole piece again, and others review it.
- It needs a task with an approved plan. Tiny: `--plan <file>` at the start instead; else the refusal prints its form. Only you start it: `fy round start F12 --folder <path> --builder <builder-runtime> --reviewer <reviewer-runtime>`, the reviewer from another maker; meanwhile build nothing. See it: `fy round show F12`. End it: `fy round stop F12`.
- Passed: take the local branch `loop/F12`, then push once. Stopped, the owner chooses; a message tells you what comes next.
- **A watch** wakes you when something happens: `fy watch start F12 --probe command --target "<command>" --every 600 --rule exit-nonzero --wake <name>`. It runs once the owner has typed `fy watch approve F12 --digest <digest>` (`fy watch show F12` prints it): give them that command. A restart needs it again. End it: `fy watch stop F12`.
