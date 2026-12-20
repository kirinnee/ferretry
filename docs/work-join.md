# Joining a shaped intent

`fy board join F3` previews how a shaped intent fits into the work graph before its work starts. The intent and every unfinished step beneath it need stored triage, cleared discovery and an approved spec. An approved task still at spec can be previewed while its prerequisites prevent work from starting. Finished descendants use the board's completion rule, including closed legacy children.

The report lists:

- New planning units, grouped and ordered by W2 from the prospective placement and stored file claims.
- Explicit replacement proposals and the units they invalidate. File overlap alone never replaces a goal.
- New waits across the intent boundary in either direction. Replacements redirect dependents to the new task. Converging conditions combine only when the board's facts for that target guarantee that one implies the other. For a make task with a PR, released absorbs shipped and conflict (merged). A recorded proof alone does not imply a build. Independent conditions both survive on the copy, and the preview refuses the convergence until it is resolved.
- File clashes and waits from the board's real claim queue, including legacy PR claimants, shipping units and deliberate file waivers. Overriding a spec-only wait does not waive a file wait.
- Per-PR train moves from W3's canonical trains read: `{pr: "owner/name#N", url, before, after}`. New-unit reports retain W2's planning units. W3 owns readiness, repository ordering, merge effects and the PR cap.

Missing, unshaped, finished or unreadable intent data refuses the preview. A proposed dependency or file wait that closes a cycle is refused at report level, even through spec-stage tasks or another project. Refusals include the board's reason; the CLI exits with status 1, including with `--json`.

A verified lead or owner can propose replacing work, including disjoint file claims:

```sh
fy board join F3 --replaces F1,F2 --reason 'The new goal replaces their work'
fy board join F3 --json
```

The route checks the same replan authority as replacement: the task's owner ferret, its lead ancestors, or the human owner. It derives `source: lead|owner` from trusted caller identity; a query cannot claim authority. The pure engine also accepts spec replacement marks, which require overlapping claims. Claims come from `task.files`, where the spec workflow publishes them; spec text is never scanned for guessed paths or contradictions.

This is a read. The proposed changes run on an in-memory copy with the real lane sets, repository order and one fixed clock instant. W3 reads that copy through a port with no writes. The preview stores nothing, starts no agent and stops no agent. Applying a shown report is a later authorized act; superseding a running unit needs the owner's yes and must deliver the change to its agent at a safe stopping point, keeping its branch. Running uses the planner's occupancy rule: any live assignee or live round role on any unit member counts, including an unassigned task worked by a round. An incomplete round-role read refuses a replacement preview.

The daemon serves the report at `GET /v1/board/work/join/:taskId`, with optional comma-separated `replaces` and `reason` query fields. Every read recomputes current facts. Applying replacements and the agenda topic-page view remain later wiring steps. The later real retarget act must call the shared convergence rule when it redirects waits; this PR adds the preview and shared rule only.

Preview completeness follow-ups (W4f): show file clashes that are already queued, and include recorded-hold, remote and dangling waits with their full identity and status.
