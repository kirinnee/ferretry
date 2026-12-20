# Copilot tail fixtures

**NOT SEEN LIVE.** Copilot is not installed on the machine these were written on. Every event shape here comes from the daemon's own reader and its
hand-written `tests/fixtures/events.jsonl`, except `session.usage_record`, whose `data.usage` shape was measured on 1.0.121
(`tests/fixtures/events-1.0.121-usage.jsonl`). `assistant.message_delta`, `tool.execution_start`, `tool.execution_complete`, the `toolRequests`
field and the whole turn shape (no turn event exists) are the daemon's reading, not a capture. Every word and id is invented.

The pane looks the tests use are the daemon's recorded 1.0.121 screens (`tests/fixtures/tui-1.0.121-*.txt`), measured.
