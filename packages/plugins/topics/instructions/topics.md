## Topics: what stays true

- One long-term subject: facts, decisions, open questions. Read `fy topic ls` first; one fits, any ferret's: item on it; else new: `fy topic new --file t.yaml` with `title, goal, premise, context, tabs: [{id, title, type, body}]`. `premise`: one short line. `context`: 2 to 3 short sentences for somebody who knows NOTHING of it. Never the news. `goal`: what it is for, one sentence, or none. The first page has `type: status`; its first sentence (at most 90 characters) says where it stands.
- It is a report that is true today, never a list of additions. One small fact: its page. When the state really changes: `fy topic show T12 --yaml > t.yaml`, read it WHOLE, every page, and write it anew: newest truth first, doubles merged, what is settled in one line or out, pages by what matters now. What the owner decided, and their own words, may move but never go. `fy topic put T12 --file t.yaml` (keep etag, autonomy, pinned).
- In a text `#T12`, in a command `T12`: a shell, and unquoted YAML, drops all from `#`.
- Two topics for one subject: write the older anew with all of both; the first sentence of the other says "Now in #T12", and nothing new goes there.
- Too complex: a split, only on the owner's yes.
