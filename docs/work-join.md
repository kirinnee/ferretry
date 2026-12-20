# Joining a shaped intent

`fy board join F3` previews how an intent fits into the current work graph, including waits across projects. File claims are compared within their own project. Triage and any required discovery happen first. The intent and every unfinished step beneath it need their stored triage, cleared discovery and spec, and must have reached a live work stage. Missing or unshaped work refuses the whole preview and the CLI exits with status 1 (also with `--json`).

The report lists:

- The units the intent needs, including existing tasks it couples to. W2 derives these from file claims and dependencies; one agent builds each unit on one branch, in order.
- Explicit replacement proposals and the units they invalidate. File overlap alone never means a goal was replaced.
- Dependencies across the intent boundary in both directions, and waits proposed for clashing claims. Dependents of replaced tasks wait for their replacements; they are never silently released. Waived or freed waits are not reopened from a file claim. Existing dependency order wins over a proposed file wait. Cycles stay visible in the unit report.
- File clashes with open work, including tasks whose PRs are still open. Folder claims overlap their contained files, using the board's existing clash rule.
- Merge-group train positions before and after the proposed change, composed by W3. These moves use `group: merge-F…`; the new-unit list keeps W2's planning units. One planning unit can contain several merge groups, and W3 counts pull requests toward its train cap.

For an overlapping goal that this intent would replace:

```sh
fy board join F3 --replaces F1,F2 --reason 'The new spec replaces their goal'
fy board join F3 --json
```

The replacement arguments propose spec replacements; a spec replacement must overlap the victim's claims. The pure join contract also accepts explicit lead or owner marks, which can replace disjoint work. Claims come from the board's existing `task.files`, where the spec workflow publishes them. Spec text is never scanned for guessed file paths or guessed contradictions.

This is a read. It stores nothing, changes no dependencies, starts no agent and stops no agent. Applying a shown report is a separate act by the lead; superseding a running task needs the owner's yes. The later applying flow must deliver the change to that unit's agent and stop it at a safe point, keeping its branch. This PR provides no applying endpoint, automatic cancellation, scheduling gate or topic-page view.

The daemon serves the same report at `GET /v1/board/work/join/:taskId`, with optional comma-separated `replaces` and `reason` query fields. The CLI and route both parse the published `work-join.ts` response. Every read recomputes the report from current facts; a preview never grants authority to apply a stale graph.
