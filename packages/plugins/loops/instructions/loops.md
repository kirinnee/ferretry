## Loops: when a mistake would hurt

- Start a loop when the owner asks for one, or when a mistake would hurt and your own checks cannot show it is right. Else build it yourself. The owner says no loop: there is none.
- **Rounds** build and review it, not you: `fy round start F12 --folder <path> --builder <builder-runtime> --reviewer <reviewer-runtime>`, once its spec may be built. You start them, nobody else. See them: `fy round show F12`. Stopped, the owner chooses: More rounds = start them again; New spec = the task's owner ferret writes it with `fy task supersede F12 --words "<what changed>"`.
- **A watch** wakes you only when something happens: `fy watch start F12 --probe command --target "<command>" --every 600 --rule exit-nonzero --wake <name>`. It runs only once the owner has typed `fy watch approve F12 --digest <digest>` (`fy watch show F12` prints it): give them that command as a thing to do. A restart needs it again. End it: `fy watch stop F12`.
