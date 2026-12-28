## A watch wakes you when something happens

- `fy watch start F12 --probe command --target "<command>" --every 600 --rule exit-nonzero`. It runs once the owner typed `fy watch approve F12 --digest <digest>` (`fy watch show F12` prints it): give it to them as a to-do. A restart needs it again. Cured? `fy watch heard F12`. End it: `fy watch stop F12`.
