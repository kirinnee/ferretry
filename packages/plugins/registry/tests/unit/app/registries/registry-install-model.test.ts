import { describe, it } from 'bun:test';
import { SHARED_REGISTRY_FILE_MAX_BYTES } from '../../../../contract/wire/index.ts';
import type { SecretList } from '../../../../app/lib/secrets.ts';
import { DaemonCallError } from '@ferretry/app';
import should from 'should';
import {
  ageLine,
  bindableSecretNames,
  bindingNote,
  fileItemRows,
  fileSizeProblem,
  fileSummary,
  heldHint,
  installRefusal,
  installRequest,
  installIsAt,
  installsFor,
  installState,
  openRegistryFile,
  pickBinding,
  previewDisagreement,
  PREVIEW_DISAGREES,
  previewRequest,
  targetProblem,
  toTarget,
  unchosenPlaceholders,
  unpickBinding,
  waitLine,
  withdrawnNote,
} from '../../../../app/features/registries/registry-install-model.ts';
import { crypto, mcpItem, newIdentity, signedFile, skillItem, SKILL_ITEM_ID } from '../support/registry-files.ts';
import { installPreview, installRecord, PREVIEW_ID } from '../support/registry-views.ts';

describe('the machine and the file agree', () => {
  it('shows the review only when it names the publisher, registry and item the verified file does', async () => {
    const identity = await newIdentity();
    const skill = skillItem(identity.daemonId);
    const result = await openRegistryFile(JSON.stringify(await signedFile(identity, [skill])), crypto);
    if (!result.ok) throw new Error(result.sentence);
    const entry = result.opened.manifest.items[0];
    if (entry === undefined) throw new Error('no entry');
    const base = installPreview();
    const agreeing = installPreview({
      provenance: {
        ...base.provenance,
        publisher: identity.daemonId,
        registryName: "Kirin's registry",
        itemId: entry.itemId,
        kind: entry.kind,
        name: entry.name,
        version: entry.version,
        digest: entry.digest,
      },
      publisher: { ...base.publisher, daemonId: identity.daemonId },
    });
    const check = (preview: typeof agreeing, itemId = entry.itemId) =>
      previewDisagreement(result.opened, itemId, preview);
    should(check(agreeing)).be.null();
    const other = installPreview({
      provenance: { ...agreeing.provenance },
      publisher: { ...agreeing.publisher, daemonId: base.publisher.daemonId },
    });
    should(check(other)).equal(PREVIEW_DISAGREES);
    const provenanceChange = (change: Record<string, unknown>) =>
      installPreview({ provenance: { ...agreeing.provenance, ...change }, publisher: agreeing.publisher });
    should(check(provenanceChange({ registryName: 'Another registry' }))).equal(PREVIEW_DISAGREES);
    // The item, too: the machine may not review a different one than the one chosen from the signed list.
    should(check(provenanceChange({ itemId: `itm_${'z'.repeat(22)}` }))).equal(PREVIEW_DISAGREES);
    should(check(provenanceChange({ kind: 'mcp' }))).equal(PREVIEW_DISAGREES);
    should(check(provenanceChange({ name: 'other-skill' }))).equal(PREVIEW_DISAGREES);
    should(check(provenanceChange({ version: entry.version + 1 }))).equal(PREVIEW_DISAGREES);
    should(check(provenanceChange({ digest: `sha256:${'1'.repeat(64)}` }))).equal(PREVIEW_DISAGREES);
    should(check(agreeing, `itm_${'y'.repeat(22)}`)).equal(PREVIEW_DISAGREES);
  });
});

