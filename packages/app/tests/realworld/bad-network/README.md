# Bad-network proof rig

Measures the real 5.0 app on a simulated bad phone link. Test-only: no product code changes. Results: [RESULTS.md](./RESULTS.md).

## Run it

```sh
FY_BAD_NETWORK=1 bun test --config=bunfig.realworld.toml --timeout 14000000 \
  packages/app/tests/realworld/bad-network/bad-network.test.ts
```

It is OFF unless `FY_BAD_NETWORK=1`, so the ordinary realworld run stays short. Run this file alone: it takes hours, and the loopback-only browser launch it needs applies only if it starts the browser. Chromium is needed (set `FONTCONFIG_FILE` to a fonts.conf that has at least DejaVu on a minimal box). Knobs: `FY_BAD_NETWORK_PROFILES` (`clean,A,B`), `FY_BAD_NETWORK_RUNS` (5), `FY_BAD_NETWORK_ONLY` (`open` = 1a + 1b, `openCurrent` = 1a alone, `offline,answerBefore,answerAfter,reconnect,voice`), `FY_BAD_NETWORK_QUIET_MS` (300000), `FY_BAD_NETWORK_WATCH_MS` (20000: how long a cold open stays up after the agenda shows, to count board reads), `FY_BAD_NETWORK_OUT` (where `results.json` and `run.log` go), `FY_BAD_NETWORK_DIST` (a built app folder to sign and serve instead of building one).

A run writes `results.json` (every cell, run by run), `tables.md` (the per-profile tables), `compare.md` (the same, before and after, each BEFORE cell naming its evidence file) and `run.log` to `FY_BAD_NETWORK_OUT`.

## What is in it

| File                     | Job                                                                                                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/test/shaper/`   | The link shaper: a pure model (`link.ts`) and a userspace TCP pipe (`tcp.ts`). Unit tests: `packages/app/tests/unit/bad-network/`; timing tests: `packages/app/tests/perf/bad-network/`                             |
| `site.ts`                | `vite build` of the real app, signed with a throwaway key by the real release scripts, served with gzip                                                                                                             |
| `world.ts`               | The site and a sandbox daemon, each behind its own shaped port; one phone-sized Chromium context                                                                                                                    |
| `seed.ts`                | A lead-sized board (over 1 MB) and a small ferret for the answer runs                                                                                                                                               |
| `phone.ts`, `measure.ts` | What a person does on the phone, as capped, measured steps                                                                                                                                                          |
| `cap.ts`                 | How long a cold open may take on a profile, derived from the link and the largest response (never picked by hand); `phone.ts` also watches the page's live WebSockets and keeps the pairing code out of every error |
| `results.ts`             | Cells (median and worst, or the reason a run failed) and the tables                                                                                                                                                 |
| `compare.ts`             | `bun compare.ts <after-results.json> [<re-run.json>...]`: the before/after tables of `RESULTS.md`, each BEFORE cell naming the evidence file it came from                                                           |
| `proof.ts`               | `ss -tnp` filtered to the test process and Chromium: no non-loopback peer                                                                                                                                           |

## Sandbox rules

The daemon is `scripts/test/two-release/daemon.ts`: its own temp home, `fetch` refused, no relay, the relay directory off in the build. Every listener is `127.0.0.1` on an ephemeral port. The pairing code is minted in-process, opened in the real browser on the clean link, and never logged or screenshotted. The test's temp folders are deleted when it ends.

## The link model, and what it is not

A userspace proxy cannot drop TCP segments (TCP would hide the drop), so loss is modelled as what it costs TCP: with probability `p` per 1,460-byte segment, that segment and everything behind it is held for `max(1 s, 2 × RTT)`. The handshake costs one RTT before the first client bytes leave. A blackout stops both ways (or only the daemon's replies) and ends by resetting every open connection, as a carrier reset does. This is a MODEL: the numbers compare a build with itself before and after a change, not what a real phone sees. Two limits of the model: each connection gets the profile's FULL rate (connections do not share the link, as they would on a real phone), and loss is drawn per segment of each socket-callback fragment (how a chunk is split depends on how the OS handed it to the shaper). Bytes are counted two ways: OFFERED (handed to the link) and DELIVERED (written to the far side); a blackout or a reset leaves the difference.
