---
name: pack-my-tools
description: Pack several project tools and their skills into one signed registry item. Use when the person says pack my tools, bundle these tools, or share a tool setup as one package.
---

# Pack my tools

Produce one registry item containing the selected tools, their instructions and the secret names they need.

1. List the chosen project's tools using Tools' existing read commands. Confirm which tools and install names belong in the bundle; infer the selection when the request names them.
2. Read package manifests and skill files only. Never export project install files, resolved secret pointers, secret values, login caches, tokens, private keys or browser profiles.
3. The bundle payload is `{ tools: [...] }`, with each member `{ manifest, skill, as }`: `manifest` is the complete `tool.yaml` as structured data, `skill` contains `{ path, content }` files, and `as` is the recipient's install name. Tool and program names must be unique. Preserve each manifest's exact flake reference and SRI content hash, sign-in description and expiry rule. For the manifest fields, read **make a tool**.
4. Include every referenced skill file. Show each file in full and every pin. Secret entries contain only slot names, descriptions and required flags. Do not carry the publisher's mapping to their secret store. Explain that the recipient chooses every mapping; no same-name secret is selected automatically.
5. Put the whole payload in one `tool` part of one registry item of kind `tool`. Use the registry's existing publisher and signing path. Do not invent signatures, call an unsigned file signed, or publish without the person's instruction.
6. Review the exact destination project, install names, all program recipes and pins, every file, sign-in needs and expiry rules. Test the pinned programs with harmless commands before offering installation.
7. Install and remove through the registry's ordinary preview/apply/remove flow. The tools provider uses the same project transaction and installer as individual tools. Every pinned build must finish first. The project tools file changes once, after every step succeeds; a failed step changes none of its installs. If a crash happens after that write, repeat the registry operation: tools already present exactly as reviewed, or already absent for removal, count as done. Never loop over separate `tool add` commands and call the result atomic.
8. Verify that the recipient's project sees all tools and skills, another project sees none, and sign-ins appear on the sign-in list. Report the signed item version and pin, validation results and any untested sign-in. Leave later versions for a new review and approval.