describe('opening a file', () => {
  it('bounds the size before reading', () => {
    should(fileSizeProblem(SHARED_REGISTRY_FILE_MAX_BYTES)).be.null();
    should(fileSizeProblem(SHARED_REGISTRY_FILE_MAX_BYTES + 1)).match(/32 MB/u);
  });
  it('opens a signed file and lists its items', async () => {
    const identity = await newIdentity();
    const skill = skillItem(identity.daemonId);
    const mcp = mcpItem(identity.daemonId);
    const file = await signedFile(identity, [skill, mcp], [skill]);
    const result = await openRegistryFile(JSON.stringify(file), crypto);
    if (!result.ok) throw new Error(result.sentence);
    should(fileSummary(result.opened)).equal("Kirin's registry · 2 items");
    const rows = fileItemRows(result.opened);
    should(rows.map(row => row.unavailable)).eql([null, 'This file does not carry this item.']);
    should(withdrawnNote(result.opened)).be.null();
  });
  it('counts what the publisher withdrew', async () => {
    const identity = await newIdentity();
    const skill = skillItem(identity.daemonId);
    const mcp = mcpItem(identity.daemonId);
    const file = await signedFile(identity, [skill, mcp], [skill], [mcp.itemId]);
    const result = await openRegistryFile(JSON.stringify(file), crypto);
    if (!result.ok) throw new Error(result.sentence);
    should(withdrawnNote(result.opened)).equal('1 item withdrawn by the publisher, so not listed.');
  });
  it('refuses text that is not a registry file', async () => {
    const result = await openRegistryFile('{"nope":1}', crypto);
    should(result).containEql({ ok: false, sentence: 'This is not a registry file.' });
  });
  it('refuses a file whose item was changed after signing', async () => {
    const identity = await newIdentity();
    const skill = skillItem(identity.daemonId);
    const file = await signedFile(identity, [skill]);
    const edited = {
      ...file,
      items: [{ ...skill, skill: { files: [{ path: 'SKILL.md', content: '# changed\n' }] } }],
    };
    const result = await openRegistryFile(JSON.stringify(edited), crypto);
    if (result.ok) throw new Error('should refuse');
    should(result.sentence).match(/Nothing was installed/u);
    should(result.sentence).match(/not the one its signed list describes/u);
  });
  it('refuses a file signed by somebody else', async () => {
    const identity = await newIdentity();
    const skill = skillItem(identity.daemonId);
    const file = await signedFile(identity, [skill]);
    const forged = {
      ...file,
      signedManifest: { ...file.signedManifest, manifest: { ...file.signedManifest.manifest, name: 'Forged' } },
    };
    const result = await openRegistryFile(JSON.stringify(forged), crypto);
    if (result.ok) throw new Error('should refuse');
    should(result.sentence).match(/not signed by the machine it names/u);
  });
});

describe('the wire request', () => {
  it('carries the signed list, the item and the target', async () => {
    const identity = await newIdentity();
    const skill = skillItem(identity.daemonId);
    const result = await openRegistryFile(JSON.stringify(await signedFile(identity, [skill])), crypto);
    if (!result.ok) throw new Error(result.sentence);
    const target = { scope: 'runtime', runtime: 'box', profile: 'default' } as const;
    const request = previewRequest(result.opened, SKILL_ITEM_ID, target, false);
    should(request?.item.itemId).equal(SKILL_ITEM_ID);
    should(request).not.have.property('allowOlder');
    should(previewRequest(result.opened, SKILL_ITEM_ID, target, true)).containEql({ allowOlder: true });
    should(previewRequest(result.opened, 'itm_missing', target, false)).be.null();
  });
});

