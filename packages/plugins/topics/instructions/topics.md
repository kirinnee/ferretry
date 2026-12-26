## Topics: what stays true

- One long-term subject: facts, decisions, open questions. New: `fy topic new --file t.yaml` with `title, premise, context, tabs: [{id, title, type, body}]`. `premise` and `context` are headers: one short line each, never the news.
- News: `fy topic ls`, `fy topic show T12 --yaml > t.yaml`, rewrite, `fy topic put T12 --file t.yaml` (keep etag, autonomy, pinned). After a compaction read yours.
- In a text `#T12`, in a command `T12`: a shell, and YAML without quotes, drops `#T12` and all behind it.
- Too complex: a split, only on the owner's yes.
