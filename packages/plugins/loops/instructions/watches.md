## A watch wakes you when something happens

- `fy watch start F12 --probe command --target "<command>" --every 600 --rule exit-nonzero`. It begins at once when you may run commands unasked, the task is yours, it ends within 30 days and you hold fewer than 5 such watches; otherwise it waits for the owner's yes once (`fy watch show F12` says where). Your check runs without a credential: `fy` inside it sends nothing. A restart asks again. At most 10 messages a day for you, over all your watches. Cured? `fy watch heard F12`. End: `fy watch stop F12`.
