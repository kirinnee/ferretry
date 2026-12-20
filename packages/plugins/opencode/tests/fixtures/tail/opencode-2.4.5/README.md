# OpenCode 2.4.5 database rows (a fake model, invented words)

Each `.jsonl` file is the order in which the rows of ONE session CHANGED, measured on the pinned OpenCode 2.4.5 with a fake
OpenAI-compatible model on `127.0.0.1` (no account, no real model, a throw-away home, a network with only loopback). A line is one
version of one row, read by a poller every few milliseconds: `table` is `msg` (`session_message`), `part` (`session_part`, id
`<message>#<ordinal>`) or `sess` (`session_v2`: `busy`, `idle`, `outcome`). The ids are renamed (`ses_demoN`, `msg_demoNNN`) and the
folder is `/demo`.

| File                  | What the session did                                                                                |
| --------------------- | --------------------------------------------------------------------------------------------------- |
| `streamed-answer`     | one answer streamed in pieces: the text part is created empty and rewritten ONCE, whole, at the end |
| `tool-turn`           | a tool call (streaming, running, completed), then final words                                       |
| `tool-error`          | a tool that fails (file missing), then final words                                                  |
| `cut-off-retries`     | a connection dropped mid-answer: nine retries, each a new row, ending in an idle row `failed`       |
| `permission-rejected` | a headless run asked to run a command: the tool errors `permission.rejected`; no question row       |
| `message-mid-turn`    | a message sent while it works: the open row is aborted, a new busy period starts                    |

Not measured: an interactive permission question (it needs the screen app), and a real model's reasoning parts.
