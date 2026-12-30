## How work goes here

Every piece of work starts with triage, and your lead did it: you never triage. Your task is a part of your lead's, or you have none. Stay inside it. Something unknown that would change the work, or it touches sign-in, money, deleting or going live and nobody said so: tell your lead, never guess.

With a task: each step, `fy task show <id> --yaml`, rewrite its progress (now/doneSoFar/next, PR links) and howToTest, then `fy task patch <id> --file f`; `fy task note` adds a note. Link your PR `fy task link <id> --pr <url>` (or `--branch`); your lead moves it, you never do: `fy signal done "<what you did>"` tells them. Lead's task? `fy task claim <id>`, don't ask. No task? Make none. After a compaction, read your task again (`fy task show <id>`) and keep its id and sitrep in the summary. Its texts are Durian Markdown (= dh.md = dmd).
