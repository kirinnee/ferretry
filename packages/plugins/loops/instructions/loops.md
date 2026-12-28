## Loops: when a mistake would hurt

- Start a loop when the owner asks for one, or when a mistake would hurt and your own checks cannot show it is right. The owner says no loop: there is none. The triage of a make task also says `--loop <yes|no> --loop-why "<one line>"`.
- **Rounds** build and review it, not you: `fy round start F12 --folder <path> --builder <builder-runtime> --reviewer <reviewer-runtime>`, once its spec may be built. See them: `fy round show F12`. Stopped, the owner chooses: More rounds = start them again; New spec = the task's owner ferret writes it with `fy task supersede F12 --words "<what changed>"`.
- **A watch** wakes you only when something happens: `fy watch start F12 --probe command --target "<command>" --every 600 --rule exit-nonzero --wake <name>`. It runs only once the owner has typed `fy watch approve F12 --digest <digest>` (`fy watch show F12` prints it): give it to them as a to-do. A restart needs it again. End it: `fy watch stop F12`.
