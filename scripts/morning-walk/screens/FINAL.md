# The final walk (screens half): one sha, three lanes

Claude is a STAND-IN in every picture. Preview build (the owner's test build): port 7457, so ONE run per server.
`<sha>` = the product sha; put `scripts/morning-walk/` of `test/morning-walk-screens` on top of it first
(`/tmp/claude-1000/s/360778821078/scratchpad/overlay.sh <sha> <new-throwaway-branch>` prints the sha to run; never reuse a branch name).

Lane A (about 25 min): first page + runtimes at 390 and 1280, Pack graph + list, Insights, the chat in Paint dark
`bun scripts/morning-walk/screens.ts --final --only S20,S5,S1D,S6`

Lane B (about 20 min): S7 file, S8 click, S11 settings, S18 one streamed answer, S14 marks
`bun scripts/morning-walk/screens.ts --final --only S7,S8,S11,S18,S14`

Lane C (about 15 min): the NO GO points: S27 (owner message inside one delivery, before/after reload, 390 + 1280)
and S21 (first page at 1280, 60 opens, reload and reopen, one go; red = any error page or first page later than 5 s)
`MW_S21=desk MW_S21_N=60 bun scripts/morning-walk/screens.ts --final --only S27,S21`

Human pace (one open every 20 s, 15 opens, second tab beside): `MW_S21=human bun scripts/morning-walk/screens.ts --only S21`.

Remote form (a server is picked with `FY_REMOTE_ON=0..3`, wait for a free 7457 first):
`FY_REMOTE_NOCACHE=1 FY_REMOTE_ON=<n> /tmp/claude-1000/heavy/remote.sh <label> <overlay sha> bash -c 'for i in $(seq 1 60); do if ss -ltn | grep -q ":7457 "; then sleep 10; else break; fi; done; MW_OUT=/home/kirin/mw-out/<name> bun scripts/morning-walk/screens.ts <lane args>'`

Results: `/home/kirin/mw-out/<name>/results.json` (`.[] | {id, verdict, notes}`), pictures in `.../pictures/`, the run log `.../driver.log`
(live lines "S21 open <n> ...", "picture <file>"). Pull a picture: `GLOB='<pattern>.jpg' bun /tmp/claude-1000/wip/mw-pull.ts <instance> <server pictures dir> <local dir>`.
