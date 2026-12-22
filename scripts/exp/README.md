# Speed experiments (scratch: lift the pieces, do not merge this folder)

Base: `784048c8f9` (train 16). `OUT` is a directory for logs, coverage and results. `./scripts/ci/setup.sh` first.

| What                                                          | Command                                                                               |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| Whole unit tier, one command                                  | `OUT=/tmp/u MODES=noiso16 bash scripts/exp/unit.sh`                                   |
| Integration without screenshots, one command + the int ledger | `OUT=/tmp/i WHAT=rest MODES=p12 bash scripts/exp/int.sh`                              |
| All screenshots, one command, 4 tests side by side            | `OUT=/tmp/v WHAT=visual OVERLAP=1 MODES=p14c4 bash scripts/exp/int.sh`                |
| … with prebuilt dev-server scenes                             | add `BUILT=1`                                                                         |
| Whole integration tier, part 1 of 4                           | `OUT=/tmp/a WHAT=all OVERLAP=1 BUILT=1 SHARD=1/4 MODES=p10c4 bash scripts/exp/int.sh` |
| The size of one GitHub runner                                 | add `PROPS="-p CPUQuota=800% -p MemoryMax=16G"`                                       |
| Typecheck, 4 projects at once                                 | `CI=true ./scripts/validate/typecheck.sh` (`FY_TSC_JOBS=n`)                           |

What each one boils down to (`p14c4` = 14 workers, 4 tests side by side):

```sh
./scripts/test/swept.sh bun test --config=<bunfig> --timeout 120000 --parallel=14 --no-isolate --max-concurrency 4 \
  --timings=<seconds.json> --update-timings --coverage --reporter=junit --reporter-outfile=<junit.xml> <files>
```

- `<bunfig>` = `bunfig.int.toml` + `coverageReporter = ["lcov"]` + `concurrentTestGlob = [<every screenshot file except scripts/exp/serial-files.txt>]`.
- Bun merges the workers' coverage into one `lcov.info`; drop the `/tests/` records before `scripts/ci/coverage-ledger.sh`.
- `FY_TEST_EXP_BUILT=1` makes `serve-scene.ts` serve one Vite build per scene (`scene-build.config.ts`); `FY_TEST_SCENE_CACHE=<dir>` shares built scenes between processes.
