# PR K screenshots: built-in Ferretry row on the AI-tools page

Not for merge. Report: [report.md](report.md) (728 looks: 17 styles x default palette x light/dark x 390/768/1440/1860 x 5 states, plus every palette on studio; 0 failures, 0 warnings).

Scenes:

- **none**: no other tool installed, the harness reports found. The Ferretry row is shown and ticked.
- **mixed**: Claude Code and Codex installed. The Ferretry row is shown, unticked.
- **stub** (new in fix round 1): no other tool installed and the Ferretry harness reports `found: false` ("not built yet"). **No built-in row, nothing ticked, Next held** as on base.

## Contact sheet: every style, 390 dark and 1440 light

| style       | none 390 dark                      | none 1440 light                      | mixed 390 dark                      | mixed 1440 light                      | stub 390 dark                      | stub 1440 light                      |
| ----------- | ---------------------------------- | ------------------------------------ | ----------------------------------- | ------------------------------------- | ---------------------------------- | ------------------------------------ |
| accessible  | ![](none-accessible-390-dark.png)  | ![](none-accessible-1440-light.png)  | ![](mixed-accessible-390-dark.png)  | ![](mixed-accessible-1440-light.png)  | ![](stub-accessible-390-dark.png)  | ![](stub-accessible-1440-light.png)  |
| antiposh    | ![](none-antiposh-390-dark.png)    | ![](none-antiposh-1440-light.png)    | ![](mixed-antiposh-390-dark.png)    | ![](mixed-antiposh-1440-light.png)    | ![](stub-antiposh-390-dark.png)    | ![](stub-antiposh-1440-light.png)    |
| briefing    | ![](none-briefing-390-dark.png)    | ![](none-briefing-1440-light.png)    | ![](mixed-briefing-390-dark.png)    | ![](mixed-briefing-1440-light.png)    | ![](stub-briefing-390-dark.png)    | ![](stub-briefing-1440-light.png)    |
| exaggerated | ![](none-exaggerated-390-dark.png) | ![](none-exaggerated-1440-light.png) | ![](mixed-exaggerated-390-dark.png) | ![](mixed-exaggerated-1440-light.png) | ![](stub-exaggerated-390-dark.png) | ![](stub-exaggerated-1440-light.png) |
| geist       | ![](none-geist-390-dark.png)       | ![](none-geist-1440-light.png)       | ![](mixed-geist-390-dark.png)       | ![](mixed-geist-1440-light.png)       | ![](stub-geist-390-dark.png)       | ![](stub-geist-1440-light.png)       |
| genz        | ![](none-genz-390-dark.png)        | ![](none-genz-1440-light.png)        | ![](mixed-genz-390-dark.png)        | ![](mixed-genz-1440-light.png)        | ![](stub-genz-390-dark.png)        | ![](stub-genz-1440-light.png)        |
| glass       | ![](none-glass-390-dark.png)       | ![](none-glass-1440-light.png)       | ![](mixed-glass-390-dark.png)       | ![](mixed-glass-1440-light.png)       | ![](stub-glass-390-dark.png)       | ![](stub-glass-1440-light.png)       |
| hud         | ![](none-hud-390-dark.png)         | ![](none-hud-1440-light.png)         | ![](mixed-hud-390-dark.png)         | ![](mixed-hud-1440-light.png)         | ![](stub-hud-390-dark.png)         | ![](stub-hud-1440-light.png)         |
| lucid       | ![](none-lucid-390-dark.png)       | ![](none-lucid-1440-light.png)       | ![](mixed-lucid-390-dark.png)       | ![](mixed-lucid-1440-light.png)       | ![](stub-lucid-390-dark.png)       | ![](stub-lucid-1440-light.png)       |
| mission     | ![](none-mission-390-dark.png)     | ![](none-mission-1440-light.png)     | ![](mixed-mission-390-dark.png)     | ![](mixed-mission-1440-light.png)     | ![](stub-mission-390-dark.png)     | ![](stub-mission-1440-light.png)     |
| neo         | ![](none-neo-390-dark.png)         | ![](none-neo-1440-light.png)         | ![](mixed-neo-390-dark.png)         | ![](mixed-neo-1440-light.png)         | ![](stub-neo-390-dark.png)         | ![](stub-neo-1440-light.png)         |
| neumorphism | ![](none-neumorphism-390-dark.png) | ![](none-neumorphism-1440-light.png) | ![](mixed-neumorphism-390-dark.png) | ![](mixed-neumorphism-1440-light.png) | ![](stub-neumorphism-390-dark.png) | ![](stub-neumorphism-1440-light.png) |
| pixel       | ![](none-pixel-390-dark.png)       | ![](none-pixel-1440-light.png)       | ![](mixed-pixel-390-dark.png)       | ![](mixed-pixel-1440-light.png)       | ![](stub-pixel-390-dark.png)       | ![](stub-pixel-1440-light.png)       |
| raw         | ![](none-raw-390-dark.png)         | ![](none-raw-1440-light.png)         | ![](mixed-raw-390-dark.png)         | ![](mixed-raw-1440-light.png)         | ![](stub-raw-390-dark.png)         | ![](stub-raw-1440-light.png)         |
| retro       | ![](none-retro-390-dark.png)       | ![](none-retro-1440-light.png)       | ![](mixed-retro-390-dark.png)       | ![](mixed-retro-1440-light.png)       | ![](stub-retro-390-dark.png)       | ![](stub-retro-1440-light.png)       |
| studio      | ![](none-studio-390-dark.png)      | ![](none-studio-1440-light.png)      | ![](mixed-studio-390-dark.png)      | ![](mixed-studio-1440-light.png)      | ![](stub-studio-390-dark.png)      | ![](stub-studio-1440-light.png)      |
| swiss       | ![](none-swiss-390-dark.png)       | ![](none-swiss-1440-light.png)       | ![](mixed-swiss-390-dark.png)       | ![](mixed-swiss-1440-light.png)       | ![](stub-swiss-390-dark.png)       | ![](stub-swiss-1440-light.png)       |

## Studio at every width (stub)

- [stub 390 light](stub-studio-390-light.png?raw=true)
- [stub 390 dark](stub-studio-390-dark.png?raw=true)
- [stub 768 light](stub-studio-768-light.png?raw=true)
- [stub 768 dark](stub-studio-768-dark.png?raw=true)
- [stub 1440 light](stub-studio-1440-light.png?raw=true)
- [stub 1440 dark](stub-studio-1440-dark.png?raw=true)
- [stub 1860 light](stub-studio-1860-light.png?raw=true)
- [stub 1860 dark](stub-studio-1860-dark.png?raw=true)
