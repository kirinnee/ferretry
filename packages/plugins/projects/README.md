# Projects settings

A project's own settings are one file per project: `config/projects/<project-id>.yaml`. The file name is the project's id.
It is edited in the app (Project › Settings), with `fy config`, or by hand, and every route to it is the kernel's config
file service ([config-files.md](../../../docs/config-files.md)): a broken file keeps its last good version, a raw secret is
refused, and an edit that **loosens** waits for the owner. Name, folder and linked GitHub accounts are not here; they live
in the project registry.

```yaml
defaults:
  runtime: claude-opus # the runtime a ferret started from this project begins on
setup:
  completedAt: '2026-12-12T09:00:00.000Z'
consent:
  merge: ask # ask | always | never; raising it waits for the owner
repos:
  order: [owner/api, owner/web] # the order a task's pull requests merge in
browser:
  homeProfile: work # the browser profile this project's ferrets sign in from
```

## Home profile

`browser.homeProfile` names a **browser profile** (an identity key from `config/browsers.yaml`, see
[Browser mode](../../../docs/browser-mode.md#identities-one-chrome-each)). Absent means the machine's default profile
(`agent`). The sentence the app shows is: "Ferrets in this project sign in from this profile."

- **Setting it is not a loosening.** It names a profile that already exists and grants nothing, so it is never held for the
  owner.
- **Projects keeps the choice; Browsers owns what it means.** Projects does not check that the profile exists and does not
  open a browser. Other plugins read the choice through `ProjectsApi.homeProfileOf(projectId)`, which answers the name, or
  `undefined` for no choice (and for a project nobody knows).
- **Settings › Browser** lists the machine's profiles (`GET /v1/browser/identities`, called by route key: Projects has no
  dependency on Browsers). When the daemon cannot list them (Browsers off, or the device may not use the browser) the section
  says why and takes a typed name instead, with the default shown. A saved name the machine no longer has stays in the list,
  greyed, "Not on this machine".
- **Copy settings** carries it with the rest of the file; the other machine may not have that profile, and says so the same way.
- **GAP:** nothing launches a browser in the home profile yet. The browser plugin starts reading `homeProfileOf` in a later
  change; until then the setting is kept and shown only.
