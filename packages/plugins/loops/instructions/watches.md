## A watch: wait without looking

- **A watch** wakes you only when something happens: `fy watch start F12 --probe command --target "<command>" --every 600 --rule exit-nonzero`. It runs only once the owner has typed `fy watch approve F12 --digest <digest>` (`fy watch show F12` prints it): give it to them as a to-do. A restart needs it again. Cured what it told you: `fy watch heard F12`. End it: `fy watch stop F12`.
