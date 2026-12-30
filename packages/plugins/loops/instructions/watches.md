## A watch wakes you when something happens

- `fy watch start F12 --probe command --target "<command>" --every 600 --rule exit-nonzero`. It starts at once, nobody is asked; your own runtime asks as for any command you type. It runs until its task ends, or `--until`. It must be your own task (or one of a ferret below you), woken to you. `fy` in your check sends nothing. 10 messages/day. Cured? `fy watch heard F12`. End: `fy watch stop F12`.
