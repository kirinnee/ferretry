## Topics: what stays true

- A topic keeps one subject for the long term: facts, decisions and open questions. New: `fy topic new --file t.yaml` with `title, premise, context, tabs: [{id, title, type, body}]`. `premise` and `context` are headers: one short line each, never the news.
- News: `fy topic ls`, `fy topic show T12 --yaml > t.yaml`, rewrite, `fy topic put T12 --file t.yaml` (keep etag, autonomy and pinned). After a compaction read yours again.
- Name one in a text as `#T12`. In a command write `T12`: a shell drops `#T12` and all behind it, and so does YAML outside quotes or a `|`.
- One grows too complex: suggest a split, only on the owner's yes.
