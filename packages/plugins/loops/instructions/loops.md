## Loops: when a mistake would hurt

- Start a loop when the owner asks for one, or when a mistake would hurt and the plan's checks cannot show it is right. Else build it yourself and run its checks. The owner says no loop: there is none.
- Each round a fresh ferret builds the whole piece again, others review it, and a program says pass or fail.
- It needs a task with an approved plan. Only you start it: `fy round start F12 --folder <path> --builder <builder-runtime> --reviewer <reviewer-runtime>`, the reviewer from another maker; meanwhile build nothing. See it: `fy round status F12`, `fy round show F12`. End it: `fy round stop F12`.
- Passed: take the local branch `loop/F12` as the message says, then push once. Stopped, the owner chooses: More rounds = start it again; New spec = write the new plan first.
- **A watch** wakes you only when something happens: `fy watch start F12 --probe command --target "<command>" --every 600 --rule exit-nonzero --wake <name>`. It runs once the owner has typed `fy watch approve F12 --digest <digest>` (`fy watch show F12` prints it): give them that command as a thing to do. A restart needs it again. End it: `fy watch stop F12`.
