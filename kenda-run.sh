#!/usr/bin/env bash
bunx biome check --write --diagnostic-level=error packages/plugins/loops packages/plugins/board packages/plugins/agenda/tests packages/cli docs 2>&1 | tail -20
git add -A packages; echo PATCH; git diff --cached --binary | gzip -9 | base64 -w 380; echo ENDPATCH
timeout 900 ./scripts/validate/typecheck.sh > /tmp/kt.$$ 2>&1; echo "TSC=$?"; grep -aE 'error TS' /tmp/kt.$$ | sort -u | cut -c1-330 | head -60
t() { local n=$1; shift; timeout 1500 bun test "$@" >/tmp/k1.$$ 2>&1; echo "$n=$?"; awk '/^\(fail\)/{print buf; print; buf=""; next} /^\(pass\)/{buf=""; next} {buf=buf "\n" $0; if (length(buf)>1500) buf=substr(buf,length(buf)-1500)}' /tmp/k1.$$ | grep -vE '^\s*$|^\s+at ' | cut -c1-330 | head -${LIM:-260}; grep -aE '^ [0-9]+ (pass|fail)|error: Cannot|SyntaxError' /tmp/k1.$$ | sort -u; }
t CLIUNIT --config=bunfig.unit.toml packages/cli/tests/unit
t CLIINT --timeout 120000 packages/cli/tests/integration/gone-words-paste.test.ts packages/cli/tests/integration/board-steps-loops-off-real-daemon.test.ts packages/cli/tests/integration/board-steps-loops-real-daemon.test.ts packages/cli/tests/integration/board-steps-real-daemon.test.ts packages/cli/tests/integration/board-work-real-daemon.test.ts packages/cli/tests/integration/merge-yes-real-daemon.test.ts packages/cli/tests/integration/tasks-without-agenda-real-daemon.test.ts
t UNIT --config=bunfig.unit.toml packages/plugins/board/tests/unit packages/plugins/loops/tests/unit packages/plugins/rounds/tests packages/plugins/agenda/tests/unit
t INT --timeout 120000 packages/plugins/board/tests/integration packages/plugins/loops/tests/integration
# each change of the program undone by one line: its row must go red
P=packages/plugins/board; L=packages/plugins/loops
t() { timeout 600 bun test --timeout 120000 "$@" 2>&1 | grep -aE '^\(fail\)|^ [0-9]+ (pass|fail)' | sort -u | cut -c1-200; }
b() { local n=$1 f=$2 from=$3 to=$4; shift 4; cp "$f" /tmp/kb.$$; FROM="$from" TO="$to" F="$f" bun -e 'const fs=require("fs");const t=fs.readFileSync(process.env.F,"utf8");if(!t.includes(process.env.FROM))throw new Error("NOT FOUND");fs.writeFileSync(process.env.F,t.replace(process.env.FROM,()=>process.env.TO))' || echo "BREAK $n DID NOT APPLY"; echo "BREAK $n"; t "$@"; cp /tmp/kb.$$ "$f"; }
R=$P/daemon/adapters/store/review-marks.ts; Q=$P/daemon/lib/work/spec-service.ts; I=$P/tests/integration/daemon
b since $R "            (since === undefined || since(row.at))" "            true" $I/no-review.test.ts
b beside $Q "    } catch {
      return false;
    }
  }

  /**
   * The spec as written" "    } catch {
      return true;
    }
  }

  /**
   * The spec as written" --config=bunfig.unit.toml $P/tests/unit/work/tiny-with-loop.test.ts
b change $Q "          !askedToChange(task) &&" "" --config=bunfig.unit.toml $P/tests/unit/work/tiny-with-loop.test.ts
b shape $Q "    if (rounds?.inUse() !== true && rounds?.readable?.() === true) return this.inOrder(work, markdown);" "" --config=bunfig.unit.toml $P/tests/unit/work/spec-readable-by-rounds.test.ts
b shapewire $P/daemon/index.ts "        readable: () => ctx.hooks.contributions(RoundRoles).length > 0," "" packages/cli/tests/integration/board-steps-loops-real-daemon.test.ts
b noloop $L/daemon/lib/rounds/runs-service.ts "    if (caller.kind === 'ferret') await this.requireNotForbidden(task);" "" --config=bunfig.unit.toml $L/tests/unit/rounds-start.test.ts
b route $P/contract/work-moves.ts "  loop: z.never({ error: LOOP_GONE }).optional()," "  loop: z.unknown().optional()," $I/task-without-loop.test.ts
b four $P/daemon/wiring.ts "const loopsOn = (): boolean => false;" "const loopsOn = (): boolean => needs.roundRoles().length > 0;" $I/task-without-loop.test.ts $I/no-review.test.ts
echo BREAKS=0
