# Model catalogs

Every login offers a curated list of models: an Anthropic login offers Opus, Sonnet and Haiku, a GLM
login the GLM coding models, a DeepSeek login DeepSeek's. The list, its labels, its tiers and the
reasoning efforts each model takes come from one **model catalog** per provider. Every model picker
reads it: the composer's chip, Info › Runtime, the new-session form, Settings › Warden and a lessons
scan. So does the launch: Claude Code's tier slots (`/model opus|sonnet|haiku`) are pinned to the
catalog's models, so a slash command and Ferretry's picker always land on the same model — and a Codex
runtime on a third-party provider is given the catalog as the list its own `/model` picker offers
(§ Codex's own picker).

## What a catalog says

One YAML file per provider, `packages/plugins/logins/daemon/data/models/<id>.yaml`:

```yaml
label: GLM / Z.ai
docs: https://docs.z.ai/devpack/tool/claude # the provider's own model documentation
verified: '2026-10-18' # when it was last checked there
unverified: [] # each fact that could not be confirmed, in a sentence
customIds: false # true: the picker also offers "Custom id…"
claude: # what Claude Code is given
  tiers: # Claude Code's tier slots, pinned
    opus: glm-5.3
    sonnet: glm-5.3
    haiku: glm-5.3-flash
    # subagent: …  (CLAUDE_CODE_SUBAGENT_MODEL)
  models:
    - id: glm-5.3
      label: GLM-5.3
      tier: best # best | balanced | fast — how the picker groups it
      context: 1000000 # tokens
      efforts: [low, high, max] # the efforts it takes; leave it out for none
      defaultEffort: max
      default: true # exactly one per half: what a runtime launches with
    - id: glm-5.3-flash
      label: GLM-5.3-Flash
      tier: fast
      context: 1000000
      reasoning: true # it thinks, but its effort cannot be set
codex: # what Codex is given, the same shape without tiers
  models: []
```

- **Halves.** A catalog lists models per harness: `claude:` and `codex:`, and the newer `gemini:`, `copilot:`,
  `opencode:` and `kiro:` (Gemini CLI, GitHub Copilot CLI, OpenCode, Kiro CLI). At least one is required, every half has the same
  shape (one default, tiers only on `claude:`, a context `suffix` only on `claude:`). The newer halves are data
  only for now: no preset or picker reads them until the harness plugins land. Registry that only have a newer
  half: `google-gemini` (`gemini:`, `opencode:`), `github-copilot` (`copilot:`), `kiro` (`kiro:`, only `auto`: Kiro's own list needs a sign-in), `xai` and
  `mistral` (`opencode:`).
- **The `fable` slot is read, not written.** Claude Code asks for `fable` under Claude's own name unless
  `ANTHROPIC_DEFAULT_FABLE_MODEL` says otherwise, so a login on a list that is not Claude's pins it: to the list's own
  Fable when it holds one (the first model that is a Claude Fable by its name, as OpenRouter and Vercel list one), else to the
  model of its `opus` tier, else its `sonnet` one, unless that is itself a Claude name: then no line is written, as before,
  because Opus is never given in silence. The catalog file names no `fable` tier, so an older version reads the same
  file. Claude's own key and the three clouds that serve it get no line. A person's own `fable` always wins; their own `opus`
  moves `fable` only where `fable` is the opus model. A list from the net (or a person's own file) that is older than the
  program names no Fable, so there no line is written, as before, until a list with it is read.
- Every id in a catalog was read on the provider's own documentation or on models.dev **the day `verified:`
  says**; an id nobody could confirm is left out, never guessed. Each catalog's `docs:` is its source.
- **Context windows.** `context:` is the model's FULL window in tokens and the one place a listed number is written. Every
  reader (the launch's compact-at check, a move's downgrade check, the move screen) asks the ONE function `windowOf`
  (`packages/core/ferrets/contract/context-window.ts`), which answers in this order: (1) the OWNER's own number, set as
  `ownContext:` on the model in a machine's `config/models/<id>.yaml`; (2) the number the harness reports each turn;
  (3) `context:` here, or a `[1m]` selector's million; (4) otherwise the window is **unknown** — there is no default, and
  a model that states none is never read against a guessed 200,000. Readers use the USABLE part: the whole window, except
  on Codex, which lets a conversation use 95 % (`gpt-6.1-sol` and `gpt-6.2-sol` are listed at 500,000 and report
  475,000). A list must never claim more than the harness gives. An `ownContext` above the list's usable window is a loosening: written by anyone but the owner it is held for the owner's confirmation ([config-files.md](config-files.md)); lowering it applies at once.
- `suffix: "[1m]"` on a Claude Code model is the context suffix the provider tells Claude Code to use;
  it is part of the value the picker sends and the wrapper passes (`--model deepseek-flash[1m]`).
- A tier slot holds a model id, optionally with a context suffix, and must name one of the half's models.
- `detect: ollama` marks a local server whose own model list the daemon reads (§ Local models).
- `retires: '2027-01-31'` on a model is the day its provider retires it, when the provider has announced one.
  `GET /v1/models` carries it, with the model's `note` and its list price (input and output, USD per million
  tokens).

The check is the fleet library's zod schema (`packages/fleet/src/lib/models/schema.ts`), the same one
`fy config schema models` prints. The test suite refuses a build in which any provider preset lacks a
catalog, a half has no models or more than one default, or a tier slot names a model that is not there
(`packages/fleet/tests/unit/models.test.ts`).

## Which catalog a login reads

- A **sign-in** login reads its CLI's maker: Claude → `anthropic`, Codex → `openai`.
- An **environment** login reads the catalog its preset names (`catalog:` in
  `packages/fleet/presets/<id>.yaml`, [provider-presets.md](provider-presets.md)). An existing login
  follows its preset's catalog automatically; nothing is migrated, because a login only names its preset.
- A login made by hand, with no preset, reads none: its runtimes offer their profile's model set, as
  before catalogs.
- **A third-party id in a model set** (`kimi-k3`, `glm-5.3`, `deepseek-…`) is neither Claude's nor Codex's, so
  it fits whichever CLI the runtime's login drives. Only an id known to be the other CLI's (`gpt-…` on Claude)
  keeps a set off a runtime. When a profile stacks sets, the later one wins, so `[claude-default, kimi-models]`
  launches `--model kimi-k3`.

## What a runtime gets

Decided at apply time by one pure function (`packages/fleet/src/lib/models/runtime.ts`), so the
manifest, the wrapper and the runtime list can never disagree:

- **The models** are exactly the catalog's for the runtime's CLI. The profile's model set no longer
  chooses the list (a profile is shared by logins on different providers), but **its default wins** when
  it names one of the catalog's models, by id or by a tier alias (`opus`).
- **Which default wins on Claude's own models** (a sign-in, or a key of Claude's maker): a model a `--model` flag or an
  `ANTHROPIC_MODEL` of the login or the profile fixes, shown exactly as written; then the model set the person chose for the
  runtime; then the `model` in their own Claude settings; then the model set Ferretry ships. The winner is the published default,
  by the exact name a start uses. A `[1m]` in a model set or the settings is dropped where the list says the model holds a million
  tokens by itself (the window stays the same, and Claude Code sends no beta switch); where the window is smaller or not stated,
  the marked name is a row beside the plain one. A model the list does not know gets a row of its own.
- **The tier pins** are set in the wrapper's environment (`ANTHROPIC_DEFAULT_OPUS_MODEL`,
  `ANTHROPIC_DEFAULT_SONNET_MODEL`, `ANTHROPIC_DEFAULT_HAIKU_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL`). A pin
  REPLACES the login file's value for that variable — that is how a login made before a model changed
  picks the change up — except for a variable the login's preset declares as the person's to fill in
  (Microsoft Foundry's deployment names), which stands. A profile's own settings environment still wins
  over both.
- **The launch** hands these names on for Claude Code on another company's key (`packages/plugins/runtimes/daemon/lib/launch-model.ts`):
  every start, helper, copy, resume and restart carries the runtime's own model as `ANTHROPIC_MODEL` and the tier pins above, as
  variables, never in the ferret's record. A model the ferret names (`--model`) wins, and so does `ANTHROPIC_MODEL` on the login
  or in the profile. A resumed conversation stays on the listed model it was switched to. The names come from the published fleet, which is
  published again when a tool was installed (a key can be saved before its tool is there). A start on another company's key whose
  runtime is still not published is refused in a sentence and asks for a publish; it never goes out without a model.
- **A new ferret on Claude's own models** starts on exactly the default the list shows: Ferretry writes it as the `model` of the
  settings file it makes for that ferret. It is not a variable, because one would beat a project's own `.claude/settings.json` and
  move a resumed conversation. So a model named for the ferret wins, then a project's settings, then this default; a resume or
  a restart is handed none and stays on its model. Left alone, Claude Code reads `opus` as the version IT knows: 2.1.353 ran Opus 5.5
  where the list said 5.6. Ferretry does not know which models a sign-in may use, so a refused model is
  said by Claude Code itself in the conversation, and nothing is put in its place. Claude on a cloud (Bedrock, Vertex, Foundry)
  is left to Claude Code.
- **The efforts** a picker offers follow the model in force: its `efforts`, or none at all for a model
  that has none. A Warden investigation offers the Warden's levels (`low`, `medium`, `high`) that the
  model takes. A login with no catalog keeps Claude Code's own levels.
- **Custom ids** (`customIds: true`): the picker offers "Custom id…", and the daemon accepts any one-word
  id for an in-session switch on that login (the same grammar as a catalog id).

The daemon republishes the fleet — rewrites the wrappers and the manifest, writes no configuration file —
whenever what a catalog makes the runtimes offer would change: when it starts with a newer built-in
catalog, when another published catalog or local model list is in effect (`logins.models-changed`), and whenever the
configuration files are reloaded. A manifest that would read the same is left alone.

**The first moment after a start.** The daemon publishes at once, before the published catalog has been read: until then only
the built-in catalogs are known, and they may name models a login does not have. So for 3 seconds at the most, a publish the
daemon makes takes a runtime's model values (its list, default and tier pins) from its last published row wherever the login
still reads that row's catalog and only the built-in one is known (`daemon/lib/models/last-row.ts`). All else is written fresh:
the login, its address, the settings, and every model a file names. A runtime with no row, a login that became another
company's and a catalog file of the machine's own are derived as at any other time. An Apply in that moment writes the rows it
showed. An automatic resume after a restart waits for the first publish, so it runs on what was edited while the daemon was off.

## Codex's own picker

Codex lists the models in ITS catalog — the OpenAI models it ships — in its in-chat `/model` picker and
over its app-server, which is also where Ferretry's composer chip reads a live Codex session's choices
from. It knows nothing of what DeepSeek, Kimi or OpenRouter serve, so a runtime on one of those logins
used to offer GPT models its provider cannot run.

A Codex runtime whose login reads a catalog of someone else's models is therefore launched with
`-c model_catalog_json="<home>/.fy/codex-model-catalog.json"`, a file the apply writes from the login's
catalog (`packages/fleet/src/lib/models/codex-catalog.ts`). Then, in every place that asks Codex:

- Codex's `/model` picker lists exactly the catalog's models — by label, with the catalog's efforts per
  model and a one-line description (tier, context window, note);
- the composer chip lists the same set, since it reads the same app-server, and adds the catalog's tier
  grouping;
- the multi-agent tool's "available model overrides" name those models rather than OpenAI's;
- the context window and default effort in the catalog reach Codex, so its context meter and
  auto-compaction use the model's real window;
- Codex stops warning that it has no metadata for the model.

The model the runtime launches with is listed first, because Codex calls its first model the default.
A switch from either place lands on the same model: the chip drives Codex's own picker by the name the
row carries (the catalog's label), and the switch is confirmed the way it always was, by what the session
reports back (`thread_settings_applied`). A model with no efforts is switched to by its row alone; the
chip sends it without an effort.

**What the file carries.** Once a model has an entry, Codex stops using its fallback metadata for it and
the entry's `base_instructions` is the model's whole system prompt. Every other field therefore repeats
what Codex uses for a model it has no entry for, and the prompt is the one Codex sends in that case
(`packages/fleet/codex/default-instructions.txt`). Measured on Codex 0.145.0 and 0.156.1, the request a
runtime sends is byte-identical to the one it sent without the file — the system prompt, the tools —
except that the reasoning effort is now sent and the sub-agent tool names the right models. Borrowing an
OpenAI model's entry instead would give a DeepSeek model GPT's persona and code-mode-only tools.

**What gets no file.**

- A **sign-in** login, and a catalog of models Codex ships (`openai`, `azure-openai`): Codex's bundled
  entries are richer than anything written here, and a ChatGPT account's list is refreshed per account.
  They keep Codex's list; the catalog adds the label and tier in the chip as before.
- A login with no catalog, and a catalog whose models the login cannot use.
- A runtime whose profile settings already name a `model_catalog_json`: the person's own file is theirs,
  and it is also the way out should a future Codex ever refuse the file Ferretry writes.

**When it is written.** By every apply and republish, in the runtime's `.fy/` folder (Ferretry's own
corner, swept down to what the apply writes), and pointed at by its wrapper. The manifest publishes the
file's format (`codexCatalog`), so a machine that updated Ferretry rewrites its wrappers the first time
the daemon starts, without anyone editing a login. Changing what the renderer writes means bumping
`CODEX_CATALOG_FORMAT`; a test pins the text and fails until it is bumped.

**Keeping it valid.** Codex refuses to START on a catalog file it cannot parse, and ignores keys it does
not know, so the file carries the union of the keys the measured Codex versions require. After bumping
Codex, run both:

- `bun scripts/local/check-codex-model-catalog.ts --codex <codex>` — renders every built-in catalog's file
  and asks that Codex to load it and list the catalog's models, in order, with their efforts;
- `bun scripts/local/refresh-codex-default-instructions.ts --codex <codex>` — re-measures the system
  prompt Codex sends for an unknown model (against a local server, no account) and rewrites the file.

## Changing the list

The Anthropic catalog defaults to **Opus 5.6** (`claude-opus-5-6`), with 1M context, `medium`
default effort and `low`, `medium`, `high`, `xhigh`, `max` efforts. Sonnet 5.6 is listed with the same
context and efforts, but the Sonnet tier stays on 5.5. Opus 5.5 stays selectable, and Fable 5.2 is also listed.
The [model overview](https://platform.claude.com/docs/en/models/overview) and
[effort guide](https://platform.claude.com/docs/en/build-with-claude/effort) confirm these facts
(checked December 21, 2026). Mantle keeps Opus 5.5 because its model list does not yet name a 5.6 id;
each catalog's `unverified:` records platform-specific availability and price gaps.

**For everyone:** edit `packages/plugins/logins/daemon/data/models/<id>.yaml`, check it against the provider's documentation,
update `verified:` and `unverified:`, and merge. Every paired daemon follows it within hours, without a release (§ Live updates).

**On one machine:** write `$FY_HOME/config/models/<id>.yaml` with the same shape (start from the
repository's file). It is a configuration file like any other — checked, last good wins, reported in
Settings › This machine › Files — and it **wins over the published and built-in catalogs of the same id**. A file with
a new id is a catalog for a preset of the machine's own (`catalog: <id>` in its preset file).

## Live updates

A model list changes without a release: Ferretry publishes the catalogs with the hosted app, and every
paired daemon follows them.

**Publishing.** The hosted app's build (Logins' `packages/plugins/logins/scripts/publish-model-catalog.ts`, chained by `packages/app`'s `bun run build` and run by
`pwa-pages-v5.yaml` on every push to `rebuild/preview`) writes two files beside the app:

- `https://ferretry-v5.pages.dev/catalog/version.json` — `{ "version": N, "digest": "<SHA-256 base64url>" }`;
- `https://ferretry-v5.pages.dev/catalog/models.json` — `{ "version": N, "registry": { … }, "prices": { … }, "catalogsV2": { … }, "suggestions": { … } }`,
  every `packages/plugins/logins/daemon/data/models/*.yaml` as JSON, with each model's price moved into `prices` (§ Prices),
  the catalogs with a newer half in `catalogsV2` and a trimmed models.dev snapshot in `suggestions` (§ Suggestions).

`N` is the number of commits that changed `packages/plugins/logins/daemon/data/models/`, so it moves exactly when a catalog
does (the Pages build checks out the full history for it, and fails rather than publish from a shallow
one). Both files are listed in the app's **signed release list** ([pwa-release-signing.md](pwa-release-signing.md)),
so `catalog/models.json` carries the same Ed25519 signature the app's own files do — no second key.

**Following.** A daemon reads `catalog/version.json` and compares its version and digest with the verified catalog it holds:

- **both equal** — nothing else is downloaded;
- **different, or no digest** — it reads `catalog/models.json`, `release-manifest.json` and `release-manifest.sig`,
  and takes the catalog only if the signature verifies with the release key compiled into the daemon
  (`packages/app/release-signing-key.pub`) and the signed list names the catalog's exact SHA-256. A
  catalog in it that does not check is left out on its own; anything else wrong refuses the whole
  update, and the catalog held — or the built-in one — stays in effect.

A taken catalog and its exact signed release list, signature and catalog bytes are kept in the state home
(`state/model-catalog.json`). A restart verifies that proof again against the compiled release key before using
either curated catalogs or discovery. Missing or invalid proof is refused with a reason; built-in catalogs remain
available. The daemon then republishes the fleet, so every runtime's models, default and
tier pins move with it.

**GAP:** the 5.0 daemon keeps the catalog in `state/logins/models.json` WITHOUT its proof, so a restart refuses it and starts
from the built-in catalogs until it has read the published one again; with no network it stays on them.

**When it checks.** At boot, and then every hour (Logins' `logins.catalog-check` job, which replaced the lazy six-hour
check a read of the catalogs used to start). `fy login models refresh` checks now. A check is plain GETs with no credential and
no inference.

**Precedence.** `config/models/<id>.yaml` > the published catalog > the built-in one, per id.
`fy login models list` shows which is in effect for each model, and the one a login reads is the one it shows.

**Switches.** `FY_MODEL_CATALOG=off` follows no published catalog; `FY_MODEL_CATALOG_ORIGIN=<origin>`
reads it from another origin (a self-hosted app built from this repository). Every test tier runs with
`FY_MODEL_CATALOG=off`, `FY_LOCAL_MODELS=off`, `FY_RELAY_DIRECTORY_ORIGIN=off` and `FY_UPDATE_CHECK=off` (`packages/core/kernel/tests/support/offline-guard.ts`,
preloaded by each `bunfig.*.toml`), and refuses any in-process fetch or socket to the hosted relay. A test that boots a real
`fyd` starts it through `testDaemon` (`packages/core/kernel/testing/test-daemon.ts`), which preloads the same guard in the
daemon and makes it exit once the test process is gone, even if that process was killed.

### How to update the model list

1. Edit `packages/plugins/logins/daemon/data/models/<id>.yaml`: check each id against the provider's documentation, update
   `verified:`, and say what you could not confirm in `unverified:`.
2. `bun test packages/fleet/tests/unit/models.test.ts` — every preset must still have a catalog with
   models, exactly one default per CLI, and tier pins that name its models.
3. Merge to `main`. The Pages deploy publishes the new version within minutes; each daemon takes it at
   its next check (at most an hour, or now with `fy login models refresh`). The next release also builds it
   in.

## The signed model feed

A model id changes in a picker without a release, and without anybody editing a file: one hourly job publishes what each
provider is seen to serve, and every daemon follows it. It is **ids only**. It carries no tier, default, effort, label or
price, so the curated catalogs above stay the only place a model is described, and a feed id is never adopted as a default.

**Publishing.** `.github/workflows/model-feed.yaml` runs about once an hour from `rebuild/5.0-after` (and by hand with
`workflow_dispatch`). It never runs on a pull request.

**Why it keeps its own clock.** GitHub fires a `schedule` only from the default branch's copy of a workflow, and nothing changes
on `main` until 4.x retires. So every run's `clock` job waits on the environment `model-feed-clock`, whose 60-minute wait timer
holds it with no runner and no billed minutes (wait timers are free on a public repository), and then dispatches the next run
on the same branch with the run's own token (`packages/plugins/feed/scripts/clock.sh`). A push to the branch registers the
workflow and restarts a stopped clock. Nothing runs by itself before set-up has published once, so there are no red runs in
between. Two clocks become one: a clock that finds another run still waiting, or another dispatched run created in the last
5 minutes, stops. A floor stops a runaway: a clock whose run started under 50 minutes ago (the wait timer was lost) fails red
instead of dispatching.

Four jobs, so no secret meets code it should not:

- `poll` reads models.dev's `api.json` and OpenRouter's public list, both keyless (`packages/plugins/feed/scripts/poll.ts`), and
  writes the **unsigned** feed as an artifact. It holds no secret and no provider key. A keyed list stays on the machine that
  owns the key (§ Live model list).
- `sign` runs in the protected environment `model-feed` and **installs nothing** (plain `node`, a script that imports no
  package: `scripts/sign.ts`, run with `node --experimental-strip-types`, so any runner node from 22.6 works), the same custody as the app release key ([pwa-release-signing.md](pwa-release-signing.md)).
  It re-checks every rule (id grammar, at most 2,000 ids, the schema, a sequence above the live feed's, an expiry of now + 7
  days) and signs RFC 8785 canonical JSON with Ed25519. It passes the site on only when the lists changed, or when the live
  feed has under three days left (an unchanged list is signed again so it never reads as old).
- `deploy` holds the try app's Pages token (the environment `pwa-deploy-try`, which already admits `rebuild/5.0-after` alone), has
  no checkout, and uploads the two files to its own Pages project, `ferretry-feed` (https://ferretry-feed.pages.dev), so a feed
  deploy cannot touch the app. Its environment sets `deployment: false`, so the hourly uploads stay out of that environment's
  deployment list; GitHub documents that such a job keeps full access to environment secrets.
- `clock` holds no secret. Its token may dispatch and read this repository's workflow runs, nothing else.

The three environments (`model-feed`, `model-feed-clock`, `pwa-deploy-try`) admit `rebuild/5.0-after` and nothing else
(`scripts/validate/release-guards.sh` § 4c holds the workflow to it). When 5.0 moves to `main`, the workflow, the guard and the script's `feed_branch` move together.

**Following.** The Feed plugin's kernel job reads `feed.json` at boot and every hour; Refresh joins the same read.
A feed is taken only when a compiled public key signed exactly that document, its sequence is not lower than the one held, and
it has not expired. Anything else keeps the feed already held and says why in one sentence ("model feed unverified: …; kept
the list from 3 h ago"). `fy feed status` and `fy feed refresh` say the same, and **Settings › This machine › Model list**
shows the last read, its age and that sentence beside a **Refresh** button. Refresh also checks the published catalog, and
where the caller may configure the machine it reads each login's own keyed list again (the existing forced read).

**In a picker.** Logins reads `feed.models(<catalog id>)` for any login with no list of its own (a sign-in, or a key whose
provider lists nothing), so the picker's existing "New from <provider>, not reviewed" rows work for every login, keyless. A
feed list is never complete, so it never marks a curated model "not offered to this key"; a keyed list the login holds wins.
A build without the Feed plugin behaves as it always did.

**A login with no list of its own, in the built-in agent and OpenCode.** A login whose Test is not a model list (z.ai's is a quota
read) records none, so its catalog answers instead, and only where the catalog describes what the login really reaches. The
built-in agent lends a tied preset's catalog (today `zai-glm`) to a login only while the login's resolved address is that
preset's own host (`api.z.ai`, over https); a login pointed at another endpoint offers its live list and the plan's default and nothing
else. The catalog's own default stays the default when the plan names none. OpenCode, with no models.dev discovery, offers the
hosted catalog's models as `<provider>/<id>` only to a login that gives OpenCode its own provider key (its `opencode:` half, or the
one whole reference its preset maps); a login without one lists nothing, with or without discovery. Ids that normalise to the same
`<provider>/<id>` are one choice.

**A build with no key.** Until the script below has run and the key pull request is merged, the daemon says
"model feed not set up on this build: no key compiled in", asks nobody, and keeps the curated lists. It never accepts an unsigned feed.

### Set up the key (once, no owner step)

The owner does nothing. **britnee**, or any agent with the owner's `gh` login, runs `scripts/local/bootstrap-model-feed.sh` once,
after the workflows are merged (`--dry-run` first prints every step and calls nothing). The private key is never held by a
person or an agent. Five lines:

1. The script makes the two feed environments (`model-feed`, `model-feed-clock`), each locked to `rebuild/5.0-after`. It sets rules only, never a secret, and never touches `pwa-deploy-try`.
2. It makes a one-time RSA transport key and dispatches `model-feed-key.yaml` (`mode=seal`). CI makes the Ed25519 key, seals it to the `model-feed` environment's own secrets key (pinned in that workflow, not an input), wraps the result for the transport certificate and prints it. It also publishes the **public** key as an attested artifact.
3. The script unwraps the blob, which only GitHub can open, and stores it as `MODEL_FEED_SIGNING_KEY` through stdin.
4. **The public key comes only from that attested artifact.** The script verifies the attestation and reads the key from the file. Nobody types or pastes it, so nobody can swap in a key made elsewhere.
5. A `mode=verify` run, in the `model-feed` environment, signs a fixed challenge with the stored key and checks it against the attested public key. Red if it does not verify. The script then opens the key pull request as a **draft**. A second `verify` run checks that the pull request changes exactly one `FEED_KEYS` line, to exactly that key, posts the commit status `model-feed-key/verified`, and only then marks it ready.

**The first run stops at step 2, once.** Step 1 creates the `model-feed` environment, and every environment has its own secrets
public key, so the key pinned in `model-feed-key.yaml` can only be the one the environment gets when it is made. The script says
so, prints the `gh api repos/<owner>/<repo>/environments/model-feed/secrets/public-key` command a reviewer runs to check it, and
stops. One small pull request pins that key (never the script: a pin comes through review); the second run goes through.

Last, the script starts the first publish when no feed is live. That publish creates the Pages project and starts the clock.

**One conditional owner step, not expected.** The first publish creates the `ferretry-feed` Pages project with the try token. If
Cloudflare refuses (the job says "the try token may not create Pages projects"), create a Pages project named `ferretry-feed`
once (dash › Workers & Pages › Create › Pages › Upload assets) and run the first publish again. The try token already deploys
Pages and Pages Edit covers project creation, so this is a fallback only.

**The key pull request is merged as usual**, once it shows `model-feed-key/verified`. A build with no compiled key signs with any key,
so the first publish does not wait for it; a daemon takes the feed once its build carries the key.

If the script stops midway, run the job by hand: `gh workflow run model-feed-key.yaml --ref rebuild/5.0-after -f mode=seal -f transport_cert=<base64 PEM>`.

### Rotating the key

Run `scripts/local/bootstrap-model-feed.sh --slot next --force`. Its key pull request puts the new key in `FEED_KEYS.next`; ship that release. Once the new build is
what daemons run, swap `next` into `current` and run the workflow. Until a daemon holds the new key it refuses a feed signed by it.

## The newer halves and the published document

A daemon older than the `gemini`, `copilot` and `opencode` halves reads every published catalog with a strict
schema, so one unknown key would make it refuse that catalog and fall back to its built-in one. The same trick
that carries prices therefore carries the halves:

- `catalogs` keeps **exactly the shape those daemons read**: only catalogs that have a `claude:` or `codex:` half,
  with only those halves. A test pins that this key is byte-identical to what it was before the newer halves.
- `catalogsV2` holds, **whole**, every catalog that has a newer half (a catalog with both kinds is therefore in
  both keys). A daemon that knows the halves reads `catalogsV2[id]` in place of `catalogs[id]`; when that entry
  does not check it falls back to `catalogs[id]`, and a catalog that exists only in `catalogsV2` is left out and named.
  A test pins that both routes give the same `claude` and `codex` halves, prices included.
- Old daemons read neither `catalogsV2` nor `suggestions` (the document schema ignores keys it does not know).
  A test parses a document with both under the old rules.

## Suggestions

`suggestions` is a **trimmed snapshot of models.dev**, the public model database, so a picker can offer "new from
<provider>" rows the curated catalog has not reviewed. It is information, never configuration: tiers, defaults and
efforts stay the curated YAML's, and a suggestion only ADDS a row marked "new / not reviewed"
(`suggestedModels` in `daemon/lib/catalog/suggestions.ts`). Nothing reads it yet; the live per-login list is the next step.

- **Shape:** `{ generated, sources: { modelsDev, litellm? }, providers: { <models.dev provider id>: { name, api?, env?, models: { <id>: { name, reasoning?, tool_call?, modalities?, limit?, cost?, status? (`alpha`, `beta`, `retiring`), release_date?, retires? } } } } }`.
  `cost` is the flat USD-per-million fields only. `env` is environment variable NAMES, never values.
- **Providers kept:** those Ferretry has a preset or a catalog for (`SUGGESTION_PROVIDERS`, 22 of models.dev's ~320).
- **LiteLLM** adds `retires` (LiteLLM's `deprecation_date`) where its entry matches a model id (bare, or under LiteLLM's prefix for that provider).
- **Same signature.** It sits inside `catalog/models.json`, whose SHA-256 the signed release list names — no second key.
  Measured 2026-11-23: the whole file is about 46 KB gzipped; a test holds it **under 300 KB gzipped**.
- **Only the build contacts models.dev and LiteLLM** (`https://models.dev/api.json` and LiteLLM's
  `model_prices_and_context_window.json` on GitHub raw: fixed URLs, no environment override). An owner's machine never does.
- **Untrusted data.** Both documents go through the suggestions schema: every string and list is capped, a row that
  does not check is dropped and named in the build log, and nothing from them reaches a default or a tier. That
  includes a model row past the per-provider cap (1,000) and a LiteLLM `deprecation_date` that is not a day: each is
  left out and named, never cut silently.
- **Bounded downloads.** Each of the two downloads is read at most **8 MiB** (several times either file today, so a
  runaway body stops the build and a normal one never meets the cap) and is refused before it is parsed: a declared
  length over the cap at once, a streamed body as soon as it outgrows it. models.dev over the cap is a source that is
  down (the committed snapshot below); LiteLLM over it costs only the dates.
- **When a source is down** (`packages/plugins/logins/scripts/suggestions-source.ts`): the build publishes the last
  committed snapshot, `daemon/data/suggestions/models-dev.json`, with a `::warning::` line. A fresh models.dev that lost
  a provider the snapshot has, or half of its models, is not believed either. LiteLLM down costs only the dates. No
  usable fetch and no valid snapshot fails the build — it never publishes an empty list, and an app deploy never
  waits on a third party. A snapshot is valid only when it reads whole and **every provider we keep holds models**:
  one provider with none is not a snapshot, so an offline build with it fails.
- **The budget is enforced on the final file, before anything is written.** The publisher gzips the finished
  `catalog/models.json`; over **300 KB** it publishes the committed snapshot instead (with a `::warning::` giving both
  sizes), and when that is over too the build fails loudly. A test of the committed snapshot alone would not catch a
  fresh fetch that grew (schema-valid rows reached 834 KB gzipped).
- **Refreshing the snapshot** is a PR: `bun run packages/plugins/logins/scripts/suggestions-source.ts --refresh`
  rewrites it with sorted keys and two-space indentation, so the diff reads line by line.
- **Versioning.** `version` still moves only when `daemon/data/models/` does. The digest covers the entire signed
  `catalog/models.json`, so a changed suggestions snapshot is taken at the next check even at the same curated version.

## Prices

Every catalog model may carry its **list price**, and analytics prices a session from it — the
"equivalent API cost" Insights shows: what the session's tokens would have cost at the provider's
published API price. It is never a bill. A subscription login (a Claude or ChatGPT sign-in) reads it as
exactly that, and a negotiated discount, a batch discount or a free tier is not in it.

```yaml
- id: claude-opus-5-6
  label: Opus 5.6
  price:
    provider: anthropic # whose billing rules apply: anthropic | openai | deepseek | moonshot | zai | minimax | alibaba | google | mistral | xai
    input: 4 # USD per million tokens, to six decimals
    output: 20
    cacheRead: 0.2
    cacheWrite5m: 5 # Anthropic bills a cache write by how long it is kept …
    cacheWrite1h: 8 # … so an anthropic price states both; every other maker states one cacheWrite
    # reasoning: 20   (only when it differs from output; every maker here bills thinking as output)
    source: https://platform.claude.com/docs/en/about-claude/pricing # https, no credential, no fragment
    verified: '2026-10-20' # the day it was read there
```

A maker that charges more for a very large request states it as `longContext` on the price (OpenAI's GPT-6 models: a request over
272,000 input tokens, cached input included, is priced WHOLE — input, cache and output — at the higher rates):

```yaml
price:
  provider: openai
  input: 8
  output: 40
  cacheRead: 0.4
  cacheWrite: 10
  longContext: { above: 272000, input: 16, output: 60, cacheRead: 0.8, cacheWrite: 20 }
```

The live session cost (Usage, `GET /v1/usage/cost`) prices each call at its own tier. Insights prices a whole session, so it still uses the short
rates, so a finished session whose prompts could hold a long request is under-counted THERE (the catalog's `unverified:` says so) and
says "at least": the row carries `costFloor: long_prompt` and a total that holds one is shown with `≥`. A price that changed while a
session ran is the same: the lower price stands and the row says `price_changed`. Not for Anthropic, whose cache writes are priced by lifetime.

**Every shipped model is priced, or says why not in one sentence.** A model with no list price carries `noPrice:` (a person reads it:
`gpt-oss` on Ollama "runs on your own computer"; Kiro Auto "bills credits"; a Mistral `-latest` alias "moves to the newest model"),
never both. Prices are read for ALL harness halves (`claude`, `codex`, `gemini`, `copilot`, `kiro`, `opencode`) and merged by model
identity, the maker's catalog first, so the same model in a gateway's or Copilot's list is not priced twice. Claude ids spelled with a
dot (`claude-opus-5.5`, GitHub Copilot's spelling) are aliases of the dashed id. `usage/tests/unit/analytics/default-models-priced-or-reasoned.test.ts`
refuses a model that is neither. Every assumption a price makes is in `unverified:` too: a long-prompt tier priced at its lower rate,
a cache write charged as input where a provider lists no cache-write price, an introductory price with an end date, a regional premium.
Copilot bills premium requests, not tokens: its models show the maker's list price as a value ("worth $4.10 at list price").

### Why every session read "Unpriced" before this

Analytics priced a session ONLY from the operator rates in `config/daemon.json`
(`analyticsPricing`), which default to empty — so on every machine nobody had typed rates into, every
session was `unknown_pricing_model`. With rates in place, four spellings and billing shapes decide
whether a session can be priced; the first was already handled, the other three were not:

- **`claude-opus-5-5[1m]`** — the selector's context suffix. Already removed by the shared model-identity
  rule (`packages/protocol/src/lib/analytics-model-identity.ts`), as is a dated revision
  (`claude-opus-5-5-20261001`, `…@20261001`).
- **Bedrock's `-v1:0`** — a Bedrock model version. It is now read as a revision too, so
  `us.anthropic.claude-opus-5-5-20261001-v1:0` is the identity `us.anthropic.claude-opus-5-5`. The
  region prefix (`us.`, `eu.`) is deliberately KEPT: a regional endpoint costs 10% more, and the
  `amazon-bedrock` catalog prices its `us.` ids at that rate.
- **Codex's reasoning tokens** (`gpt-6-astra`) — Codex reports them, and a rate with no reasoning price
  refuses such a session (`missing_reasoning_rate`). A catalog rate prices reasoning at `reasoning`, or
  at `output` when none is stated, because OpenAI bills reasoning as output.
- **Cache writes on a non-Anthropic maker** — an `anthropic` rate needs a session's 5-minute/1-hour cache
  write split, which a DeepSeek or Kimi endpoint behind Claude Code may not report. Naming every maker
  (`provider:`) instead of filing it under `anthropic` or `openai` charges those one `cacheWrite` price.

`packages/daemon/tests/unit/models/pricing.test.ts` prices a session for every priced fleet model under
each of those spellings.

### One row per model: the short tier names

A transcript may say `opus`, `sonnet` or `haiku` where another says `claude-opus-5-6`. Those three words
are the Anthropic catalog's tier slots (`tiers`), so they are **aliases of the model that catalog pins**:
`opus` prices and groups as `claude-opus-5-6`, and Analytics shows one row for it. Another catalog that
lists a model literally called `opus` (Microsoft Foundry does) does not make a second identity — only the
maker's own catalog decides what a tier name means (`anthropicTierAliases` in
`packages/daemon/src/lib/models/pricing.ts`; tests in `tests/unit/models/pricing.test.ts`).

### Unpriced is a gap in the evidence, not in the catalog

When a group reads "≥ $412.50 · 10 unpriced", the catalog had a rate for every one of its sessions. The
unpriced ones have no usable transcript (not found, unreadable, damaged, still being written), no model name
or incomplete token counts; the row says which, by count. The catalog's `validFrom` is 1970-01-01 by design —
a verified price is taken to hold back to the model's launch — so no session predates a rate's window.

### How a price reaches analytics

How a priced session is then queried — metrics, labels, ranges and the merge across machines — is
[the Insights query language](insights-query.md).

- **The same three sources, the same precedence.** A price lives in its catalog, so it follows the catalog:
  `config/models/<id>.yaml` > the published catalog > the built-in one, per catalog id. A machine's own
  copy of a catalog prices its models with whatever it says — including nothing. A published catalog
  that leaves a model unpriced (one published before prices existed, still held by a daemon, or a
  rollback to one) takes this build's built-in price for that same catalog and model; a published price
  still wins over it.
- **Published beside the catalogs, not in them.** `catalog/models.json` keeps `catalogs` in the shape it
  always had, with no `price` key, because a daemon older than prices reads every model strictly and would
  refuse the whole catalog. The prices travel in a top-level `prices` map
  (`{ "<catalog>": { "claude": { "<model id>": <price> }, "codex": … } }`) that those daemons never read
  and this one puts back on each model. A price that does not check is left off its model, never taking
  the catalog with it. Same version, same signature, same check schedule — no second fetch and no timer.
- **Operator rates win, per model.** The daemon's analytics pricing is the operator's rates ∪ one rate per
  priced catalog model, and a model any operator rate names — by id or alias — takes none of the catalog's,
  over any window. A model several catalogs list (Anthropic's ids are also the gateway's and Vertex AI's)
  takes its maker's catalog's price, else the first catalog's by id.
- **Provenance.** A catalog rate's source is `{ kind: 'model_catalog', catalog, sourceUrl }`, its
  `verifiedAt` the price's `verified` day, and it applies from the epoch with no end. An operator's
  `config/daemon.json` cannot hold one: only a daemon reading a catalog states that provenance.
- **Re-pricing.** The pricing catalog is read on every ingestion pass and its fingerprint is in each stored
  session's ingest signature, so a newer published price re-prices the sessions it changes on the next
  pass.
- **Settings › Pricing** lists the catalog prices no operator rate claims, read-only, with their source and
  verified day; **Override** starts a manual rate from one.

### How to update a price

Read the provider's pricing page, change the numbers, set `verified:` to today, and say in
`unverified:` anything the page did not confirm. `bun test packages/fleet/tests/unit/models-prices.test.ts`.
Merging publishes it like any other catalog change.

## Local models

A catalog with `detect: ollama` (the Ollama one) also offers what Ollama has **installed on this machine**.

**Reading.** `GET <address>/api/tags` — the same list `ollama list` prints — through the keyless, loopback-only
read a login Test makes (`ProviderProbePort`, a `local` plan): no credential, no cookie, no inference, nothing
spent. The address is `OLLAMA_HOST` in the forms Ollama itself takes (`127.0.0.1:11434`, `:9999`, `0.0.0.0`,
`http://localhost:12345`), or `http://127.0.0.1:11434`. **Only a server on this machine is ever read**: any
other address is answered `refused` and nothing is sent.

**When it reads.** Never on a timer. The daemon reads once at boot (so a fleet that starts with models
installed publishes them), and again when something asks: `POST /v1/models/local/refresh` — which the app calls
when Add a login or a login's settings opens, and from "Check again". Callers that arrive during a read share
it. The last answer is held in memory only, so a restart forgets it and the next read restores it.
`FY_LOCAL_MODELS=off` reads nothing (every test tier sets it; the answer is `disabled`).

**What it answers** (`LocalModels`): `state` — `found`, `none-pulled` (Ollama runs, nothing installed),
`not-running`, `unreadable` (something answered, not as Ollama does), `refused`, `disabled` — the models
(`id`, size, parameter size, quantization, family, when changed), one actionable `message`, and `pullCommand`,
the exact command that installs the catalog's default (`ollama pull gpt-oss:20b`). A server that is down is an
answer, never an error.

**What a runtime gets.** `runtimeModels` folds the answer in, so every picker and the launch agree:

- `found` — the runtime offers exactly the installed models, each marked `local`. The catalog still describes a
  model it knows (tier, context, efforts); a model it does not know is listed by id; a catalog model that is not
  installed is left out, because it could not launch. The default is the catalog's when installed, else the first
  installed model.
- any other state — the catalog's suggestions stay, and the runtime carries the snapshot (`models.local`) so a
  picker can say what is wrong and show the command.

Codex's own picker follows: the file written for the Ollama catalog (§ Codex's own picker) lists the installed
models too, so `/model` in a Codex session offers what Ollama has, not the two suggestions.

A read that changes what a runtime offers republishes the fleet (as a newer catalog does); one that does not
changes nothing.

## Live model list

An environment login whose provider documents a model list also keeps **the ids that list returned for this
key**, so a picker can say which curated models the key lacks and which models the catalog has not reviewed yet
(§ The picker below draws it; the rest of this section is the daemon half).

**Reading.** The request is the one a login's **Test** already sends, through the Vault's `authorizeFetch`: the
Vault puts the key on that one request to that one host and returns only the body. Logins never holds the key.
Only a Test that is **a free read at a path ending `/models`** is a model list (Anthropic, OpenAI, Azure OpenAI,
DeepSeek, Kimi, LiteLLM and a custom gateway today); a Test that reads a quota, a key or sends one message is
never read as a list, so a balance can never be taken for models. Three reply shapes are read, each as the
provider documents it: Anthropic's `{ data: [{ id }], has_more }` (also MiniMax's Anthropic-compatible
`/anthropic/v1/models`), OpenAI-style `{ object: "list", data: [{ id }] }`, and Gemini's
`{ models: [{ name: "models/<id>" }], nextPageToken }`.

**What is kept.** Ids only, in `state/logins/model-lists/<login>.json`: the ids (an id that is not one word of
the catalog's grammar is dropped, at most 2,000 are kept), when they were read, and `complete`. `complete: false`
means the provider paged or the list was cut, so an id missing from it proves nothing. No name, price, owner,
header, key or body is kept, logged or returned. A reply that is not a model list (an error status, `[]`, a
page that is HTML, a map) is **never stored** and the last list stands.

**When it reads.** Only when somebody's act causes it — never on a timer:

- **Add login** (and an edit of one): once, when the login's file appears or changes.
- **Test**: the same reply is kept, with no second request.
- **A picker opens and the list is older than 24 hours**: `POST /v1/logins/:loginId/model-list/refresh` (body `{}`,
  `fleet.use`) reads only when due and otherwise answers from the held list.
- **"Refresh list"**: `POST /v1/logins/:loginId/model-list/force` (body `{}`, **`fleet.configure`**, like the keyed
  Test). A device holding only `fleet.use` (a limited one) is refused it. (It is not "Update now", which moves a
  runtime's pinned default; a list refresh **never moves a default or a pin**.)

**Attempt cooldown.** No caller can aim requests at a provider, however often it asks. Every attempt to read a login's
list, whatever it came to, is on record (in memory, per login and per revision of the login's file), and a login's
provider is **not asked again within 60 seconds of an attempt**; a _plain_ read (a picker opening on a stale list)
also waits **15 minutes after an attempt that gave no list**. A request that falls inside answers `cooling` with the
held list and sends nothing. An edit of the login's key or address is a different revision, so it is read at once.
Callers that arrive while a read of the same login (and revision) is under way share one request.

**An edit or a removal while a read is under way.** Each read is tagged with the revision of the login's file in effect
when it began, and how many times the login had been removed. Its reply is kept **only if that revision is still in
effect and the login is still there**: a reply from the key or address the login had before an edit never marks the
list fresh, an edit always gets its own read, and a list is never written back for a login that was removed (nor for
one removed and added again under the same name). A Test's reply is held to the same rule.

Offline or a provider that is down keeps the last list and answers `kept`: an answer, never an error. **Each keyed
read is recorded** as `secrets.used` ([audit.md](audit.md)): the secret's name, the host, the login id and the
outcome's kind, never the key or the reply. A removed login's list is deleted with it. The cooldown record is in
memory, so a daemon restart clears it.

### The picker

The new-session form's model field (`ModelSelect`, also Settings › Warden's and a lessons scan's model) draws the list of
the login it is for. The panel that proposes the runtime reads it (`use-live-model-list.ts`): opening the picker sends
`POST …/model-list/refresh` once, and the daemon reads the provider only when the held list is a day old or more. One pure
function (`liveModelPicker`, `packages/app/src/ui/live-model-list.ts`) turns the catalog's models and the list into what is
drawn:

1. the curated models, by tier, as before; one the list lacks says **not offered to this key** and stays pickable (some
   providers hide models from `/models`). Only a **complete** list can say so;
2. **New from <provider>**: ids the list has that no curated model names, in id order, marked **not reviewed**, offered and
   never adopted. A context suffix (`[1m]`) on a curated id and a dated snapshot (`-20261101`) on a live one are ignored when
   matching, so a snapshot of a curated model is neither new nor missing;
3. **Custom id…** last, where the provider takes any id.

A line under the field says when the list was read, and **List out of date: read 3 days ago** when it is a day old or more
(the provider could not be asked again; the old list stands). **Refresh list** (`…/model-list/force`, `fleet.configure`) is
drawn only for a browser that holds that axis, so a limited device never sees a button it would be refused. A login with no
model list, or a read that failed, draws the picker as before. **Nothing here reads or moves a default**: the first option
names the catalog's default, whatever the list holds.

`LoginsApi.modelLists()` hands the held lists (by login id, no network) to Runtimes; `ModelsChanged` is published
when a stored list differs from the one before it.

## Declared gaps

- **The model feed carries ids only, and no harness version.** Slice 2 of the model feed polls model lists. Harness pins (a newer
  Claude Code or Codex) still move only with a Ferretry release; the feed's `harnesses` field is carried and checked, and nothing reads it.
- **The feed is only as good as models.dev and OpenRouter.** A provider whose ids neither lists (a sign-in only provider, Antigravity,
  Kiro) stays curated, and an id a source lists wrongly shows as "New, not reviewed" until it is dropped from the source.
- **The feed's clock is a chain of runs.** If GitHub cannot take a dispatch three times in a row, the clock stops and that run is
  red. A cancelled run stops the clock silently, and so does a clock job that dies before it dispatches (review note 3 of PR 3215): no run is red. Either way the next push to `rebuild/5.0-after` (several a day) or a run by hand starts it again. Until then daemons keep the last
  feed, which reads as old after 7 days. The cadence drifts by about a minute an hour; it is "hourly", not ":23 past".

- **The sealed hand-off trusts the pinned GitHub key and the runner image's PHP sodium.** The seal job pins GitHub's secrets public
  key in reviewed code (a rotation stops the script and asks for a one-line pull request) and seals with the PHP sodium that the
  runner image ships; if it is missing the job fails closed and installs nothing. The unit test of the seal step runs against a
  stand-in for PHP, and the real sealing is tested only where PHP sodium is installed: the nix shell has none, so that test is
  skipped there. The attestation check (`gh attestation verify`) is exercised by stubs; its first real run is the first bootstrap.
- **The key pull request is held back by a draft, not by branch protection.** `rebuild/5.0-after` has no required checks, so
  nothing in GitHub stops a person marking the draft ready, or merging a pull request pushed to after its check ran. The status
  `model-feed-key/verified` is per commit, so a changed head shows no status.
- **The picker's "New from" rows carry no description yet.** The U5 `suggestions` (context, price, reasoning) stay in
  Logins and do not reach the wire, so a new row shows its id and "not reviewed" only; describing it needs Runtimes to carry
  the suggestion rows. The composer's chip and Info › Runtime (a live session's menus) do not draw the live list yet.
- **The New ferret page's picker has no tier groups.** The slot hands the page each model's id, label and availability
  (`ChosenFerretAccount.models`), not its tier or context, so on that page the curated models read in catalog order, then
  **New from <provider>**, then **Custom id…**. Every other `ModelSelect` that is handed tiers still groups by them.
- **Only Ollama on this machine is detected.** Another host (a GPU box on the network) is refused, not
  dialled, and LM Studio and other local servers are not read. The address comes from the daemon's own
  `OLLAMA_HOST`, which a service started outside a shell may not have.
- **A live Codex session's list is Codex's own for OpenAI's models.** Codex switches models only through its
  own picker, so a running session offers exactly what its app-server reports. On a third-party login that
  is the catalog (§ Codex's own picker); on a sign-in or an OpenAI/Azure key it is Codex's bundled list,
  and the catalog adds the tier and name where an id matches.
- **A Codex session only learns a changed catalog when it restarts.** The file is read when Codex starts, so
  a catalog update reaches new sessions; a running one keeps the list it started with.
- **A model typed with "Custom id…" is not in Codex's picker.** Codex has no entry for it and uses fallback
  metadata, as it did before this file existed.
- **Z.ai's Codex half is still not offered.** The file it needed now exists, but its models, efforts and
  Responses endpoint have not been verified against Z.ai's documentation for Codex.
- **A release-key rotation pauses updates.** A daemon trusts the key it was built with. After the hosted
  app rotates its release key, an older daemon refuses newer catalogs (and keeps the one it holds) until
  it is upgraded.
- **A list price is not per request.** Analytics prices a session's totals, so a price that rises with a
  request's prompt length (Haiku 5.5 over 100K tokens, GPT-6 over 272K, Qwen, MiniMax-M3) is charged at
  its lower tier, and DeepSeek at its peak rate; each catalog's `unverified:` names its case.
- **Kimi's 1-hour cache write is priced as its 5-minute one.** Only Anthropic's billing splits cache writes
  in analytics.
- **A gateway's resolved spelling is not priced.** OpenRouter may record `anthropic/claude-opus-5.5`
  rather than the `~anthropic/claude-opus-latest` alias it was given, and a Foundry transcript names your
  deployment rather than `opus`; such a session stays unpriced unless an operator rate's alias names it.
- **Mantle, Vertex regional and Azure Data Zone premiums** are not in the prices (`unverified:` says which).
- **A browser tab older than this daemon cannot read its pricing view.** The view is strict and now carries
  `modelCatalogRates`; the hosted app deploys before any release does, so this is a stale tab — reload it.
- **Bedrock ids are the US inference profiles** (`us.anthropic.…`), so the shipped list is read only by a login
  whose own `AWS_REGION` is an American one. A login that says another region, or none (its AWS profile's region
  counts then, and nobody reads that here), is offered `opus`, `sonnet` and `haiku` and no pinned names: Claude Code
  itself turns those into the models of its own region, or into the ones the person's `ANTHROPIC_DEFAULT_OPUS_MODEL`
  and its like name. A full name the person wrote stands. To offer a list there, write the `eu.`, `au.`, `jp.` or `global.` ids in
  `config/models/amazon-bedrock.yaml`.
- **Vercel's ids are those of its `/claude-code` address** (`claude-code/anthropic/…`). A login whose address is Vercel's
  plain one is offered the same three family names, and no pinned names either: that address is not documented to know
  the prefix.

## Third-party ids in a model set

A model id that neither Claude Code nor Codex claims (`kimi-k3`, `glm-5.3`, `deepseek-…`) fits whichever
harness the login drives, so a model set holding it applies on that runtime and, as the later layer, wins over
an earlier Claude set (the profile shows the override as a conflict). Only ids a harness claims
(`claude-…`/aliases, `gpt-…`/`codex-…`/`o<n>`) are filtered by harness. One owner: `modelFitsHarness` in
`layering.ts`.
