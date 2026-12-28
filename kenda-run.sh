#!/usr/bin/env bash
bunx biome check --write --diagnostic-level=error packages/plugins/loops/app packages/plugins/loops/tests/unit/app packages/plugins/loops/daemon/lib/items 2>&1 | tail -5
git add -A packages; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
t() { local n=$1; shift; timeout 900 bun test --config=bunfig.unit.toml "$@" >/tmp/k1.$$ 2>&1; echo "$n=$?"; grep -E '^\(fail\)|^ [0-9]+ (pass|fail)' /tmp/k1.$$ | sort -u | cut -c1-170 | head -30; }
t UNIT packages/plugins/loops/tests/unit
T=packages/plugins/loops/daemon/lib/items/texts.ts; C=packages/plugins/loops/app/features/ask-cards/watch-card.tsx
brk() { cat > /tmp/brk.$$.ts <<X
const f='$1';let t=await Bun.file(f).text();const a=$2;if(t.split(a).length!==2)throw new Error('no place');await Bun.write(f,t.replace(a,()=>$3));
X
bun /tmp/brk.$$.ts && echo "BROKEN $4"; t "BREAK_$4" packages/plugins/loops/tests/unit/app; git checkout -q -- "$1"; }
brk $T '".replace(/&/gu, '"' and '"')"' '""' AMP
brk $T '".replace(QUOTES, '"''"')"' '""' QUOTES
brk $T '".replace(SINGLES, '"''"')"' '""' SINGLES
brk $T '"clipAtWord(title, "' '"clipAtWord(taskTitle ?? '"''"', "' TITLE
cat > /tmp/b4.$$.ts <<X
const f='$C';let t=await Bun.file(f).text();const a='<pre className="fy-ask-card__command" data-watch-target="">';const i=t.indexOf(a),j=t.indexOf('</pre>',i)+6;if(i<0)throw new Error('no');t=t.slice(0,i)+'<details>'+t.slice(i,j)+'</details>'+t.slice(j);await Bun.write(f,t);
X
bun /tmp/b4.$$.ts && echo "BROKEN HIDDEN"; t BREAK_HIDDEN packages/plugins/loops/tests/unit/app; git checkout -q -- $C; git diff --stat | tail -1
