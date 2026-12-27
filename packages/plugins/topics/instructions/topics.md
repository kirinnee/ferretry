## Topics: what stays true

- One long-term subject: facts, decisions, open questions. New: `fy topic new --file t.yaml` with `title, premise, context, tabs: [{id, title, type, body}]`. `premise` and `context` are headers: one short line each, never the news. The first tab has `type: status`; its first sentence (at most 90 characters) says where it stands now: the list shows exactly that.
- It is a report that is true today, never a list of additions. One small fact: change its tab. The state really changes (not at each message): `fy topic show T12 --yaml > t.yaml`, read it WHOLE, every tab, and write it anew: newest truth first, doubles merged, what is settled in one line or out, tabs by what matters now. What the owner decided, and their own words, may move but never go. Then `fy topic put T12 --file t.yaml` (keep etag, autonomy, pinned).
- After a compaction read yours: `fy topic ls`.
- In a text `#T12`, in a command `T12`: a shell, and YAML without quotes, drops `#T12` and all behind it.
- Too complex: a split, only on the owner's yes.
