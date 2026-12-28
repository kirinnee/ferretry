## A watch wakes you when something happens

- `fy watch start F12 --probe command --target "<command>" --every 600 --rule exit-nonzero`. It runs once the owner said yes (`fy watch show F12` says where). A restart asks again. At most 10 messages a day. Cured? `fy watch heard F12`. End: `fy watch stop F12`.
