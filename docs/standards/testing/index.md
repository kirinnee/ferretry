---
id: testing
title: Testing Conventions
---

# Testing Conventions

Testing is how we know the code works. Not all tests serve the same purpose. This page defines
the tiers Ferretry actually runs, what each one is allowed to know, and which code each one is
accountable for.

This article builds on [Software Design Philosophy](../software-design-philosophy/index.md),
[SOLID Principles](../solid-principles/index.md), and
[Stateless OOP and Dependency Injection](../stateless-oop-di/index.md). The patterns in those
articles — visible dependencies, stateless services, constructor injection — are what make
testing tractable. Without them, everything below degenerates into mocking frameworks and
guesswork.

---

## Start with behaviour

- **Test at the door first.** Exercise the package's public entry point before testing each internal file separately;
  add a lower-level case when it proves a distinct behaviour or failure.
- **One test world per package.** Share the package's setup and collaborators instead of building a new rig in every file.
- **A review finding becomes a case in the existing file.** Extend the behaviour's suite rather than creating a file
  named after a review round.
- **A line counts if any blocking test runs it** is the target rule; the ledgers still judge per tier until changed.

**Keep test additions proportionate.** On pull requests into `rebuild/5.0-after`, `scripts/ci/size-churn.ts` requires a
non-empty explanation under `## Test size` in the PR body when added test lines exceed added product lines and at least
200 test lines are added (`TEST_ADDED_FLOOR`). Below 200 added test lines the rule does not apply. These are additions,
not net changes: deletions do not offset them, and unchanged renames add no lines. Both counts use the size/churn source classifier: `.ts`/`.tsx` files in
`test`/`tests`, `testing`, `__tests__` and `fixture`/`fixtures` paths, plus `.test.ts(x)`/`.spec.ts(x)`, count as tests (including support code);
the remaining source files count as product. Generated files, `node_modules`, `migration/`, declarations and non-source
files count toward neither side. The existing node proof and CI Folder Checks run this rule.

## The Test Pyramid

```text
                    ┌─────────────────────┐
                    │        SIT          │   Whole CLI, operator's eye
                    │    (Black-box)      │   Compiled binary, {code, out, err}
                    └──────────┬──────────┘
                               │
                    ┌──────────┴──────────┐
                    │    Integration      │   Adapters against real collaborators
                    │    (White-box)      │   src/adapters/** ledger
                    └──────────┬──────────┘
                               │
           ┌───────────────────┴───────────────────┐
           │                                       │
    ┌──────┴──────┐                        ┌───────┴───────┐
    │  Contract   │                        │     Unit      │
    │ (Black-box) │                        │  (White-box)  │
    │  LSP tests  │                        │ src/lib/**    │
    └─────────────┘                        └───────────────┘
```

The shape is deliberate: tests at the bottom are fast, cheap, and numerous. Tests at the top are
slow, expensive, and few. A healthy codebase has many unit tests, some contract tests, fewer
integration tests, and a small number of SIT journeys covering the paths an operator actually
takes.

### The four tiers, concretely

| Tier            | Lives in             | Outcome depends on       | Blocks a merge | Coverage ledger (100% goal)     | Config                  | Command               |
| --------------- | -------------------- | ------------------------ | -------------- | ------------------------------- | ----------------------- | --------------------- |
| unit + contract | `tests/unit/`        | the code                 | yes            | `src/lib/**` only               | `bunfig.unit.toml`      | `task test:unit`      |
| integration     | `tests/integration/` | the code                 | yes            | `src/adapters/**` only          | `bunfig.int.toml`       | `task test:int`       |
| SIT             | `tests/sit/`         | the code                 | yes            | full system (in-process driver) | `bunfig.sit.toml`       | `task test:sit`       |
| realworld       | `tests/realworld/`   | the code and the machine | no             | none                            | `bunfig.realworld.toml` | `task test:realworld` |

Every `*.test.ts(x)` lives in exactly one of those directories (or in `tests/contract/` or
`tests/e2e/`); `scripts/validate/test-tiers.sh` refuses one anywhere else.

- **Unit** is deterministic by construction: no real clock, no real network, nothing whose answer
  depends on the machine. The unit preload enforces that at runtime.
- **Integration** exercises real adapters against real collaborators, and its outcome is still
  deterministic. It asserts no wall-clock speed, memory or rate, sleeps for no fixed time, pins its
  tools, seals its environment (`offline-environment.ts`) and binds ports to `:0`. Wait for an event with a
  bounded deadline that names what never arrived; never wait for time to pass.
- **SIT** drives the whole CLI the way an operator does.
- **Realworld** holds every claim whose outcome depends on the machine as much as on the code: the
  idle daemon stays under a CPU and memory ceiling, the event loop is never blocked for more than 200 ms
  while the disk is saturated, a daemon stops within its bound, a worker holds under 25 MB. These are
  real and worth defending, and they cannot be deterministic, so they cannot block a merge. They run
  in their own workflow (`.github/workflows/realworld.yaml`) on a quiet dedicated runner, nightly and
  on demand (never on a pull request or a push to `main`: a branch's budgets are measured by running the workflow on it). A failure there files one
  issue per failing test (`realworld: <file> > <test>`, label `realworld`); it never fails a pull
  request's required checks and never holds a release (see [CI/CD](../ci-cd/index.md#release-gating)).
  Also part of this tier, and already shaped like it: the daily `harness-contract-latest.yaml`, which
  runs the contract suite against the newest upstream harnesses and gates nothing. The macOS jobs
  that need a real Mac (`Containment (macOS)`, `Sandbox Shell (Safari)`, the `macos-15` Harness
  Contract) live in the same workflow for the same reason.

**A flake in the unit or integration tier is a bug in the test or in the product. Fix the root; never
retry.** A test that fails one run in fifty is telling you something is unordered, unawaited or
timing-dependent. Moving it to realworld is only right when the claim itself is about the machine
(a speed, a size, a rate). A test whose point is a behaviour and which flakes under load is rewritten
to wait for the event, not moved. `bun test --retry` and a rerun loop are not used for these tiers, and
the quarantine below only keeps a known flake from holding a release hostage while its fix is written.

**Splitting a mixed test.** When one file asserts a behaviour and a speed, the behaviour stays in
`tests/integration/` without the timing, and the speed claim goes to the same path under
`tests/realworld/` with the same file name. A rig both need lives in `tests/integration/support/`, where
the realworld test imports it.

**A linear-time test measures a ratio, and measures it interleaved.** A unit test that holds the
time at a large size to a multiple of the time at a small one (a quadratic rule is about 4x, a linear one
2x, the bound is 3) takes both from `ratioOf` / `interleavedBest` in `@ferretry/std/testing/linear-time`:
the small and the large run alternate round by round and the least of nine rounds is kept, so a load
that comes and goes lands on both sides instead of on whichever batch ran during it. A test never times
the two sizes in separate batches, and never loosens the sizes or the bound to absorb noise: only the
measurement changes.

**Moving a matrix.** A deterministic browser file whose full matrix costs more than a merge gate may spend
(a desktop and a phone, eight cold boots of the real app) may keep its whole matrix in `tests/realworld/` with
no assertion dropped, if a FAST blocking file in `tests/integration/` still proves every distinct behaviour
once, on one form factor, over the same scene. The shared rig lives in `tests/integration/support/`; the
blocking file names what it dropped. The first one is `nav-cache` (Back, reload and the session cache):
`tests/integration/shell/nav-cache.test.ts` blocks, `tests/realworld/shell/nav-cache.visual.test.ts` is the matrix. The same shape (the rig takes the part of
the matrix a file runs, so both files assert the same things) holds `packages/app`'s `round-safe-settings` (blocking: Gen Z and Neumorphism, 390, light; ~1,690 s down to ~300 s) and
`step-frame-centred` (blocking: 1440, light; ~700 s down to ~110 s), measured 2026-12-08 for the nightly's 60-minute cap.
The onboarding step pages follow it too: `packages/plugins/onboarding`'s `agents-step` (~1,450 s under CI load, blocking: every state at 390 light and 1440 dark in Studio and Gen Z, ~50 s) keeps the FULL matrix (every style x default palette x light + dark x four widths, and every palette on one style) in `tests/realworld/`, which the Realworld workflow runs nightly (~09:17 UTC) and on a manual dispatch; their shared rigs are `tests/integration/support/*-rig.ts`. (`packages/plugins/projects`'s `first-ferret-step`, the same shape, was deleted with its rig and its nightly copy on 2026-12-21: visual-cut-1.) `packages/plugins/onboarding`'s `sign-in-step` (the Sign in page, its Antigravity row and its built-in row: three matrices, 28 tests, ~1,800 s and the file timeout in the six-shard verdict run 48298861982) is moved the same way: blocking = every state at 390 light and 1440 dark in Studio and Gen Z (26 tests, ~120 s), full matrix in `tests/realworld/sign-in-step.visual.test.ts`, rig `tests/integration/support/sign-in-step-rig.ts`. The folding pages (`packages/plugins/usage`'s `folds.visual`) follow it too: blocking = ONE page load at 390 light with all five pages under each other (`?page=all`, ~2.2 s measured on a test server 2026-12-23, the Calls command tree included), the 30-cell grid (every page at 390 and 1280 in light, dark and Paint, every assertion, pictures with `FY_FOLDS_SHOTS_DIR`) in `tests/realworld/folds.visual.test.ts`, rig `tests/integration/support/folds-rig.ts`, scene `tests/integration/app/fixtures/folds-scene.tsx`.

