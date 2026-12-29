## A watch wakes you when something happens

- `fy watch start F12 --probe command --target "<command>" --every 600 --rule exit-nonzero`. It begins at once if you may run commands unasked, the task is yours and it ends in 30 days (5 at most); else it waits for the owner's yes. At most 10 messages a day. Cured? `fy watch heard F12`. End: `fy watch stop F12`.
