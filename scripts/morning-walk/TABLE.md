# fy commands run inside a real ferret (real fyd, throwaway home, stand-in claude, lead + helper), 8:35 PM Pacific Dec 22

Rig limit: the stand-in pane gets FY_URL/FY_HOME from the rig (the test daemon is not on a default port). Board/agenda/packs/lessons plugins were NOT switched on (default install only).
fix = 65979c4bbc (ferretry-test-2), base = 2c0dedca7de3 (ferretry-test-2). Scripts: run-inside.sh, drive.ts here. Raw: server /tmp/ct/out-fix, /tmp/ct/out-base (test-2).
| command | said by | lead fix | helper fix | base (red check) | verdict |
|---|---|---|---|---|---|
| fy status --subtree | fixed-layer pack text | ok "0 descendants" / "1 descendant" | ok | rc2 "name the ferret whose descendants to show" (RED, as wanted) | works on fix |
| fy status <me> / fy ps / fy queue <me> / fy recommend | fixed-layer, notes | ok | ok | ok | works |
| fy signal working / waiting | fixed-layer | ok | not reached (helper ended early) | rc2 "no ferret named" (RED) | works on fix |
| fy signal help "msg" | fixed-layer | ok BUT in mode auto it ends the ferret (protocol violation) | - | rc2 RED | works; misleading: any later command is "unauthorized" |
| fy signal done "msg" | fixed-layer | "unauthorized" - ran AFTER signal help ended the lead, so not a proof either way | not reached | rc2 RED | NOT PROVEN on fix: rerun with done alone |
| fy config path / guide / check | fixed-layer | ok | ok | ok | works |
| fy secret ls | notes | ok | ok | ok | works (fy secret run does not exist; no text names it, only secret set) |
| fy search <text> / fy render guide svg / fy render check <file|-> | fixed-layer | ok (check needs a file) | search "unauthorized" after helper ended | ok | works |
| fy lesson suggest "<rule>" --scope repo | fixed-layer | ok "Filed a new Repo lesson" | - | ok | works |
| fy notify "msg" | fixed-layer | ok | - | ok | works |
| fy agenda add --title "t" "<ask>" | fixed-layer:366 | (my row left out the ask: "say what you need as words") | - | same | works as worded (my row was wrong) |
| fy agenda done <id> | fixed-layer | not run (no item made) | - | - | not proven |
| fy board status / task show/note/claim/link (plugin OFF) | fixed-layer | rc69 "Board is off until you turn Work on: `fy plugin on board` ..." | same | same | clear words; plugin ON not run |
| fy new --runtime R --name N "brief" / fy new --auto "brief" | pack text | ok, prints id | - | ok | works |
| fy send <id> "m" --kind fyi/action/blocker | sub-ferret text | to helper: rc1 "the ferret is stopped and a message never revives it" (helper had ended) | to lead: ran after end, unauthorized | ok fyi/action queued; blocker rc1 "already typed" (a 2nd message inside seconds) | works; helper ended early: cause NOT found |
| fy wait <id> | pack text | rc1 "ended as stopped without saying it was done" (helper ended) | - | not reached | works as designed |
| fy stop children <me> --yes | pack text | ok | - | not reached | works |
| fy history claim --harness ... | wrapper text, not a ferret's | not run | | | - |