describe('target', () => {
  const options = {
    projects: [{ root: '/work/app', label: 'app' }],
    runtimes: [{ runtime: 'box', profiles: ['default', 'work'] }],
  };
  it('asks for each part in turn', () => {
    should(targetProblem({ scope: 'machine' }, options)).not.be.null();
    should(targetProblem({ scope: 'machine' }, { ...options, machine: true })).be.null();
    should(targetProblem({ scope: 'project' }, { ...options, machine: true, machineOnly: true })).match(
      /whole machine/u,
    );
    should(targetProblem({ scope: 'machine' }, { ...options, machine: true, machineOnly: true })).be.null();
    should(toTarget({ scope: 'machine' })).eql({ scope: 'machine' });
    should(targetProblem(null, options)).match(/where/u);
    should(targetProblem({}, options)).match(/where/u);
    should(targetProblem({ scope: 'project' }, options)).equal('Pick a project.');
    should(targetProblem({ scope: 'project', projectRoot: '/other' }, options)).equal('Pick a project.');
    should(targetProblem({ scope: 'project', projectRoot: '/work/app' }, options)).match(/Claude or Codex/u);
    should(targetProblem({ scope: 'project', projectRoot: '/work/app', harness: 'codex' }, options)).be.null();
    should(targetProblem({ scope: 'runtime' }, options)).equal('Pick a runtime.');
    should(targetProblem({ scope: 'runtime', runtime: 'box' }, options)).equal('Pick a profile.');
    should(targetProblem({ scope: 'runtime', runtime: 'box', profile: 'nope' }, options)).equal('Pick a profile.');
    should(targetProblem({ scope: 'runtime', runtime: 'box', profile: 'work' }, options)).be.null();
  });
  it('builds the wire target only from a whole pick', () => {
    should(toTarget({ scope: 'project', projectRoot: '/work/app', harness: 'claude' })).eql({
      scope: 'project',
      projectRoot: '/work/app',
      harness: 'claude',
    });
    should(toTarget({ scope: 'project', projectRoot: '/work/app' })).be.null();
    should(toTarget({ scope: 'project', harness: 'claude' })).be.null();
    should(toTarget({ scope: 'runtime', runtime: 'box', profile: 'work' })).eql({
      scope: 'runtime',
      runtime: 'box',
      profile: 'work',
    });
    should(toTarget({ scope: 'runtime', runtime: 'box' })).be.null();
    should(toTarget({ scope: 'runtime', profile: 'work' })).be.null();
    should(toTarget({})).be.null();
  });
});

describe('secrets', () => {
  const list = (health: 'ready' | 'damaged', names: readonly string[]): SecretList =>
    ({
      v: 1,
      health,
      secrets: names.map(name => ({
        name,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      })),
      references: [],
    }) as unknown as SecretList;
  it('offers this machine’s own names, sorted, and no sign-in tokens', () => {
    should(bindableSecretNames(null)).eql([]);
    should(bindableSecretNames(list('damaged', ['A']))).eql([]);
    const names = bindableSecretNames(list('ready', ['ZED', 'ALPHA', 'FY_MCP_OAUTH_TOKEN_x']));
    should(names).containEql('ALPHA');
    should(names.indexOf('ALPHA')).be.below(names.indexOf('ZED'));
  });
  it('starts with no choice and counts what is left', () => {
    const preview = installPreview();
    should(unchosenPlaceholders(preview, {})).eql(['ACME_TOKEN', 'ACME_REGION']);
    const one = pickBinding({}, 'ACME_TOKEN', 'MY_TOKEN');
    should(unchosenPlaceholders(preview, one)).eql(['ACME_REGION']);
    const both = pickBinding(one, 'ACME_REGION', null);
    should(unchosenPlaceholders(preview, both)).eql([]);
    should(unchosenPlaceholders(preview, unpickBinding(both, 'ACME_REGION'))).eql(['ACME_REGION']);
  });
  it('words a choice and leaves an empty one silent', () => {
    should(bindingNote(undefined)).be.null();
    should(bindingNote('MY_TOKEN')).equal('This program will receive your secret MY_TOKEN.');
    should(bindingNote(null)).match(/Left unbound/u);
  });
  it('hints that a name is held only when the daemon said so', () => {
    should(heldHint(undefined)).be.null();
    should(heldHint(false)).be.null();
    should(heldHint(true)).match(/not used unless you pick it/u);
  });
});

describe('Install', () => {
  const preview = installPreview();
  it('is disabled until a preview is read and every placeholder has a choice', () => {
    should(installState(null, {}, false)).containEql({ enabled: false });
    const waiting = installState(preview, {}, false);
    should(waiting.enabled).be.false();
    should(waiting.reason).match(/ACME_TOKEN, ACME_REGION/u);
    const chosen = { ACME_TOKEN: 'MY', ACME_REGION: null };
    should(installState(preview, chosen, false)).eql({ enabled: true, reason: null });
    should(installState(preview, chosen, true).enabled).be.false();
  });
  it('is enabled at once for an item with nothing to bind', () => {
    should(installState(installPreview({ secrets: [] }), {}, false).enabled).be.true();
  });
  it('builds the apply request with every placeholder, null for unbound', () => {
    should(installRequest(preview, { ACME_TOKEN: 'MY' })).be.null();
    should(installRequest(preview, { ACME_TOKEN: 'MY', ACME_REGION: null })).eql({
      previewId: PREVIEW_ID,
      secretBindings: { ACME_TOKEN: 'MY', ACME_REGION: null },
    });
  });
});

