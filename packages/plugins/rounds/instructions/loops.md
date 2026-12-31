## Loops: when a mistake would hurt

- Start a loop when the owner asks for one, or when a mistake would hurt and your own checks cannot show it is right. The owner says no loop: there is none. Triage asks nothing about a loop: one starts when somebody starts it.
- **Rounds** build and review it, not you: `fy round start F12 --folder <path> --builder <builder-runtime> --reviewer <reviewer-runtime>`, once its spec may be built. See them: `fy round show F12`. It moves no task and asks nobody. Passed, you hear it: `fy task stage F12 built`. Stopped, you hear why and decide: more rounds, a new plan, or drop it.
