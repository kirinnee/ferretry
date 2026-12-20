import { describe, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import should from 'should';
import {
  addState,
  registrySummary,
  choiceProblem,
  exportFileName,
  itemState,
  latestVersion,
  ownerRefusal,
  previewButtonLabel,
  previewPlan,
  SHARING_OFF_LINES,
  sharingGrantCommand,
} from '../../../../app/features/registries/registries-model.ts';
import { itemPreview, ownedRegistry } from '../support/registry-views.ts';

describe('sharing', () => {
  it('names the in-app way first, then the host command', () => {
    should(SHARING_OFF_LINES.join(' ')).match(/Settings › Devices/u);
    should(SHARING_OFF_LINES.at(-1)).match(/machine itself/u);
  });
});

describe('sharingGrantCommand', () => {
  const id = `fy_device_id_${'a'.repeat(22)}`;
  it('uses this device id, so the command can be pasted as it is', () => {
    should(sharingGrantCommand(id)).equal(`fy device grant ${id} sharing --use`);
  });
  it('keeps the placeholder when the id is missing or is not a device id', () => {
    should(sharingGrantCommand(null)).containEql('<device>');
    should(sharingGrantCommand('Ernest; rm -rf ~')).containEql('<device>');
  });
});

describe('ownerRefusal', () => {
  it('says Sharing is off for a grant refusal', () => {
    const refusal = ownerRefusal(new DaemonCallError(403, 'grant_device_not_granted', 'no'));
    should(refusal).containEql({ sharingOff: true, previewAgain: false });
  });
  it('treats a missing passkey as an ordinary refusal', () => {
    const refusal = ownerRefusal(new DaemonCallError(403, 'grant_step_up_required', 'step up'));
    should(refusal.sharingOff).be.false();
    should(refusal.sentence).match(/passkey/u);
  });
  it('asks to preview again when the source changed', () => {
    const refusal = ownerRefusal(new DaemonCallError(409, 'changed_since_preview', 'x'));
    should(refusal.previewAgain).be.true();
    should(refusal.sentence).match(/Preview it again/u);
  });
  it('words each known code', () => {
    for (const code of ['nothing_to_publish', 'name_taken', 'registry_full', 'registry_unknown', 'item_unknown'])
      should(ownerRefusal(new DaemonCallError(409, code, 'x')).sentence).not.equal('x');
  });
  it('falls back to a plain sentence for anything else', () => {
    should(ownerRefusal(new DaemonCallError(500, 'zzz', 'odd')).sentence.length).be.above(0);
    should(ownerRefusal(new DaemonCallError(500, '', 'odd')).previewAgain).be.false();
    should(ownerRefusal(new Error('down')).sentence.length).be.above(0);
    should(ownerRefusal(new Error('x')).sharingOff).be.false();
  });
});

describe('registries and items', () => {
  it('summarises a registry without counting withdrawn items', () => {
    should(registrySummary(ownedRegistry())).equal('1 item · revision 4');
    should(registrySummary(ownedRegistry({}, { withdrawnAt: '2026-10-31T09:00:00.000Z' }))).equal(
      '0 items · revision 4',
    );
  });
  it('reads the latest version', () => {
    should(latestVersion(ownedRegistry().items[0]!)).equal(2);
  });
  it('says how each source state reads', () => {
    const state = (change: Record<string, unknown>) => itemState(ownedRegistry({}, change).items[0]!);
    should(state({})).be.null();
    should(state({ sourceState: 'unchanged' })).containEql({ label: 'Up to date', canPublish: false });
    should(state({ sourceState: 'changed' })).containEql({ label: 'Source changed', canPublish: true });
    should(state({ sourceState: 'unavailable', sourceNote: 'moved' })).containEql({
      detail: 'moved',
      canPublish: false,
    });
    should(state({ sourceState: 'unavailable' })?.detail).be.null();
    should(state({ sourceState: 'changed', withdrawnAt: '2026-10-31T09:00:00.000Z' })).containEql({
      label: 'Withdrawn',
      canPublish: false,
    });
  });
  it('treats an item with no versions as version 1', () => {
    const item = { ...ownedRegistry().items[0]!, versions: [] };
    should(latestVersion(item)).equal(1);
  });
});

describe('exportFileName', () => {
  it('keeps letters of any language and turns the rest into dashes', () => {
    should(exportFileName('Team skills')).equal('Team-skills.registry.json');
    should(exportFileName('チーム/スキル')).equal('チーム-スキル.registry.json');
    should(exportFileName('  ../x  ')).equal('x.registry.json');
    should(exportFileName('///')).equal('registry.registry.json');
  });
});

describe('choosing a registry', () => {
  const registries = [ownedRegistry()];
  it('needs a choice', () => {
    should(choiceProblem(null, registries)).match(/Pick a registry/u);
  });
  it('accepts an existing registry only while it exists', () => {
    should(choiceProblem({ kind: 'existing', registryId: registries[0]!.id }, registries)).be.null();
    should(choiceProblem({ kind: 'existing', registryId: 'cat_gone' }, registries)).match(/gone/u);
  });
  it('checks a new name', () => {
    should(choiceProblem({ kind: 'new', name: '   ' }, registries)).match(/Give the new registry a name/u);
    should(choiceProblem({ kind: 'new', name: 'a\nb' }, registries)).match(/shorter name/u);
    should(choiceProblem({ kind: 'new', name: ' team SKILLS ' }, registries)).match(/already have/u);
    should(choiceProblem({ kind: 'new', name: 'Other' }, registries)).be.null();
  });
  it('previews a new registry against the first, or makes the first', () => {
    const existing = previewPlan({ kind: 'existing', registryId: 'cat_x' }, registries);
    should(existing).eql({ kind: 'use', registryId: 'cat_x' });
    should(previewPlan({ kind: 'new', name: ' New ' }, registries)).eql({ kind: 'use', registryId: registries[0]!.id });
    const first = previewPlan({ kind: 'new', name: ' New ' }, []);
    should(first).eql({ kind: 'make-first', name: 'New' });
    should(previewButtonLabel(first)).match(/Make the registry/u);
    should(previewButtonLabel(existing)).equal('Preview');
  });
});

describe('addState', () => {
  it('waits for a preview', () => {
    should(addState(null, false).enabled).be.false();
  });
  it('refuses a preview that is the same as the version it follows', () => {
    const state = addState(itemPreview({ sameAsVersion: 2, version: 3 }), false);
    should(state.enabled).be.false();
    should(state.reason).match(/version 2/u);
  });
  it('enables Add for a new preview unless busy', () => {
    should(addState(itemPreview(), false)).eql({ enabled: true, reason: null });
    should(addState(itemPreview(), true).enabled).be.false();
  });
});

describe('ownerRefusal for versions', () => {
  it('words each version refusal in one sentence', () => {
    for (const code of ['same_as_version', 'version_current', 'version_retired', 'version_unknown'])
      should(ownerRefusal(new DaemonCallError(409, code, 'x')).sentence).not.equal('x');
    should(ownerRefusal(new DaemonCallError(409, 'version_current', 'x')).sentence).equal(
      'Make another version current first.',
    );
  });
  it('says in plain words which registries were added after the version, and what to do', () => {
    const tail = ': a registry serves an item from the version it was added at.';
    const say = (names: string): string =>
      ownerRefusal(
        new DaemonCallError(409, 'version_before_join', `Version 2 of pdf-tools is not one ${names} may serve${tail}`),
      ).sentence;
    should(say('Friends')).equal(
      "Friends was added after version 2, so it can't offer version 2. Keep the current version, or make a newer one current.",
    );
    should(say('Friends, Reading list')).equal(
      "Friends and Reading list were added after version 2, so they can't offer version 2. Keep the current version, or make a newer one current.",
    );
    should(say('A, B, C')).startWith('A, B and C were added after version 2');
    should(ownerRefusal(new DaemonCallError(409, 'version_before_join', '  ')).sentence).equal(
      "A registry that was added later can't offer that version. Keep the current version, or make a newer one current.",
    );
  });
  it('asks to look again when the current version moved on', () => {
    should(ownerRefusal(new DaemonCallError(409, 'current_changed', 'x')).previewAgain).be.true();
  });
  it('offers Make version N current when the preview equals an older kept version', () => {
    const state = addState(itemPreview({ sameAsVersion: 2, version: 4 }), false, true);
    should(state.enabled).be.false();
    should(state.reason).equal('That is version 2. Make version 2 current instead.');
  });
});