describe('safety signals in the model', () => {
  const NOW = Date.parse('2026-12-21T12:00:00.000Z');
  const DAY = 86_400_000;
  const at = (ms: number) => new Date(ms).toISOString();
  it('says the age, yellow only under 3 days, and "Age unknown" when no trusted source gave a date', () => {
    should(ageLine(installPreview({ publishedAt: at(NOW - 2 * DAY) }), NOW)).eql({
      text: 'Published 2 days ago',
      fresh: true,
    });
    should(ageLine(installPreview({ publishedAt: at(NOW - 3 * DAY) }), NOW)).eql({
      text: 'Published 3 days ago',
      fresh: false,
    });
    // Unknown is yellow only when the item waits as if it were new.
    should(ageLine(installPreview(), NOW)).eql({ text: 'Age unknown', fresh: false });
    should(ageLine(installPreview({ waitsUntil: at(NOW + 3 * DAY) }), NOW)).eql({ text: 'Age unknown', fresh: true });
  });
  it('words the install button for a waiting item, and for none that is not waiting', () => {
    should(waitLine(installPreview({ waitsUntil: at(NOW + 2 * DAY) }), NOW)).equal('Opens in 2 days');
    should(waitLine(installPreview({ waitsUntil: at(NOW - 1) }), NOW)).be.null();
    should(waitLine(installPreview(), NOW)).be.null();
  });
  it('sends install before the wait only when asked and only for an item that waits', () => {
    const waiting = installPreview({ waitsUntil: at(NOW + DAY), secrets: [] });
    should(installRequest(waiting, {}, true)).eql({
      previewId: PREVIEW_ID,
      secretBindings: {},
      installBeforeWait: true,
    });
    should(installRequest(waiting, {})).eql({ previewId: PREVIEW_ID, secretBindings: {} });
    should(installRequest(installPreview({ secrets: [] }), {}, true)).eql({
      previewId: PREVIEW_ID,
      secretBindings: {},
    });
  });
});

describe('installRefusal', () => {
  const refuse = (code: string, message = 'because') => installRefusal(new DaemonCallError(409, code, message));
  it('offers a new preview when it is gone or ran out', () => {
    should(refuse('registry_preview_unknown').previewAgain).be.true();
    should(refuse('registry_preview_expired').previewAgain).be.true();
    should(refuse('registry_preview_expired').sentence).match(/10 minutes/u);
    should(refuse('registry_signature_invalid').previewAgain).be.false();
  });
  it('offers the older version only for a downgrade', () => {
    should(refuse('registry_downgrade').olderOffered).be.true();
    should(refuse('registry_item_mismatch').olderOffered).be.false();
  });
  it('offers keep or replace only for an install that was edited here', () => {
    should(refuse('registry_install_edited').editedOffered).be.true();
    should(refuse('registry_install_edited').sentence).match(/edited here/u);
    should(refuse('registry_downgrade').editedOffered).be.false();
  });
  it('adds the daemon’s reason where it names one', () => {
    should(refuse('registry_install_conflict', 'SKILL.md was edited').sentence).match(/SKILL\.md was edited/u);
    should(refuse('registry_install_conflict', '  ').sentence).not.match(/ {2}$/u);
    should(refuse('registry_signature_invalid', 'detail').sentence).not.match(/detail/u);
  });
  it('says what to do when a READ cannot reach the machine, or a call is proved never to have left, and offers nothing else', () => {
    const lost = new DaemonCallError(0, 'carrier', 'closed', undefined, true);
    const unsent = new DaemonCallError(0, 'carrier', 'closed', undefined, true, undefined, 'unsent');
    for (const offline of [installRefusal(lost, true), installRefusal(unsent)]) {
      should(offline.sentence).equal('Your machine is offline. Connect it, then install.');
      should([offline.previewAgain, offline.olderOffered, offline.editedOffered]).eql([false, false, false]);
    }
  });
  it('never says to install again after a connection dropped DURING the install: it may have landed', () => {
    const lost = new DaemonCallError(0, 'carrier', 'closed', undefined, true);
    const unknown = new DaemonCallError(0, 'carrier', 'closed', undefined, true, undefined, 'unknown');
    for (const refusal of [installRefusal(lost), installRefusal(unknown)]) {
      should(refusal.sentence).match(/may already be installed/u);
      should(refusal.sentence).not.match(/Connect it, then install/u);
      should([refusal.previewAgain, refusal.olderOffered, refusal.editedOffered]).eql([false, false, false]);
    }
  });
  it('words every refusal the installer can answer', () => {
    for (const code of [
      'registry_signature_invalid',
      'registry_item_mismatch',
      'registry_publisher_changed',
      'registry_revision_older',
      'registry_downgrade',
      'registry_item_invalid',
      'registry_not_installable',
      'registry_target_unknown',
      'registry_bindings_invalid',
      'registry_install_unknown',
    ])
      should(refuse(code, 'zzz').sentence).not.equal('zzz');
  });
  it('asks for a new passkey when it was not confirmed', () => {
    should(installRefusal(new DaemonCallError(403, 'grant_step_up_required', 'x')).sentence).match(
      /each install needs its own passkey/iu,
    );
  });
  it('falls back for anything else', () => {
    should(refuse('weird').sentence.length).be.above(0);
    should(installRefusal(new Error('x')).previewAgain).be.false();
  });
});

