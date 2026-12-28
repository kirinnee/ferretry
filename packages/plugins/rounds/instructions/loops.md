## Loops: when a mistake would hurt

- Start a loop when the owner asks for one, or when a mistake would hurt and your own checks cannot show it is right. The owner says no loop: there is none. A loop starts when somebody starts one: `fy round start` below is all it takes, and the triage asks nothing about it.
- **Rounds** build and review it, not you: `fy round start F12 --folder <path> --builder <builder-runtime> --reviewer <reviewer-runtime>`, once its spec may be built. See them: `fy round show F12`. Stopped, the owner chooses: More rounds = start them again; New spec = the task's owner ferret writes it with `fy task supersede F12 --words "<what changed>"`.