**A fixture never hands a daemon a port it guessed.** Probing a free port, closing it and passing the number
on is a check-then-use race: a parallel test file or the kernel's outgoing-connection ports can take the
number before the daemon binds it. A fixture writes `"port": 0` into `config/daemon.json` and the daemon
asks the operating system for a port, then records the one it got over the 0 (the same write a first boot
makes for the address it chose). The fixture reads it back with `recordedPort(home)`
(`packages/daemon/tests/integration/support/os-port.ts`). A server the test starts itself binds port 0 and
reads `.port`. `scripts/validate/test-tiers.sh` refuses a `freeLoopbackPort`/`freePort` helper under
`packages/*/tests` and `scripts/local`.

`task test` runs the three blocking tiers; `task test:realworld` runs the fourth on request. `task test:coverage` runs every coverage-capable suite and writes
lcov + text reports under `coverage/<tier>/`.

**The ledgers currently judge each tier separately.** Until the target rule above is implemented, each `bunfig.*.toml` sets
`coveragePathIgnorePatterns` so a tier is only credited for the code it is responsible for:
the unit config ignores `src/adapters/**`, the integration config ignores `src/lib/**`, and
every config ignores `bin/**` and `tests/**`. A domain line exercised through an adapter test still does not satisfy
the unit ledger, and an adapter cannot borrow coverage from the domain. A line uncovered in its tier's ledger still
fails that ledger, even when another blocking tier runs it. These checks have not changed. An adapter's cases live in
the integration tier only; never copy them to unit.

**CI runs the unit and integration tiers in test groups, judged per file.** `config/test-groups.json`
splits each tier into shares that run as isolated parallel processes in one job (`./scripts/ci/test.sh <unit|int> <group>`); each test
file belongs to the first group with a prefix of its path. Each group writes its own ledger and the
`Quick Checks` / `Integration Tests` job holds them together to the 100% gate
(`./scripts/ci/coverage-ledger.sh <unit|int> --groups <dir>`). **A source file passes only when one group
alone covers it 100%.** Line counts cannot be added up across groups: Bun reports a function it
never ran as one coarse range, blank and comment lines included, so groups disagree about which
lines exist — a union of lines is always red, and an intersection, measured, hid real misses. One
group's 100% is exactly what one serial run would conclude. If a file is only covered across
groups, the job names it with each group's hit/found count; give it a test in the group that owns
it. Locally, `task test` still runs each tier serially and judges it the same way.

**A new plugin's integration tests need no edit to `config/test-groups.json`.** A file's group is decided by
`scripts/ci/test-group-owners.ts`, the one answer both `scripts/ci/group-files.sh` (the runner) and
`scripts/validate/test-tiers.sh` (the gate) read: (1) a **pin**, a group `prefixes` entry the file starts with
(kept where measured test time balanced the shards; in the **int** tier the LONGEST matching prefix owns the file, so one slow
file can be placed by name inside a folder pin, and two groups pinning the same longest prefix is the gate's failure; the unit
tier still nests, first owner wins); else (2) for an **int** file under `packages/core/<id>/` or
`packages/plugins/<id>/`, the **folder's stable hash**: the first four bytes of `sha256("packages/plugins/<id>")`
mod the number of groups that set `"folderDefault": true` (their names sorted, so file order never moves a folder).
The whole plugin lands in one group, as the ledger needs. To put a folder somewhere on purpose, add a pin. A file
no pin claims outside those folders (`packages/app`, `packages/std`, …) is in no group and the gate fails it, so
does a file two pins claim.

**A group has a wall-time budget: 780 s of measured test time.** A group is one bun process (or one pool slot), so its wall time is the
sum of its files' seconds. `config/test-seconds.tsv` holds those seconds per file (unit, int and scripts rows, from real runs;
`bun scripts/ci/test-seconds.ts refresh <table> <tier> <junit.xml…>` rewrites a tier), `group-files.sh` FAILS a group whose files add
up past 780 s and names the group, and `bun scripts/ci/test-seconds.ts budget <unit|int|scripts>` prints every group with its seconds
and each CI job's total. A file with no row weighs the tier's mean, so a new file is counted, never free. Drift is therefore a red with a
name the day a group crosses the line, and the fix is a move in `config/test-groups.json` (or a refreshed table), not a slow train.

**A pull request into `rebuild/5.0-after` that only touches plugins runs a SCOPED unit tier** (the changed plugins, their dependents and
every platform package; `scripts/ci/scope.ts`, [CI/CD](../ci-cd/index.md)). The ledger is then judged for the packages that ran and says
"SCOPED ... NOT the complete unit production ledger"; the complete ledger is still the `full-ci` run's and `main`'s. A test you write
for a plugin is picked up with no list to edit: the plugin's folder is the whole contract, so a test that exercises another plugin's
code must live in a plugin that depends on it (a `package.json` dependency, a manifest `needs`/`uses`, or an `@ferretry/<package>` import
all count), or its owner's tests will not run when the other plugin changes.

### Where each tier runs, and what that run proves (5.0 merge train)

