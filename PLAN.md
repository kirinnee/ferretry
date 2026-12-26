# Plan: the gate for stored forms sees everything (card &F14303)

Answer first: **17 of the 22 get a hash through a named map; 5 stay a gap WITH a reason (no code reads them as a document). JSON columns get a row each.** Nothing changes how a file is read or written. Total ~9 h (guess).

## (a) The 22 uncovered rows

Way: a map in the check, like `LINE_SCHEMAS` (the defs live in `contract/`, the readers in `daemon/`, so a def cannot name a daemon schema, and a `schema:` on a def WOULD change the read). I extend the map's value to `{ file, name }` or `{ file, build }` (a tiny check-side function over the exported schemas).

| Rows | Reader's schema (file → export) | Code change |
|---|---|---|
| accounts:accounts.json | `contract/routes/accounts.ts` → `AccountIndexDocumentSchema` | none (reader adds `format: 1` before parse: the hash is of the schema as exported) |
| accounts:copy-rules.json | `daemon/adapters/secure-copy/file-paste-rules.ts` → `RulesDocumentSchema` | `export` it (private const today) |
| registry: links, members, shares, registries, installs, sites, pulls, install-prefs, first-seen (9) | `LinksDocumentSchema`, `MembersDocumentSchema`, `SharesDocumentSchema`, `RegistryDocumentSchema`, `RegistryInstallStateSchema`, `RegistrySitesDocumentSchema`, `RegistryPullsStateSchema`, `RegistryInstallPrefsStateSchema`, `FirstSeenStateSchema` | none (all exported; each is what `documentStore(...)` parses with) |
| registry: member-passkeys, member-unlocks (2) | built inside private functions `documentSchemas()` / `documentSchema()` | export one built constant each and let the class use it (same schema, same parse: no run-time change; also keeps knip green) |
| ferrets: auto-resume, auto-resume-summary | `AutoResumeLedgerSchema`, `AutoResumeSummarySchema` | none |
| ferrets: restarts | reader reads `{ queued: [...] }` by hand, parses each entry with `RestartQueueEntrySchema` | none; `build` = `{ queued: array(entry) }`. **Weak:** the envelope key is mirrored in the check, so a rename of `queued` is caught only if the mirror is updated. Said in the doc |
| connections: tunnel.json | `daemon/adapters/tunnel/file-tunnel-holding.ts` → `HoldingSchema` | `export` it |
| connections: advertisement.json, ferrets: limits-applied.json, monitor-tick.json, moves/*.json, browsers: data.json (5) | **no code parses them** (declared in a manifest or contract, never read through the def). `monitor-tick` is written (`JSON.parse(text)`) and read by no schema; `moves/*.json` is dead (the move report is `move-inflight.md`, opaque) | **stay gaps WITH a new reason** ("declared, nothing reads it: no shape to protect"). I will check each once more in the build and say if one turns out read |

So: **17 hashed** (accounts 2, registry 11, auto-resume 2, restarts 1, tunnel 1; `restarts` is the weak one) and **5 honest gaps** (advertisement, limits-applied, moves, browsers data, monitor-tick).

## (b) JSON columns of worker-db stores

New record rows: id `<store id>#<table>.<column>`, kind `column`, format = the store's format, hash = the zod schema's hash, `covered` as for the others. Same `coverage()` path, same rule.

Columns (a declared map `JSON_COLUMNS`, per store): asks: `asks.options_json`, `asks.fields_json`, `asks.answer_json`, `ask_versions.content_json`, answers table `answer_json`, `ask_objects.body_json`, `ask_requests.request_json`; board: `tasks.body`, `card_events.data`; loops: `round_runs.config`, `rounds.checkpoint`, findings `json`, `evidence_seen`, `message` (x2), `built`, `needs`, `reasons`, `watch.spec_json`, `watch.stats_json`; lineage / reservations / receipts / tail-log: none found (to confirm in build).
Many asks readers cast (`JSON.parse(x) as StoredAgenda`) with no zod. Where a zod exists (TopicBodySchema, StoredRequestSchema, AnswerInputSchema, CardEventSchema, RoundRunConfigSchema, FindingSchema, WatchSpecSchema, WatchStatsSchema, OutboxMessageSchema) I hash it. **Where the reader only casts and no schema exists, the column stays a recorded gap with that reason** (no new schema is invented: that would change the read). I will list them exactly in the hand-over.

The one new test (guard): for every worker-db store it builds the schema in memory, lists every TEXT column, and goes red if a column (1) ends in `_json`, or (2) is read in that package's sources through `JSON.parse(x.<col>)`, `json_extract(<col>`, `json_each(<col>` or `json_valid(<col>`, and is in neither `JSON_COLUMNS` nor the gaps. Limit, said in the doc: a column parsed through a helper the scan cannot see is not found.
The kernel's standard tables (`requests`, `outbox`, `changes`) are the kernel's format, not a plugin's: out of scope, said in the doc.

## Rule for a new OPTIONAL field (item 4)
Today, for an ordinary file: the JSON Schema hash moves, so it needs `format` +1 AND an `upgrade` (an identity `run` counts). No "compatible" marker. Columns: the same. The column's hash moving needs the STORE's `format` +1 and the def's `upgrade: { from, add }`. Open question for you: does the kernel accept a step with an empty `add` (the identity case)? If not, the cover for a column is a step with a `backfill`, and I say so in the doc rather than ease the rule.

## Red tests first
1. (a) a made-up registry-style document gets a new key: today green (gap), new check red. Stays green: a new file; an appended table.
2. (b) a made-up column schema gets a changed enum: today green (CREATE text unchanged), new red. Stays green: a new store file, an appended table (hash of the columns unchanged).
3. The guard test: a throwaway `data_json` column with no row goes red.
Proved red on the old code through the throwaway-commit recipe, on a server.

## Doc
`docs/upgrade-step.md` "The schema record": replace "Declared gap: a change to an `uncovered` file is not caught" with the map, the column rows, the guard and the remaining gaps, in the same short style.

## Hours (guess)
Map + exports: 2. Column rows + guard: 3. Tests (red first, server): 2. Doc: 0.5. Server runs, preflight, fixes: 1.5.