describe('installed items', () => {
  it('matches installs to a row by kind and name', () => {
    const installs = [
      installRecord('skill', 'pdf-tools'),
      installRecord('mcp', 'pdf-tools'),
      installRecord('skill', 'other'),
    ];
    should(installsFor(installs, 'skill', 'pdf-tools')).have.length(1);
    should(installsFor(installs, 'mcp', 'pdf-tools')).have.length(1);
    should(installsFor(installs, 'mcp', 'nope')).have.length(0);
  });

  describe('which copy an install wrote', () => {
    const project = (projectRoot: string, harness: 'claude' | 'codex' = 'claude') => ({
      ...installRecord(),
      target: { scope: 'project' as const, projectRoot, harness },
    });
    const at = (path: string, scope: string, runtimes: readonly string[] = []) => ({ path, scope, runtimes });

    it('a runtime install is the ferretry copy of the runtimes that read it, and no other', () => {
      const runtime = installRecord();
      should(installIsAt(runtime, at('/fleet/assets/skills/pdf-tools/SKILL.md', 'ferretry', ['box']))).be.true();
      should(installIsAt(runtime, at('/fleet/assets/skills/pdf-tools/SKILL.md', 'ferretry', ['other']))).be.false();
      should(installIsAt(runtime, at('/fleet/assets/skills/pdf-tools/SKILL.md', 'ferretry'))).be.false();
      should(installIsAt(runtime, at('/home/k/.claude/skills/pdf-tools/SKILL.md', 'user', ['box']))).be.false();
      should(installIsAt(runtime, at('/work/app/.claude/skills/pdf-tools/SKILL.md', 'project', ['box']))).be.false();
    });

    it('a project install is the one project row in its harness folder under its root', () => {
      const claude = project('/work/app');
      should(installIsAt(claude, at('/work/app/.claude/skills/pdf-tools/SKILL.md', 'project'))).be.true();
      should(installIsAt(claude, at('/work/app/.agents/skills/pdf-tools/SKILL.md', 'project'))).be.false();
      should(installIsAt(claude, at('/work/other/.claude/skills/pdf-tools/SKILL.md', 'project'))).be.false();
      should(installIsAt(claude, at('/work/app/.claude/skills/pdf-tools/SKILL.md', 'user'))).be.false();
      const codex = project('/work/app', 'codex');
      should(installIsAt(codex, at('/work/app/.agents/skills/pdf-tools/SKILL.md', 'project'))).be.true();
      should(installIsAt(codex, at('/work/app/.claude/skills/pdf-tools/SKILL.md', 'project'))).be.false();
    });

    it('spells a root with a trailing slash or /./ the same as the row path', () => {
      const spelled = project('/work//app/./');
      should(installIsAt(spelled, at('/work/app/.claude/skills/pdf-tools/SKILL.md', 'project'))).be.true();
    });
  });
});
