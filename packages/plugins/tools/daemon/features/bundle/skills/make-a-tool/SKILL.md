---
name: make-a-tool
description: Make a project tool from a command or a repository. Use when the person says make a tool, package a command, or add a command with its skill and sign-in needs.
---

# Make a tool

Produce a reviewable tool package: a locked Nix flake, instructions, sign-in needs and an expiry rule.

1. Read how the command is used. Infer its program name, project and purpose from the request. Ask only for missing choices that change what it does.
2. Create a folder with `tool.yaml` and the skill folder it names, including `SKILL.md`. The manifest fields are `name`, optional `title`, `describe` and `bin`, `flake: { ref, lock }`, `skill` (a relative folder), `setup: { kind, describe? }`, `secrets: [{ name, describe, required }]`, `expiry` (`never` or `{ every: 12h }`), optional `timeLeft: { command: [...] }`, and `selfMaintaining` (a boolean). Setup kind is `none`, `token` or `oauth`. Document the program, normal commands and how to verify an installation.
3. Resolve the Nix flake to a fixed revision and record its content SRI hash in the manifest's `flake.lock` field. Show the exact reference, hash and any Nix recipe files. Never substitute an unlocked branch or guess a hash.
4. Declare only the secret slot NAMES, descriptions and whether each is required. Never read or copy a value, a login cache, a token file or a browser profile. The person maps every slot to a name in their own secret store. A sign-in uses the terminal or browser input cards.
5. State how the tool signs in, when it expires, whether it renews itself and, where possible, a command that prints only the number of seconds left. A tool with no sign-in uses `setup.kind: none` and `expiry: never`. A command that prints credentials is not an expiry check.
6. Review every file in full, every flake pin and every requested secret name. Follow the existing package validation; do not weaken it or give a shell or language runner secret variables.
7. Build and test the pinned program before asking to install. Use a harmless command such as its version or help. Report what was actually tested.
8. Install with the existing `tool add` command only after the person chooses the project, install name and secret-name mappings. Keep values in the one tool process through Ferretry's wrapper. Sign-in needs belong on the sign-in list.

For several existing tools shared as one signed registry item, use **pack my tools**. Publishing or installing the package needs the person's explicit instruction; creating files alone does not authorize either.
