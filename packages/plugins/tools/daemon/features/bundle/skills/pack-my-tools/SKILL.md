---
name: pack-my-tools
description: Prepare several project tools and their skills as one portable registry source. Use when the person says pack my tools, bundle these tools, or share a tool setup. The person reviews and signs it.
---

# Pack my tools

Prepare one portable source file and the commands the person will run. Stop before publishing or signing.

1. List the project's tools with `fy tool ls --project <project> --json`. Use the requested tools and recipient install names; ask only for a missing choice that changes the bundle.
2. Read each chosen tool with `fy tool show <tool> --files --project <project>`. It returns the complete manifest with the project’s effective pin, and skill files only. Never copy an install record, a secret-store mapping, a secret value, a login cache, a token file or a browser profile.
3. Assemble one payload `{ "tools": [{ "manifest": <manifest>, "skill": <files>, "as": "work" }] }`. Include every selected tool and every referenced skill file. Names and program names must be unique. Keep the complete remote flake reference, content SRI hash, sign-in description and expiry rule. Reject local flake paths, absolute paths, home-directory paths and `${secret:…}` references. Secret entries contain slot names, descriptions and required flags only.
4. Prepare a JSON owner source `{ "kind": "tool", "name": "my-tools", "package": { "source": <origin>, "pin": <content pin>, "license": "MIT", "parts": [{ "id": "tools", "kind": "tool", "name": "My tools", "payload": <payload> }] } }`. Use the registry package schema: `source` names the actual registry publisher/registry/item/version, or an actual public URL, namespace and exact revision with `signedByPerson: false`; never invent provenance. `pin` gives the exact source digest (`sha256:<hex>`), byte size and publication instant. Ask the person for missing origin or license facts. Do not claim this prepared JSON is signed.
5. Show every byte that will leave the machine: source metadata, license, every manifest and skill file in full, all complete pins and all requested slot names. The recipient explicitly maps each slot to a secret name of their own; an optional slot may stay unbound. No same-name value is selected automatically.
6. Save the file, then print `fy registry add <registry> --tool <source.json> --summary "<what it does>"` and `fy registry export <registry> --out <bundle.registry.json>`. Do not run either command, supply `--yes`, sign, or export on the person's behalf. The owner runs them and reviews the whole preview. Tools must be on: the publisher runs the exact bundle parser used by installation, and refuses unsafe or invalid source bytes.
7. Explain the recipient command: `fy registry install <bundle.registry.json> --project <project> --harness <harness>`. The recipient reviews every file and pin, chooses each secret-name mapping and confirms. All pinned builds must be ready before one project write commits the bundle. Removal uses the registry's ordinary uninstall command; equal person-owned installs are borrowed and stay. Leave those commands for the person too.
