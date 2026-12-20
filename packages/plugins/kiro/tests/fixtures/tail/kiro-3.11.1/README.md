# Kiro tail fixtures

The shape (line ids, payload types and field names) is what `kiro-cli 3.11.1` wrote to `sessions/<hash>/sess_<id>/messages.jsonl` on this
machine, 2026-12-20: 3 sessions of 12, 12 and 36 lines. Every word, id and command here is INVENTED; no real line is copied.

Seen live: `user`, `turn_start`, `assistant` (`Say` and `Reasoning`), `tool_call`, `pending_interaction`, `interaction_resolved`, `tool_result`,
`usage_summary`, `session_event`, `turn_end`, `session_metadata`, `session_start`, `agent_note`; stop reason `end_turn` only; one approval.
NOT seen live: any other stop reason, an interrupted turn, a second round of asking, a rewrite or compaction of the file, and the ACP route's store.