On `rebuild/5.0-after` a pull request is proved in four places, cheapest first. Each catches what the one
before let through; nothing a PR lands with was proved only locally. The flow and its rules are
[Merge Train](../ci-cd/merge-train.md).

| Where                             | Runs                                                                                                                                                                       | Proves                                                               | Does not prove                            |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------- |
| Local proof (`task ci:prove`)     | every pre-commit hook on the change, the scoped unit set, one bun process per unit group as Quick runs it                                                                  | this tree passed them on the author's machine (a claim, not a check) | anything CI saw                           |
| Ready CI (`ready` label)          | scoped unit + ledger, Static (format, gates, typecheck, build), counters                                                                                                   | the PR alone, on GitHub, for the packages it reaches                 | integration, SIT, perf, other PRs         |
| Train (`train/<n>`, the full set) | every tier: unit and integration (with ledgers), SIT, compile, smoke, perf (blocking once the [perf rule](#performance-tests-the-perf-tier) lands; report-only until then) | **the members together, on the exact tree that lands**               | a member alone; the trees between members |
| int-after (push to the base)      | the integration set, unless a green train proved this tree                                                                                                                 | the base after the merge (a backstop)                                | —                                         |

A red unit or integration tier is rerun once inside the tier, in every one of these runs, **only when every failing
test in it is listed** in [the quarantine](#flaky-tests-and-the-quarantine) and nothing failed outside a test; one
unlisted failure leaves it red. Perf has its own one re-run of failing files. The train adds no retry of its own for
a test.

---

## Unit Tests (White-Box)

Unit tests are **white-box tests** that examine the internal implementation of a single class or
function. They know about its collaborators (which, in this codebase, are always injected
interfaces) and they aim for **100% coverage of `src/lib/**`\*\*.

### Characteristics

- **Scope:** Single class or function
- **Visibility:** White-box — knows the dependencies and internal structure
- **Speed:** Milliseconds
- **Coverage goal:** 100% of branches and paths in the domain ledger
- **Dependencies:** All collaborators are test doubles

Because `src/lib/` is pure by contract (no console, no `process.*`, no terminal libraries, no
imports from `adapters/` — enforced by `scripts/validate/cli-contracts.sh arch`), unit tests
never need a filesystem, a network, or a TTY.

### The AAA Pattern

Every unit test follows the same structure: **Arrange, Act, Assert** — with those words as
comments, so the phases are visible at a glance.

```typescript
it('should sum the prices of every line item', () => {
  // Arrange
  const pricing: IPricing = { sum: items => items.reduce((a, b) => a + b.price, 0) };
  const subject = new QuoteService(pricing);
  const input = [
    { id: '1', name: 'Widget', price: 10 },
    { id: '2', name: 'Gadget', price: 20 },
  ];
  const expected = 30;

  // Act
  const actual = subject.total(input);

  // Assert
  should(actual).equal(expected);
});
```

Short tests may collapse phases (`// Act + Assert` for a throw assertion), but the comments stay.

### Standard Variable Names

| Variable   | Purpose                       |
| ---------- | ----------------------------- |
| `subject`  | The class/function under test |
| `input`    | Input parameters              |
| `expected` | Expected result               |
| `actual`   | Actual result from the call   |

These names are not decoration. They make the AAA phases self-describing and let a reviewer
diff two tests without reading them closely.

### Triangulation: Test Multiple Values

One test case might pass by accident. Multiple cases prove the logic.

```typescript
// WRONG - single case, might pass by luck
it('should format status', () => {
  should(formatStatus('pending')).equal('Pending');
});

// RIGHT - multiple cases prove the mapping
it.each([
  ['pending', 'Pending'],
  ['running', 'Running'],
  ['completed', 'Completed'],
])('should format status (%s -> %s)', (input, expected) => {
  should(formatStatus(input)).equal(expected);
});
```

### Spies for Side Effects

Pure functions need no spies — check the return value. When code has side effects (output,
IO, exit codes), pass a double that records what happened and assert on the recording.

```typescript
// Arrange
const logs: string[] = [];
const spyIo = { success: (msg: string) => logs.push(msg) };
const subject = new Service(spyIo);

// Act
subject.run();

// Assert
should(logs).deepEqual(['done']);
```

### Deterministic and Fast

Tests must be:

- **Deterministic** — no random values, no real wall-clock time
- **Fast** — no sleeps, no real IO
- **Isolated** — no dependence on test order or on state left by another test

```typescript
// WRONG - reads the real clock: slow and non-deterministic
it('should time out after one second', async () => {
  const start = Date.now();
  await subject.run();
  should(Date.now() - start).be.above(1000);
});

// RIGHT - injected clock: instant and deterministic
it('should time out once the deadline passes', () => {
  const clock = new FakeClock();
  const subject = new Service(clock);
  clock.tick(1001);
  should(subject.hasTimedOut()).be.true();
});
```

A test that reads the real clock, the real filesystem, or the real environment is a test that
will fail on someone else's machine at some point. Inject the dependency instead — that is what
[Stateless OOP and Dependency Injection](../stateless-oop-di/index.md) is for.

#### The unit tier enforces it at runtime

Every unit-tier flake in the week to 2026-10-29 was the real world leaking in: a real timer racing a
render, a wall-clock wait that ran out on a loaded runner, a `fetch` to a host that was not there. So
`bunfig.unit.toml` preloads `packages/daemon/tests/support/unit-determinism.ts`, and a unit test has no
real world to read:

- **Time is virtual.** `Date.now()`, `new Date()`, `performance.now()`, `process.hrtime` and
  `Bun.nanoseconds()` read one clock that starts every test at 2026-10-30T12:00:00Z, in UTC. Every
  delayed timer — `setTimeout`, `setInterval`, `Bun.sleep`, `AbortSignal.timeout`, animation frames —
  waits on it. The clock **advances on idle, in order**: when timers wait and nothing else is in hand
  (no queued task, no WebCrypto or file promise in flight), it jumps to the next one. Off-thread work
  therefore takes zero virtual time, a deadline can never beat the handshake it guards, and a
  five-minute poll costs nothing. A zero-delay timer runs after the queued immediates and only once no
  off-thread work is in flight, so a fixed number of zero-delay turns means the same thing everywhere.
- **The outside world is refused.** A real socket (`fetch`, `WebSocket`, `node:net`/`tls`/`http`,
  `Bun.serve`/`connect`), a real program or thread (`child_process`, `Bun.spawn`, `Worker`), a
  synchronous `Bun.gc(true)` and `Bun.sleepSync` throw `UnitDeterminismError`, naming the rule, the
  line that asked, and what to use instead. A test that needs one of them is an integration test.

Most tests never mention the clock. When one must, it imports `unitClock` from
`packages/daemon/tests/support/unit-clock.ts`:

| Need                                               | Use                                                                                                                                                  |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Look at the screen BEFORE a timer fires            | `unitClock.hold()`, then `unitClock.advance(ms)` / `next()` — a held test that goes idle with timers waiting fails at once, naming each timer's line |
| Poll a condition                                   | `settleUntil` (pwa) or `unitClock.turn()` — each turn lets queued work drain, then moves the clock one timer                                         |
| Let WebCrypto land under a clock of the test's own | `await unitClock.quiet()`                                                                                                                            |
| A test whose subject IS real time (rare)           | `unitClock.useRealTime('why')` — per test, greppable, counted by `scripts/validate/test-tiers.sh`                                                    |

Timers a test leaves behind are kept for the next one, moved so they are due as far ahead of its start
as they were — a module-level singleton (one shared ticker for the page) set its timer once and must
keep hearing it.

---

## Contract Tests (Black-Box)

Contract tests are **black-box tests** that verify behaviour through an interface. They know
nothing about internal implementation — only inputs, outputs, and the contract the interface
promises.

### Characteristics

- **Scope:** One interface contract
- **Visibility:** Black-box — tests the interface, not the implementation
- **Speed:** Fast (collaborators are still doubles)
- **Coverage goal:** Every documented behaviour of the interface
- **Key property:** Verifies LSP (the Liskov Substitution Principle)

### Why they matter

A contract test is written once against the interface and then run against **every**
implementation. If a new implementation passes, it is substitutable; if it fails, the
substitution was a lie. That is LSP, made executable.

```typescript
// The port
interface ITaskStore {
  save(task: Task): Promise<void>;
  findById(id: string): Promise<Task | null>;
}

// One contract, run against every implementation
function taskStoreContract(name: string, create: () => ITaskStore) {
  describe(`ITaskStore contract: ${name}`, () => {
    it('should round-trip a saved task', async () => {
      // Arrange
      const subject = create();
      const input = makeTask({ id: 'abc' });

      // Act
      await subject.save(input);
      const actual = await subject.findById('abc');

      // Assert
      should(actual).not.be.null();
      should(actual?.id).equal('abc');
    });

    it('should return null for an unknown id', async () => {
      // Act
      const actual = await create().findById('missing');

      // Assert
      should(actual).be.null();
    });
  });
}

taskStoreContract('memory', () => new MemoryTaskStore());
taskStoreContract('file', () => new FileTaskStore(memoryFs, '/tmp/tasks.json'));
```

Contract tests also apply to things that are not classes. `tests/unit/install-contract.test.ts`
is a contract test over `scripts/release/install.sh`: it reads the binary name back out of the
script, builds a fake `PATH` and a fixture archive, and asserts the installer's observable
behaviour — without knowing how the script is written. See
[Contracts](../contracts/README.md) for the release-contract gates this belongs to.

### Unit vs Contract: same folder, different purpose

Both live in `tests/unit/`. They are still different tests:

| Aspect      | Unit Test                  | Contract Test        |
| ----------- | -------------------------- | -------------------- |
| Knows about | Internal dependencies      | Interface only       |
| Doubles     | All collaborators          | All collaborators    |
| Validates   | Implementation correctness | Contract correctness |
| Fails when  | The code has a bug         | LSP is violated      |

---

## Integration Tests (White-Box)

Integration tests verify that **adapters** work against their real collaborators. They are
white-box: the test knows it is testing an adapter and sets up whatever that adapter bridges to.

### Characteristics

- **Scope:** One adapter plus its real collaborator
- **Visibility:** White-box — knows it is testing an adapter
- **Speed:** Slower than unit tests (real IO, real libraries), but never asserted: a claim about how fast or how big belongs in `tests/realworld/`. `bunfig.int.toml` allows a
  120-second timeout
- **Coverage goal:** 100% of `src/adapters/**`

### Why white-box

Adapters are the code that bridges the pure domain to the outside world — the terminal, the
shell, the filesystem, a socket. When testing `ConsoleIo`, you know it writes to `console.log`
and `console.error`, and you assert on exactly that. This is fundamentally different from SIT,
which treats the whole binary as a box with three observable outputs.

### Example: a terminal adapter against the real library

```typescript
it('should route presentation output and exit state through ConsoleIo', () => {
  // Arrange
  const log = spyOn(console, 'log').mockImplementation(() => undefined);
  const error = spyOn(console, 'error').mockImplementation(() => undefined);
  const subject = new ConsoleIo();

  // Act
  subject.success('saved');
  subject.warn('careful');
  subject.error('failed');
  subject.setExitCode(7);

  // Assert
  expect(log).toHaveBeenCalledTimes(2);
  expect(error).toHaveBeenCalledTimes(1);
  expect(process.exitCode).toBe(7);
});
```

Integration tests test **one adapter at a time**, not the assembled system. An adapter test
uses the real collaborator the adapter exists to wrap, and doubles anything beyond it.

When an adapter fronts a genuinely external service (a database, a broker, an HTTP API), start
it for real rather than mocking it — a container per test run, torn down in `afterEach`. Nothing
in Ferretry needs that today, so no container tooling is vendored; add the dependency in the
same change that adds the adapter.

### The two-release fixture

The one integration test that spans two packages on purpose is the **two-release fixture** (redesign §10.5, the gate for
§9.6's hash guard). A daemon "built with a change" is a second registry generated by the REAL generator from a fixture
workspace that differs by one change; the REAL kernel host boots over it through the `contractHash` option `fyd`
itself passes, so no production hook exists for it. The app of this commit (the real `DaemonClient`, `ShellRuntime`
and `App`, over a real paired direct session) and `fy` of this commit (`runFy` over `createWorld`, through a recording
proxy) are then run against it. The cases — nothing changed, a provider's schemas changed, a consumer by renderer only,
a core contract changed, a limited device and a member reading the inventory — each prove that a blocked package was
never contacted three independent ways. The app leg reads the client's own record, the daemon's hit counters and the
plugin halves that never built. The fy leg builds a verb's CLI half before its first call, so it has no build counter:
its witnesses are the proxy's record, the daemon's hit counters and the refusal itself (the guard's sentence and exit
code).

- The rig is `scripts/test/two-release/`; the app leg is `packages/app/tests/integration/two-release/`; the fy leg is
  `packages/cli/tests/integration/two-release/`. They run in the `int` group `all` (`config/test-groups.json`), so
  `scripts/ci/integration.sh` picks them up with every other integration file.
- An assertion that is red because a piece of 5.0 is not built yet carries the gap's id in its title (`G1`..`G3`) and
  in its failure message; it is never skipped. A gap with nothing to assert against yet is a `test.todo` that names it.
- The coverage ledger judges `adapters/` files only, and `bunfig.int.toml` ignores `scripts/**`, so the rig adds no
  ledger debt. If the `int` tier is ever run as several processes, `partition-files.ts` splits by package and an
  adapter file could be judged in a process that covers only part of it: re-measure before doing that.

---

## SIT (System Integration Testing)

SIT tests the **whole CLI from the operator's perspective**. It is fully black-box: the test has
no access to internals, only to what a person at a terminal can see.

### Characteristics

- **Scope:** The entire assembled CLI
- **Visibility:** Black-box — operator's eye view
- **Speed:** Slow (spawns a compiled binary per journey)
- **Coverage goal:** The journeys operators actually take
- **Assertion surface:** `{ code, out, err }` and nothing else

### Why SIT

Unit and integration tests verify the parts. SIT verifies that the parts, once wired together
and compiled, behave. It is the only tier that catches:

- Composition-root wiring mistakes
- Argument parsing and help/usage regressions
- Exit codes that do not match the message on stderr
- Anything that breaks only in a compiled standalone binary

### The dual-driver setup

SIT journeys are written once against a `CliDriver` seam and run through either of two drivers:

| Driver               | What it does                                                                        | Coverage           |
| -------------------- | ----------------------------------------------------------------------------------- | ------------------ |
| `BinaryCliDriver`    | Spawns the compiled standalone binary — the true black box. **The default.**        | None possible      |
| `InProcessCliDriver` | Runs the same journey through `createProgram()`/`registerDomain()` with captured IO | Full-system ledger |

`SIT_DRIVER=binary` (what `task test:sit` and CI use, after `task compile`) is the tier as
specified. `SIT_DRIVER=inprocess` (`task test:sit:coverage`) exists for one reason: a spawned
process cannot be instrumented, so the in-process driver replays the identical journeys through
the composition factories to produce the full-system coverage ledger. With `SIT_DRIVER` unset,
the suite prefers the compiled binary when one exists and falls back to in-process, so a bare
`bun test` stays green without a compile step.

The in-process driver injects doubles for the whole `CliWorld` — `ICliIo`, `ISpinner`,
`IProgressBar`, `IPrompt`, `IShellRunner` — capturing output into strings, mirroring the real
binary's stream choices (ora writes status to stderr, so the double does too). That mirroring is
the contract that makes the two drivers interchangeable: **if a journey passes under one driver
and fails under the other, the double is wrong, not the test.**

### Assert on the transport, not the internals

```typescript
it('shows a usage banner naming the binary with --help', async () => {
  // Act
  const actual = await cli(['--help']);

  // Assert
  should(actual.code).equal(0);
  should(actual.out).containEql('Usage:');
  should(actual.out).containEql(binaryName);
});
```

Note `binaryName` — it is read from `packages/cli/package.json`'s `bin` key, never written as a
literal. A SIT journey that hardcodes `fy` breaks the moment the binary is renamed, which
defeats the [two-name model](../architecture/index.md).

### No coverage metrics from the real tier

The binary driver cannot report coverage, and that is correct: SIT is black-box. Judge it on
behaviour — exit codes, stdout/stderr content, and journeys completing — not on a percentage.

---

## Performance Tests (the perf tier)

**Owner, 2026-11-16: "split those out as performance test. dont mix performance and correctness test together."**
A test whose claim is a SPEED or SIZE budget - no synchronous slice of 100 ms while a tick writes 3,600 tasks,
linear time on adversarial input, a reload within a CPU bound, a memory ceiling - lives in `<package>/tests/perf/`,
never in `tests/unit/`.

- **Its own runner; report-only on a PR, blocking on `main`.** `scripts/ci/test.sh perf` runs the tier (`bunfig.perf.toml`) in
  `FY_CI_PERF_PARALLEL` processes (default 1; CI: 2 on a 4x8, half its vCPUs), and the ONE `Performance Tests` CI
  job runs it on a runner with nothing else, on exactly Quick's events, beside Quick. **A pull request only REPORTS it**
  (the job shows what went over budget and exits 0; Full CI does not count it): the same tests took 618-2273 ms on
  identical code across 52 perf jobs (suite wall 121-327 s), and no budget was raised for it. **`main` BLOCKS**, after one automatic re-run of just the
  failing files, one process per file; `perf-failed: <files>` in the job summary names a file that failed twice
  (`scripts/ci/perf-tier.sh`, [CI/CD](../ci-cd/index.md#performance-tests-report-only-on-prs-blocking-on-main)). A budget measured next to other test processes measures the neighbours: on the first run of the parallel
  unit groups a slice budget read 128-164 ms against 100 because of where the test sat, not what the code did.
  `task test:perf` runs it locally - on a quiet machine, or the numbers mean nothing.
- **What blocks, on a train (owner, 2026-12-18): p90, never a max.** A perf test takes enough samples for a
  percentile and **fails only when its p90 is over the budget, or any one sample is over 10× the budget** (a real
  stall, which a percentile would hide). **p99 is reported, never blocking**: a warning line with the value and its
  trend. A test that measures main-thread slices subtracts the time the thread spent waiting for a CPU (the
  scheduler's run-queue wait, as `/proc/<pid>/schedstat` reports it), so a busy runner is not charged to the code.
  The shared helper owns the arithmetic; a test does not compute its own percentile. This replaces "p99 of ≥ 101
  samples, ≤ 2 over, none over 10×". The [merge train](../ci-cd/merge-train.md) is where it blocks, once the shared
  helper carries the rule; until then a train runs perf report-only, as a pull request does today.
- **One process per perf file** (`scripts/ci/perf-run-files.sh`). A perf file is measured on a fresh heap: each file runs in
  its own `bun test` process (swept and stall-watched like every tier process), one after the other inside each of the
  `FY_CI_PERF_PARALLEL` shares, and the reports are merged into the one `junit.xml` `perf-tier.sh` reads (a process that failed
  with no failed test named gets one synthetic failed case, so it never passes by omission). Why: in ONE process a major
  collection of the heap earlier files left lands inside a later file's measured slice (`turn-watch-budget`, file 46 of 60:
  one 403 ms slice against 50 ms; a fresh heap has none, 3 M inherited objects make 517 ms), and `Bun.gc(true)` in a test is
  not the answer (it is forbidden below). Cost: about 0.3 s a file (the sweep and stall watch around each `bun` start,
  measured 0.22-0.34 s), so ~18 s a share of ~60 files, against ~600 s of tests. The blocking re-run of failing files on
  `main` is unchanged.
  Each file prints a start and an end line to the job log as it runs, has a hard wall cap (`FY_PERF_FILE_SECONDS`, 360 s in the nightly) and is killed
  naming itself when it passes it, so a hang names its file; on `rebuild/5.0-after` the tier runs once a day as six parts (`perf-daily.yaml`) and the re-run phase has a time budget
  (see [CI/CD](../ci-cd/index.md), "Why the performance tier is six parts"). **A red day is seen:** a failing file, a cancel, a timeout or a missing part
  turns that run red and opens the one "Daily speed check red" issue ([The daily speed check](../ci-cd/index.md#the-daily-speed-check)); `perf-tier.sh` writes the numbers to `summary.md`.
- **The clock is shared, and what it cannot see is declared** (`packages/std/testing/slice-clock.ts`). A gap, a call and a slice are all read from
  the one slice clock: wall time minus run-queue wait (always), minus cgroup v2 `cpu.stat` `throttled_usec` (this cgroup and
  its ancestors that have a quota (`cpu.max` not `max`), read at most every 2 ms; never below the CPU the thread really used, because the counter is the cgroup's, summed over its CPUs).
  Hypervisor steal (`/proc/stat`) is **not** subtracted: it is machine-wide, in 10 ms ticks, and cannot be attributed to one
  slice, so a sample in which it advanced is counted starved and the gap helper prints
  `perf-note: <file>:<line>: N of M gaps were starved by the host (...)`. Without schedstat (macOS) or a cgroup quota
  counter, that part is plain wall time. A runner that starves a process for seconds (CPU quota at 30%, a stolen vCPU) is
  therefore either corrected (quota) or named (steal), never silently charged to the code.
- **The correctness half stays in unit at a small size.** A file that proved both "the answer is right" and "it came
  fast" splits: the answer is checked in unit on an input small enough to be instant, the budget moves to perf at the
  size that makes it meaningful. The unit coverage ledger must stay green without the perf tier - perf has no ledger.
- **The gate.** `scripts/validate/unit-budgets.sh` (hook `a-unit-budgets`, tested by `unit-budgets.test.ts`) refuses
  a unit file that reads a real clock, CPU or memory counter (`performance.now`, `Bun.nanoseconds`, `process.hrtime`,
  `process.cpuUsage` / `threadCpuUsage` / `resourceUsage` / `memoryUsage`), uses the `linear-time` helper, or feeds a
  `Date.now()` difference or a named duration to an upper bound. A fake that REPLACES a clock marks its line
  `// not-a-budget: <reason>`, printed for the reviewer. `config/perf-pending.txt` lists the files not moved yet; it
  only shrinks (every listed path must also be on the base's list: CI's `FY_BUDGET_BASE` - the pull request's base, a push's `before`, or the default branch's tip, never the after-merge ledger's base - else `FY_CHECK_BASE`; the change that introduces the
  list is the bootstrap, and an unreadable base fails), and a listed file with nothing left to move fails too. Empty list = no timing claim in the unit tier.
- GAP: a helper OUTSIDE `tests/unit/` that measures time on a unit test's behalf is seen only through the
  `linear-time` name; give any new timing helper a name the gate matches, or put it under `tests/perf/`.

## What Ferretry Does Not Test (Yet)

**No required E2E gate yet.** The E2E tier exists (`tests/e2e/`, [its README](../../../tests/e2e/README.md)):
it drives the compiled binaries, the real PWA bundle and a real Chrome through the product journeys,
and CI runs its fast journeys as the advisory E2E jobs inside `ci.yaml`’s Full set. It is not a required check until two weeks of runs
have measured its flake rate ([CI/CD](../ci-cd/index.md#e2e-tier)). Browser tests are the most
brittle and expensive tests there are, so its journeys cover what only a whole product can show and
leave edge cases to the tiers below.

**No throughput or latency suite.** What exists is a handful of budgets, and they live in the
realworld tier. `packages/daemon/tests/realworld/runtime/boot-stalls.test.ts` boots a real `fyd`
over a fleet built at the size of the one that stalled in production
(`tests/integration/support/scaled-fleet.ts`: 36 sessions, three 200 MB transcripts, 2,000 Codex
rollouts) and fails if the event loop is ever blocked for more than 200 ms. A failure carries the
stacks the runtime sampled during the block. It asserts a property of the composed daemon, but the
number it checks is the machine's as much as the code's, so it files an issue instead of failing a
merge.

Do not add a tier speculatively. A tier that exists but is empty is worse than no tier: it
implies coverage that is not there.

---

## Flaky Tests and the Quarantine

A flaky test is a defect in the test, and the remedy is to fix it. What the quarantine does is stop
a known flake from holding a release hostage **while** it is being fixed.

**Fix the cause, not the budget.** The flakes fixed so far were all one of three shapes, and none
was "the machine is slow":

- **Asserting a moment that can be skipped.** A 5ms poll can move a sign-in from "awaiting approval"
  to "complete" before the test looks. Script the fake daemon to hold the state until the test has
  seen it, then release it.
- **A fixed sleep standing in for an event.** `await sleep(20)` and then reading a frame that WebCrypto
  produces off the event loop. Wait for the frame itself, with a bounded deadline that names what
  never arrived (`never shown: the Codex login awaiting approval`).
- **A question that can never be answered.** A deadline checked between polls bounds nothing if one
  poll never returns. Playwright never settles an `evaluate` sent to a service worker the browser has
  stopped but not yet closed, not even with an error, so its `.catch` never runs; an update stops the
  worker it replaces a few milliseconds before closing it. Race the call against the thing going
  away (`worker.once('close')`) so every poll settles.

Raising a timeout is legitimate only when you can say why the old budget was wrong, measured.

**The quarantine list.** `config/test-quarantine.json` names each known-flaky test by `tier`, `file`,
its full `describe > … > it` name, the GitHub `issue` tracking the fix, and the date it was `added`.
An entry with no issue is refused: a quarantine nobody is tracking is a deletion.

**What it does in CI.** `scripts/ci/quarantine.ts` runs after the unit and int tiers. A red tier is
rerun only when **every** failing test is on the list, Bun's own failure count agrees with the JUnit
report, and Bun reported no error outside a test. Then only the files holding those tests run once
more; if they pass, the tier is green with a `::warning::` annotation per test and a line in the job
summary naming its issue. Anything else — one unlisted failure, an unhandled error, a file that would
not load, a quarantined test that fails twice — leaves the tier exactly as red as it was. This is why
a blanket `bun test --retry` is not used: it would excuse every new flake too, silently.

**The coverage ledger stays whole.** A failed test executed only part of what it covers, so the first
run's ledger can be short of lines only that test reaches. The rerun's hits are merged into the first
run's line set, and the 100% gate runs on the merged ledger. It is not a plain union: Bun reports a
function a run loaded but never called coarsely (every line of it as missed, blanks included), and a
rerun of one file loads many such modules, so its unhit lines are dropped rather than added. The rerun is
a passing run of the same files at the same commit, so this proves nothing a green run would not.

**Leaving the quarantine.** Fix the test, delete its entry, and close the issue in the same PR. An
entry older than 14 days still works, and its warning says it has outstayed the budget.

**Integration shard-b flakes (2026-12-18).** Across 300 shard-b runs (2026-12-14 → 12-17), 63 had a failing
test and 39 of those (62%) were one file, `layout-shift.visual.test.ts` (route `projects`, 39 / 300 = 13%). No
shard hit the timeout and `oom_kill` was 0 in all 300, so memory is not the cause. Rows 1, 3 and 4 (layout-shift
`projects`, `relaunch-origin-real-disk`, `receipts-caps`) are listed while their fix PRs (#3582, #3591, #3592)
are open, and each is deleted when its fix merges; rows 5–10 (1–2 sightings each, not investigated) stay until
their issue is fixed. Real base reds (worker-grants-hardening, carrier-listener, state-upgrade) are never listed.

---

### A group that runs several processes (last resort)

An integration group may set `"processes": 2` (up to 4) in `config/test-groups.json`, and
`scripts/ci/test.sh` then runs its files in that many `bun` processes inside its ONE runner: no new job,
every test still blocking. It is the owner's last resort, after faster tests and nightly moves, for a group
that still cannot finish within two minutes. Each process runs under its own `swept.sh` (its own TMPDIR,
HOME and leak sweep), and tests already make their homes under TMPDIR, bind OS-chosen ports and keep their
tmux sockets in their own home, so the processes share nothing. Files are split by PACKAGE
(`scripts/test/partition-files.ts`), never one package across two processes, because the coverage ledger
passes a source file only when ONE run covers it to 100%: a split by test directory was measured and failed
that. `scripts/validate/test-tiers.sh` holds the bounds.

**Where the homes live.** `swept.sh` makes its run root under `/tmp`; `FY_TEST_TMP_BASE` moves it. On a host whose `/tmp` is
an overlay with split devices and `xino` off (a container, some CI runners) the private-files fence refuses any walk through a folder of that overlay
(`docs/design/kernel-fence.md`), so set `FY_TEST_TMP_BASE` to a folder on a tmpfs or the host disk, as
`scripts/ci/test-tmp-base.sh` does on CI (it prints the facts it decided on and mounts `/fyt` only when needed).

### Every statement is read by an older SQLite too

On macOS bun takes the system's own SQLite, older than the one it brings on Linux, where these tiers run. A statement only the newer one reads is refused
there, with the whole write it stands in. So in the unit and the integration tier each `SELECT`, `INSERT`, `UPDATE` and `DELETE` a test sends is prepared once
more on a real SQLite 3.43.2, over the tables of the database it was sent to (`packages/core/kernel/tests/support/older-sqlite-guard.ts`), and the test fails
with that SQLite's words; a refusal that the program caught and hid makes the run red at its end. The devshell names it (`FY_OLDER_SQLITE`); in CI a missing one or another version is an error,
elsewhere a missing one is said at the start of each run. `swept.sh`, which takes every other `FY_*` away, lets it through. A test process says at its end how many
statements were prepared. **Not seen by it:** a daemon or a worker thread a test starts, for each is a program of its own (most of their statements run in the unit tier too),
and of one text with several statements all but the first.

### The leak guard cleans up; it does not fail (`leakGuard`)

Every unit test is cleaned up after: roots that `mount` / `render` made are unmounted and `document.body` is swept
(`packages/app/tests/support/dom-leak-guard.ts`, preloaded by `bunfig.unit.toml` and `bunfig.perf.toml`), and the network globals happy-dom replaces (`fetch`, `Request`, `Response`, `Headers`, `WebSocket`, `AbortController`, `AbortSignal`) are put back, because the whole tier runs in ONE process and a
leftover screen fails some later file. The same guard stops every `DaemonClient` an earlier file left running the moment the next file's first test begins (a client that is never stopped redials its event feed for as long as the process lives, and its wait fires inside whatever file runs then), and prints one line naming the file that left it; that is a notice, never a failure.
**Cleaning up and a notice about clients are all it does: it never fails a test.** There is no failing mode.
`"leakGuard"` in `config/test-groups.json` is a reserved key that nothing reads (no group sets it), and
`FY_DOM_LEAK_GUARD` is read by nothing (`swept.sh` unsets it anyway).
A failing mode was measured on 2026-12-22 (the guard threw after each test that left a root unmounted or a node in
the body): 964 tests in 102 unit files failed across 10 of the 14 groups, almost all because a test never calls
`unmount()` and leans on this guard. That is too many files to fix inside a guard change, so it stays off until
those files are cleaned; when they are, add the failing mode, have `test.sh` pass it on per group, and let
`swept.sh` through.

## Test Organization

The real layout:

```text
packages/cli/
  bin/fy.ts                              # entry: routes to a slice or the program
  bin/program.ts                         # composition root (no tier's ledger)
  src/
    lib/                                 # pure domain      → unit ledger
    adapters/                            # all IO           → integration ledger
  tests/
    unit/
      version.test.ts                    # unit (white-box, src/lib)
      install-contract.test.ts           # contract (black-box, over install.sh)
    integration/
      terminal-adapters.test.ts          # integration (adapters + real libraries)
    sit/
      driver.ts                          # the CliDriver seam + both drivers
      cli.sit.test.ts                    # SIT journeys
```

`bin/` is excluded from every ledger. It is glue — a few lines of wiring with no branching
logic of its own — and it is exercised end to end by the SIT in-process driver, which imports
`createProgram()` and `registerDomain()` directly.

---

## Running Tests

```bash
task test                # unit + integration + SIT (SIT compiles first)
task test:unit           # fast inner loop
task test:int
task test:sit            # compiles, then drives the binary black-box
task test:realworld      # the machine-dependent tier (CI runs it in realworld.yaml)
task test:watch          # watch the unit suite
task test:coverage       # every coverage-capable suite, lcov + text
task test:unit:coverage
task test:int:coverage
task test:sit:coverage   # in-process driver, full-system ledger
```

**One file:** `task test:unit:file -- <file>` (`scripts/test/unit-file.ts`). Raw `bun test --config=bunfig.unit.toml <file>`
exits 1 ("filters did not match any test files") for a file the unit config leaves out — a perf, integration, SIT or
realworld test, a `scripts/` test, a tool package's tests — which reads as a failure though the file passes under its own
runner. The wrapper reads the bunfigs, and for such a file prints "not in this config" with the command that runs it and
exits 0; a file the unit config holds keeps Bun's verdict (and a configured file that runs 0 tests exits 1); a file no
config claims exits 1, because no job would run it.

The tiers exist as separate configs precisely so the inner loop stays fast: `task test:watch`
never compiles a binary. See [Taskfile Conventions](../taskfile/index.md) for the task surface
and [CI/CD](../ci-cd/index.md) for how these run in the pipeline.

### No test launches a real harness, and no test outlives its tmux server

On 2026-10-19 the dev box held 92 tmux servers left by test runs, some four days old, and three of
them ran the owner's real Claude Code — a leaked e2e daemon whose runtime wrapper ran `exec claude`
by name against the host `PATH`. Three rules now hold, and each has a mechanism behind it:

- **Fakes first.** A test that starts a session puts a fake `claude` and `codex` first on the
  daemon's `PATH` and names its harness explicitly (`FY_CLAUDE_BIN` / `FY_CODEX_BIN` or an absolute
  wrapper). The e2e fixture does it for every journey (`paths.harnessBin`).
- **The daemon refuses a real one.** A daemon whose `FY_HOME` is under a temporary directory, or that
  was started with `FERRETRY_TEST=1`, checks every pane launch: if the program, `claude` or `codex`
  resolves into a real install, the launch fails with `test mode refused to launch a real harness`
  (`packages/daemon/src/lib/tmux/harness-guard.ts`).
  In 5.0 the Terminals plugin owns this guard
  (`packages/plugins/terminals/daemon/adapters/tmux/harness-launch-guard.ts`), armed by the kernel's
  `hostFacts.launchGuard()`, and it is **stricter than today in two declared ways**. A launch whose
  environment sets its own `PATH` is refused whatever that PATH holds, because the value lives in a
  Vault handle the guard cannot read — and that is **every ferret with a Shells launch part**, since
  Shells always sets `PATH`. A launch with no search path at all is refused too. In both the runner refuses with
  `real_harness`, which Ferrets answers as a `409` (code `refused`) whose reason ends "and set no PATH
  of its own, before it starts a session". So an armed SIT
  that starts a ferret must not give it a shell or a `PATH` env part: put the fake `claude`/`codex`
  first on the daemon's `PATH` instead. Judging a shell-backed launch on its real PATH waits for a
  kernel-side resolve (the `GAP(kernel)` line under `terminals` in `ports-pending/`).
- **A leak fails the run.** `scripts/ci/test.sh` and the `task test*` targets run every unit, int and
  SIT invocation through
  `scripts/test/swept.sh`, which gives the run its own `TMPDIR`, exports `FERRETRY_TEST=1`, and kills
  — then fails on — any tmux server still running under that directory when the run ends. The e2e
  runner does the same for its run root. Killing is by process (`scripts/test/tmux-sweep.ts`), not by
  socket, because a leaked server usually outlived the socket file its test deleted. A run whose test
  process died on a signal (a Bun crash) is already red and never reached its teardown, so its
  leftovers are swept and reported as the crash's, not as a fixture leak. A fixture that
  creates a tmux socket still kills its own server in `afterAll`/`finally`; the sweep is the net, not
  the cleanup. A fixture that also booted a daemon on that socket waits for the daemon to EXIT before
  `kill-server`: tmux 3.6a, told to exit in the same instant a daemon's control client loses its
  daemon, keeps both the server and the client running for good. The daemon's exit is not enough: its
  control client detaches a moment AFTER it, so the fixture also waits until no client of the socket is
  left before `kill-server` (a client still there after 10 s is killed and named)
  (`packages/cli/tests/integration/support/supervised-daemon-teardown.ts` owns that order).
- **A silent run is killed and described.** `scripts/ci/test.sh` runs the unit and integration
  `bun test` under `scripts/test/stall-watch.ts`. If the run prints nothing for
  `FY_TEST_STALL_SECONDS` (default 300), a test is wedged or the finished run is not exiting. A test
  whose main thread is stuck in a synchronous call cannot fire its own timeout, because the timer runs
  on that thread. The watchdog prints the last line, the live processes and each thread with what it
  waits in (a `Worker` is a thread), then kills the tree and exits 124. A file that keeps printing but
  runs past `FY_TEST_FILE_SECONDS` (default 1800 s, from its `<path>.test.ts:` header) is ended the
  same way and named (`FILE TIMEOUT`); in an integration group the files that had not started then run
  in a fresh process (`scripts/ci/test.sh`, `run_continuing`).
- **No `Bun.gc(true)` in the test process, and no measured threads either.** `Bun.gc(true)` is
  synchronous. On 2026-10-29 it wedged the daemon integration group twice, in two different files.
  Each time it ran just after earlier files had terminated real `Worker`s, and `terminate()` returns
  before the thread has gone. So a test that forces a collection, or starts real `Worker`s to measure
  them, does it in a child process with a kill deadline: `tests/integration/support/worker-rss.ts`,
  `session-worker-rss.ts` and `parse-window-finalization.ts`. The runner process is shared by every
  file in the run. Wedged there, it takes the whole group down and no timeout can end it; in a child,
  the test kills it and fails with the reason.

### No test runs inside the agent session that started it

On 2026-10-29 every live agent on the dev box lost its pane in the same two seconds while agents were
running the integration tier from inside their own panes. An agent's pane carries the live daemon's
`FY_HOME` (the owner's real state home) and a `TMUX` naming the server every agent on the machine
runs under; a suite started there inherits both, a fixture that "restores the previous `FY_HOME`"
hands the real home back to whatever a timed-out test is still running, and any `tmux` without `-S`
reaches the live server. Three rules hold:

- **The session is shed first.** `packages/daemon/tests/support/ambient-session.ts` removes `FY_HOME`,
  `TMUX`, `TMUX_PANE` and the `FY_SESSION_*`/pack variables before any test file loads — from the
  preload every `bunfig.*.toml` names, and again from the integration support modules so a suite
  started without its preload (`bun test tests/integration` inside a package) is shed too. What they
  named is recorded in `FY_TEST_PROTECTED_PATHS`, with the account's default state home, and a run
  whose `TMPDIR` lies inside one refuses to start.
- **A teardown touches only what is disposable.** Before a socket is killed or a root removed,
  `assertDisposable` requires it strictly inside a temporary directory and clear of every protected
  path. `scripts/test/tmux-sweep.ts` refuses such a root with exit 2 and kills nothing, and never
  sweeps a server whose socket resolves into a protected path.
- **Never by pattern.** Test code kills by pid, or a tmux process whose argv names `-S` and its own
  socket verbatim — never `pkill`/`killall`, which match every command line on the machine
  (`scripts/validate/no-pattern-kill.sh`).
- **Never a fixed port.** An integration or SIT test serves on port 0 and reads the real port back; a literal
  port collides with another parallel stream and can name a real daemon on a dev box
  (`scripts/validate/integration-fixed-ports.sh`, with an allow list for files that only hold a string a fake answers to).

The product keeps the same line: `fy daemon stop`'s escalation is `systemctl --user kill
--kill-who=main`, because the unit's control group also holds the tmux server, and a kill of the whole
group ends every agent.

---

## Settle before you match, in a concurrent file

Bun 1.4.4 runs `.rejects` / `.resolves` by re-entering the event loop inside the matcher. The nested wait overwrites the
ready list the outer loop is walking, and a child's one-shot pipe close is lost: a git process another case started has
exited, but its read never settles until a timeout (13 of 16 runs hung with the raw matcher, none of 8,000 with the
promise settled first). It needs overlap, so it lives in files that run cases concurrently. In a file with `.concurrent`,
hand the matcher a promise that has already settled:

```ts
import { settled } from '@ferretry/kernel/testing';
await expect((await settled(startFerret(draft))).promise).rejects.toThrow('fetch failed');
```

Pass a promise, not a function. `scripts/validate/settle-before-match.sh` refuses a raw `.rejects` / `.resolves` in such a
file, naming `path:line`; `settle-before-match.allow` lists a file another change is making serial. Bun 1.5.0 fixes the
loop, and the helper and the gate go with that bump.

**Beside a real worker thread the same holds in a serial file, and no gate sees it.** While Bun waits inside the matcher it may
hear no answer of the thread until a timer wakes it: a database call then ends as "did not answer in time" after 2 s, and a
matcher that takes any error is green for the wrong reason. Await the refusal plainly and look at its cause.

## Quick Checklist

**Unit tests:**

- [ ] AAA phases marked with comments
- [ ] Variable names: `subject`, `input`, `expected`, `actual`
- [ ] Multiple cases (triangulation), not one lucky example
- [ ] Doubles that record, for side effects
- [ ] Deterministic — no random values, no real clock
- [ ] Fast — no sleeps, no real IO
- [ ] Lives in `tests/unit/`, credited against `src/lib/**`

**Contract tests:**

- [ ] Written against the interface, not an implementation
- [ ] The same contract runs against every implementation
- [ ] Failure means LSP was violated

**Integration tests:**

- [ ] One adapter plus its real collaborator
- [ ] White-box: asserts on what the adapter actually does
- [ ] Doubles anything beyond the adapter under test
- [ ] Asserts no wall-clock speed, memory or rate (that is a realworld test)
- [ ] Lives in `tests/integration/`, credited against `src/adapters/**`

**Realworld tests:**

- [ ] The outcome depends on the machine (a speed, size or rate), not only on the code
- [ ] Same path and file name as the integration test it was split from, if any
- [ ] Lives in `tests/realworld/`; it files an issue when it fails and never gates a merge

**SIT:**

- [ ] Journey written against the `CliDriver` seam, not a driver
- [ ] Asserts only on `{ code, out, err }`
- [ ] Passes identically under both drivers
- [ ] Binary name derived from `package.json`, never hardcoded
- [ ] Judged on behaviour, not on a coverage number

---

## Language Implementations

- [Testing in TypeScript](languages/typescript.md) — `bun:test`, `should`, doubles, and the
  driver seam

## Related Articles

- [Software Design Philosophy](../software-design-philosophy/index.md) — the foundational "why"
- [SOLID Principles](../solid-principles/index.md) — LSP, which contract tests verify
- [Stateless OOP and Dependency Injection](../stateless-oop-di/index.md) — how code becomes testable
- [Three-Layer Architecture](../three-layer-architecture/index.md) — why the ledgers split where they do
- [Contracts](../contracts/README.md) — the release-contract gates
- [Taskfile Conventions](../taskfile/index.md) — the commands above
