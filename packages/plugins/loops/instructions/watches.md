## A watch wakes you when something happens

- `fy watch start F12 --probe command --target "<command>" --every 600 --rule exit-nonzero`. It begins at once when you run commands unasked, the task is yours and it ends in 30 days; else the owner's yes, and a restart asks again. `fy` in your check sends nothing. 10 messages/day. Cured? `fy watch heard F12`. End: `fy watch stop F12`.
