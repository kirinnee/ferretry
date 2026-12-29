import { describe, expect, test } from 'bun:test';
import { interact, mount, must, noteClientDaemon, settleUntil } from '@ferretry/app/testing';
import { type DaemonReach, publishHeldFiles, requestOpens } from '@ferretry/app';
import {
  COPY_REFUSED_SETTINGS,
  type ProjectInfo,
  ProjectInfoSchema,
  type SettingsProposal,
} from '../../../contract/index.ts';
import { readConfigText } from '@ferretry/std/yaml';
import { CopySettingsDialog, UNLOCK_DISMISSED } from '../../../app/features/settings-copy/copy-dialog.tsx';
import { type CopyEnd, copyEndsOf } from '../../../app/features/settings-copy/copy-ends.ts';
import {
  CopySettingsSection,
  NO_OTHER_MACHINE,
  offersCopy,
} from '../../../app/features/settings-copy/copy-section.tsx';
import { HELD_HERE, ProposalCard, resultLine } from '../../../app/features/settings-copy/proposal-card.tsx';
import { ProjectCard } from '../../../app/views/project-card.tsx';
import type { MachineChip, ProjectGroup } from '../../../app/lib/machine-groups.ts';
import { type Call, clickEvent, refusal, scripted } from './support/client.ts';

const READ = 'GET /v1/config/file';
const WRITE = 'PUT /v1/config/file';
const SEND = 'PUT /v1/projects/:id/settings-proposal';
const HELD = 'GET /v1/projects/:id/settings-proposal';
const CLEAR = 'DELETE /v1/projects/:id/settings-proposal';
const MINE = '11111111-1111-4111-8111-111111111111';
const THEIRS = '22222222-2222-4222-8222-222222222222';

const info = (id: string): ProjectInfo =>
  ProjectInfoSchema.parse({
    id,
    name: 'site',
    path: '/work/site',
    source: 'existing-folder',
    createdAt: '2026-08-01T10:00:00.000Z',
  });
const chip = (daemon: string, id: string, over: Partial<MachineChip> = {}): MachineChip => ({
  daemon,
  machine: daemon,
  project: info(id),
  reachable: true,
  lastSeenAt: 1,
  here: daemon === 'laptop',
  ...over,
});
const press = (selector: string) =>
  interact(() => must(document.querySelector(selector), selector).dispatchEvent(clickEvent()));
const text = (selector: string) => document.querySelector(selector)?.textContent ?? '';
const has = (selector: string) => document.querySelector(selector) !== null;

const PROPOSAL: SettingsProposal = {
  from: 'laptop',
  receivedAt: '2026-12-18T10:00:00.000Z' as SettingsProposal['receivedAt'],
  revision: '11111111-1111-4111-8111-111111111111',
  files: [{ collection: 'projects', text: 'consent:\n  merge: always\n' }],
};

const sourceClient = (files: Record<string, unknown> = {}, calls: Call[] = []) =>
  scripted(
    {
      [READ]: (call: Call) => files[String(call.query?.path)] ?? { exists: false, text: '', etag: 'absent' },
    },
    calls,
  );

const end = (c: MachineChip, client = scripted({}), press: CopyEnd['press'] = async act => await act()): CopyEnd => ({
  chip: c,
  client,
  press,
});

describe('CopySettingsDialog', () => {
  test('shows a plain schema refusal, finishes reading, and still sends the other file', async () => {
    const calls: Call[] = [];
    const source = end(
      chip('laptop', MINE),
      sourceClient({
        [`projects/${MINE}.yaml`]: {
          exists: true,
          text: 'defaults: {runtime: 2}\n',
          etag: 'e',
        },
        [`loop-projects/${MINE}.yaml`]: { exists: true, text: 'review:\n  rounds: 2\n', etag: 'e' },
      }),
    );
    const target = end(chip('box', THEIRS), scripted({ [SEND]: { proposal: PROPOSAL } }, calls));
    const mounted = await mount(
      <CopySettingsDialog open onClose={() => undefined} source={source} targets={[target]} />,
    );
    await settleUntil(() => has('[data-copy-settings-left-out]'), 'the file refusal', interact);
    expect(text('[data-copy-settings-left-out]')).toContain(COPY_REFUSED_SETTINGS);
    expect(text('[data-copy-settings-sheet]')).not.toContain('Reading');
    expect((must(document.querySelector('[data-copy-settings-send]'), 'send') as HTMLButtonElement).disabled).toBe(
      false,
    );
    await press('[data-copy-settings-send]');
    await settleUntil(() => has('[data-copy-settings-sent]'), 'sent', interact);
    expect((calls[0]?.body as { files: unknown } | undefined)?.files).toEqual([
      { collection: 'loop-projects', text: 'review:\n  rounds: 2\n' },
    ]);
    await mounted.unmount();
  });
  test('reads what would go, sends it to the chosen machine, and says it waits there for confirmation', async () => {
    const sent: Call[] = [];
    const target = end(chip('box', THEIRS), scripted({ [SEND]: { proposal: PROPOSAL } }, sent));
    const source = end(
      chip('laptop', MINE),
      sourceClient({ [`projects/${MINE}.yaml`]: { exists: true, text: 'consent:\n  merge: ask\n', etag: 'e' } }),
    );
    const mounted = await mount(
      <CopySettingsDialog open onClose={() => undefined} source={source} targets={[target]} />,
    );
    await settleUntil(() => has('[data-copy-settings-file]'), 'the plan', interact);
    expect(text('[data-copy-settings-file]')).toBe('Project settings');
    expect(text('[data-copy-settings-sheet]')).toContain('The GitHub account is not copied');
    // One machine takes the copy: it is already chosen.
    expect((must(document.querySelector('[data-copy-settings-send]'), 'send') as HTMLButtonElement).disabled).toBe(
      false,
    );
    await press('[data-copy-settings-send]');
    await settleUntil(() => has('[data-copy-settings-sent]'), 'the sent line', interact);
    expect(text('[data-copy-settings-sent]')).toContain('Sent to box. It waits there for you to confirm.');
    expect(sent.map(call => [call.params, call.body])).toEqual([
      [{ id: THEIRS }, { from: 'laptop', files: [{ collection: 'projects', text: 'consent:\n  merge: ask\n' }] }],
    ]);
    await mounted.unmount();
  });

  test('waits for a choice among several machines, and offers none that cannot take it, with the reason', async () => {
    const box = end(chip('box', THEIRS), scripted({ [SEND]: { proposal: PROPOSAL } }));
    const away = end(chip('phone', THEIRS, { reachable: false }));
    const desk = end(chip('desk', THEIRS), scripted({ [SEND]: { proposal: PROPOSAL } }));
    const source = end(
      chip('laptop', MINE),
      sourceClient({ [`projects/${MINE}.yaml`]: { exists: true, text: 'consent: {merge: ask}\n', etag: 'e' } }),
    );
    const mounted = await mount(
      <CopySettingsDialog open onClose={() => undefined} source={source} targets={[box, away, desk]} />,
    );
    await settleUntil(() => has('[data-copy-settings-file]'), 'the plan', interact);
    expect(text('[data-copy-settings-target="phone"]')).toContain('phone is not answering');
    const sendButton = () => must(document.querySelector('[data-copy-settings-send]'), 'send') as HTMLButtonElement;
    expect(sendButton().disabled).toBe(true);
    await interact(() =>
      must(document.querySelector('[data-copy-settings-target="box"] input'), 'radio').dispatchEvent(clickEvent()),
    );
    expect(sendButton().disabled).toBe(false);
    await mounted.unmount();
  });

  test('says what was left out and why, and says so when there is nothing to copy', async () => {
    const leaky = end(
      chip('laptop', MINE),
      sourceClient({
        [`loop-projects/${MINE}.yaml`]: {
          exists: true,
          text: 'review:\n  token: ghp_0123456789abcdef0123456789abcdef0123\n',
          etag: 'e',
        },
      }),
    );
    const target = end(chip('box', THEIRS));
    const first = await mount(<CopySettingsDialog open onClose={() => undefined} source={leaky} targets={[target]} />);
    await settleUntil(() => has('[data-copy-settings-left-out]'), 'the left-out line', interact);
    expect(text('[data-copy-settings-left-out]')).toContain('Loop and review rules');
    expect(document.body.textContent).not.toContain('ghp_');
    expect((must(document.querySelector('[data-copy-settings-send]'), 'send') as HTMLButtonElement).disabled).toBe(
      true,
    );
    await first.unmount();

    const none = await mount(
      <CopySettingsDialog
        open
        onClose={() => undefined}
        source={end(chip('laptop', MINE), sourceClient())}
        targets={[target]}
      />,
    );
    await settleUntil(() => has('[data-copy-settings-empty]'), 'the empty line', interact);
    await none.unmount();
  });

  test('quotes a refusal, and says when the unlock was dismissed', async () => {
    const files = { [`projects/${MINE}.yaml`]: { exists: true, text: 'consent: {merge: ask}\n', etag: 'e' } };
    const refused = end(chip('box', THEIRS), scripted({ [SEND]: refusal(403, 'unlock the machine first') }));
    const first = await mount(
      <CopySettingsDialog
        open
        onClose={() => undefined}
        source={end(chip('laptop', MINE), sourceClient(files))}
        targets={[refused]}
      />,
    );
    await settleUntil(() => has('[data-copy-settings-file]'), 'the plan', interact);
    await press('[data-copy-settings-send]');
    await settleUntil(() => has('[data-copy-settings-error]'), 'the refusal', interact);
    expect(text('[data-copy-settings-error]')).toContain('unlock the machine first');
    await first.unmount();

    const dismissed = end(chip('box', THEIRS), scripted({}), async () => undefined);
    const second = await mount(
      <CopySettingsDialog
        open
        onClose={() => undefined}
        source={end(chip('laptop', MINE), sourceClient(files))}
        targets={[dismissed]}
      />,
    );
    await settleUntil(() => has('[data-copy-settings-file]'), 'the plan', interact);
    await press('[data-copy-settings-send]');
    await settleUntil(() => has('[data-copy-settings-error]'), 'the dismissal', interact);
    expect(text('[data-copy-settings-error]')).toBe(UNLOCK_DISMISSED);
    await second.unmount();
  });

  test('leaves out a file this machine could not read and says so, and Cancel closes', async () => {
    let closed = 0;
    const broken = end(chip('laptop', MINE), scripted({ [READ]: { nonsense: 1 } }));
    const mounted = await mount(
      <CopySettingsDialog open onClose={() => (closed += 1)} source={broken} targets={[end(chip('box', THEIRS))]} />,
    );
    await settleUntil(() => has('[data-copy-settings-left-out]'), 'the left-out line', interact);
    expect(text('[data-copy-settings-left-out]')).toContain('could not be read');
    await press('[data-copy-settings-close]');
    expect(closed).toBe(1);
    await mounted.unmount();
  });
});

describe('ProposalCard', () => {
  const held = (calls: Call[] = [], over: Record<string, unknown> = {}) =>
    scripted(
      {
        [HELD]: { proposal: PROPOSAL },
        [READ]: { exists: true, text: 'consent:\n  merge: ask\n', etag: 'e1' },
        [WRITE]: { outcome: 'applied' },
        [CLEAR]: { proposal: null },
        ...over,
      },
      calls,
    );

  test('draws nothing when nothing is waiting, or when this machine cannot say', async () => {
    const none = await mount(<ProposalCard client={scripted({ [HELD]: { proposal: null } })} projectId={MINE} />);
    await interact(async () => await Promise.resolve());
    expect(none.container.querySelector('[data-settings-proposal]')).toBeNull();
    await none.unmount();
    const unreadable = await mount(<ProposalCard client={scripted({ [HELD]: refusal(500, 'no') })} projectId={MINE} />);
    await interact(async () => await Promise.resolve());
    expect(unreadable.container.querySelector('[data-settings-proposal]')).toBeNull();
    await unreadable.unmount();
  });

  test('shows who it is from and the changes line by line, and changes nothing until Apply', async () => {
    const calls: Call[] = [];
    const mounted = await mount(<ProposalCard client={held(calls)} projectId={MINE} />);
    await settleUntil(() => has('[data-settings-proposal]'), 'the card', interact);
    expect(text('[data-settings-proposal] h2')).toBe('Settings from laptop, waiting for you');
    expect(
      [...document.querySelectorAll('[data-diff]')].map(
        line => `${line.getAttribute('data-diff')}:${line.textContent}`,
      ),
    ).toEqual(['same:  consent:', 'del:-   merge: ask', 'add:+   merge: always']);
    expect(calls.some(call => call.route === WRITE)).toBe(false);
    await mounted.unmount();
  });

  test('keeps a two-file proposal visible with a malformed target, applies only the readable file and reads again to recover', async () => {
    const calls: Call[] = [];
    let broken = true;
    const client = held(calls, {
      [HELD]: {
        proposal: {
          ...PROPOSAL,
          files: [...PROPOSAL.files, { collection: 'loop-projects', text: 'review:\n  rounds: 2\n' }],
        },
      },
      [READ]: (call: Call) => ({
        exists: true,
        text: call.query?.path?.startsWith('projects/')
          ? broken
            ? 'setup: [unclosed'
            : 'consent:\n  merge: ask\n'
          : 'review:\n  rounds: 1\n',
        etag: broken ? 'broken-etag' : 'fresh-etag',
      }),
    });
    const mounted = await mount(<ProposalCard client={client} projectId={MINE} />);
    await settleUntil(() => has('[data-settings-proposal-file-error]'), 'per-file error', interact);
    expect(text('[data-settings-proposal] h2')).toContain('waiting for you');
    expect(text('[data-settings-proposal-file="projects"]')).toContain('Cannot apply');
    expect(text('[data-settings-proposal-file="loop-projects"]')).toContain('rounds: 2');
    expect(text('[data-settings-proposal]')).toContain('Comments in copied files are not kept.');
    expect(has('[data-settings-proposal-discard]')).toBe(true);
    expect(has('[data-settings-proposal-read-again]')).toBe(true);
    await press('[data-settings-proposal-apply]');
    await settleUntil(() => text('[data-settings-proposal]').includes('not applied'), 'partial result', interact);
    expect(calls.filter(call => call.route === WRITE).map(call => (call.body as { path: string }).path)).toEqual([
      `loop-projects/${MINE}.yaml`,
    ]);
    expect(calls.some(call => call.route === CLEAR)).toBe(false);
    broken = false;
    await press('[data-settings-proposal-read-again]');
    await settleUntil(() => !has('[data-settings-proposal-file-error]'), 'repaired target', interact);
    await press('[data-settings-proposal-apply]');
    await settleUntil(() => has('[data-settings-proposal="finished"]'), 'fully applied', interact);
    expect(
      calls
        .filter(call => call.route === WRITE)
        .slice(1)
        .every(call => (call.body as { etag: string }).etag === 'fresh-etag'),
    ).toBe(true);
    await mounted.unmount();
  });

  test('keeps Discard and Read again when no target file can be read and disables Apply', async () => {
    const mounted = await mount(
      <ProposalCard client={held([], { [READ]: refusal(403, 'cannot read') })} projectId={MINE} />,
    );
    await settleUntil(() => has('[data-settings-proposal-file-error]'), 'read error', interact);
    expect(
      (must(document.querySelector('[data-settings-proposal-apply]'), 'apply') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(has('[data-settings-proposal-read-again]')).toBe(true);
    await press('[data-settings-proposal-discard]');
    await settleUntil(() => has('[data-settings-proposal="finished"]'), 'discarded', interact);
    expect(text('[data-settings-proposal="finished"]')).toContain('Discarded');
    await mounted.unmount();
  });

  test('shows and writes the same text with the target’s completed setup kept', async () => {
    const calls: Call[] = [];
    const client = held(calls, {
      [HELD]: { proposal: { ...PROPOSAL, files: [{ collection: 'projects', text: 'defaults:\n  runtime: new\n' }] } },
      [READ]: {
        exists: true,
        text: 'defaults:\n  runtime: old\nsetup:\n  completedAt: 2026-12-02T10:00:00.000Z\n',
        etag: 'target-etag',
      },
    });
    const mounted = await mount(<ProposalCard client={client} projectId={MINE} />);
    await settleUntil(() => has('[data-settings-proposal-apply]'), 'apply', interact);
    const shown = [...document.querySelectorAll('[data-diff]')]
      .filter(line => line.getAttribute('data-diff') !== 'del')
      .map(line => line.textContent?.slice(2))
      .join('\n');
    expect(shown).toContain('completedAt: 2026-12-02T10:00:00.000Z');
    expect(document.querySelector('[data-diff="del"]')?.textContent).not.toContain('setup');
    await press('[data-settings-proposal-apply]');
    await settleUntil(() => has('[data-settings-proposal="finished"]'), 'applied', interact);
    const body = calls.find(call => call.route === WRITE)?.body as { text: string; etag: string };
    const read = readConfigText(body.text);
    expect(read.ok && read.read.value).toEqual({
      defaults: { runtime: 'new' },
      setup: { completedAt: '2026-12-02T10:00:00.000Z' },
    });
    expect(body.text.trim()).toBe(shown);
    expect(body.etag).toBe('target-etag');
    await mounted.unmount();
  });

  test('Apply writes through the config route, discards the proposal, and tells the screen', async () => {
    const calls: Call[] = [];
    let applied = 0;
    const mounted = await mount(
      <ProposalCard client={held(calls)} projectId={MINE} onApplied={() => (applied += 1)} />,
    );
    await settleUntil(() => has('[data-settings-proposal-apply]'), 'apply', interact);
    await press('[data-settings-proposal-apply]');
    await settleUntil(() => has('[data-settings-proposal="finished"]'), 'the result', interact);
    expect(text('[data-settings-proposal="finished"]')).toContain('Project settings: applied.');
    expect(calls.map(call => call.route).filter(route => route === WRITE || route === CLEAR)).toEqual([WRITE, CLEAR]);
    expect(applied).toBe(1);
    // It names the revision the owner reviewed, so a newer proposal is never cleared by this Apply.
    expect(calls.find(call => call.route === CLEAR)?.query).toEqual({ revision: PROPOSAL.revision });
    await mounted.unmount();
  });

  test('Apply writes against the etag read when the diff was shown, so a change made after viewing is refused', async () => {
    const calls: Call[] = [];
    let reads = 0;
    const client = held(calls, {
      [READ]: () => {
        reads += 1;
        return {
          exists: true,
          text: reads === 1 ? 'consent:\n  merge: ask\n' : 'consent:\n  merge: never\n',
          etag: `etag-${String(reads)}`,
        };
      },
      [WRITE]: (call: Call) =>
        (call.body as { etag: string }).etag === 'etag-1'
          ? refusal(409, 'the file changed since it was read')
          : { outcome: 'applied' },
    });
    const mounted = await mount(<ProposalCard client={client} projectId={MINE} />);
    await settleUntil(() => has('[data-settings-proposal-apply]'), 'apply', interact);
    await press('[data-settings-proposal-apply]');
    await settleUntil(() => text('[data-settings-proposal]').includes('not applied'), 'the refusal', interact);
    expect(calls.filter(call => call.route === WRITE).map(call => (call.body as { etag: string }).etag)).toEqual([
      'etag-1',
    ]);
    expect(calls.filter(call => call.route === READ)).toHaveLength(1);
    expect(text('[data-settings-proposal]')).toContain('the file changed since it was read');
    expect(calls.some(call => call.route === CLEAR)).toBe(false);
    await press('[data-settings-proposal-read-again]');
    await settleUntil(() => calls.filter(call => call.route === READ).length === 2, 'fresh diff', interact);
    expect(text('[data-settings-proposal]')).not.toContain('not applied');
    expect(text('[data-diff="del"]')).toContain('merge: never');
    await press('[data-settings-proposal-apply]');
    await settleUntil(() => has('[data-settings-proposal="finished"]'), 'applied after refresh', interact);
    expect(calls.filter(call => call.route === WRITE).map(call => (call.body as { etag: string }).etag)).toEqual([
      'etag-1',
      'etag-2',
    ]);
    await mounted.unmount();
  });

  test('says a widening rule was held for the owner, and keeps the proposal when a file was refused', async () => {
    const heldClient = held([], { [WRITE]: { outcome: 'pending' } });
    noteClientDaemon(heldClient, 'm');
    const heldFirst = await mount(<ProposalCard client={heldClient} projectId={MINE} />);
    await settleUntil(() => has('[data-settings-proposal-apply]'), 'apply', interact);
    await press('[data-settings-proposal-apply]');
    await settleUntil(() => has('[data-settings-proposal="finished"]'), 'the result', interact);
    expect(text('[data-settings-proposal="finished"]')).toContain(HELD_HERE);
    // The yes is the one Decide line beside it (and the window), never a way to Settings.
    await interact(() => publishHeldFiles('m', new Map([[`projects/${MINE}.yaml`, 'A9']])));
    await settleUntil(() => has('[data-held-decide]'), 'the Decide line', interact);
    expect(text('[data-settings-proposal="finished"]')).not.toContain('Settings');
    await press('[data-held-decide-button]');
    expect(requestOpens.take('m')).toBe('A9');
    await interact(() => publishHeldFiles('m', undefined));
    await heldFirst.unmount();

    const calls: Call[] = [];
    const refused = await mount(
      <ProposalCard client={held(calls, { [WRITE]: refusal(409, 'the file changed') })} projectId={MINE} />,
    );
    await settleUntil(() => has('[data-settings-proposal-apply]'), 'apply', interact);
    await press('[data-settings-proposal-apply]');
    await settleUntil(() => text('[data-settings-proposal]').includes('not applied'), 'the refusal', interact);
    expect(text('[data-settings-proposal]')).toContain('the file changed');
    expect(calls.some(call => call.route === CLEAR)).toBe(false);
    expect(has('[data-settings-proposal-apply]')).toBe(true);
    await refused.unmount();
  });

  test('Discard drops the proposal and says nothing changed; a failed discard quotes the refusal', async () => {
    const calls: Call[] = [];
    const mounted = await mount(<ProposalCard client={held(calls)} projectId={MINE} />);
    await settleUntil(() => has('[data-settings-proposal-discard]'), 'discard', interact);
    await press('[data-settings-proposal-discard]');
    await settleUntil(() => text('[data-settings-proposal="finished"]').includes('Discarded'), 'the line', interact);
    expect(calls.some(call => call.route === WRITE)).toBe(false);
    await mounted.unmount();

    const failing = await mount(
      <ProposalCard client={held([], { [CLEAR]: refusal(403, 'unlock first') })} projectId={MINE} />,
    );
    await settleUntil(() => has('[data-settings-proposal-discard]'), 'discard', interact);
    await press('[data-settings-proposal-discard]');
    await settleUntil(() => has('[data-settings-proposal-error]'), 'the refusal', interact);
    expect(text('[data-settings-proposal-error]')).toContain('unlock first');
    await failing.unmount();
  });

  test('Apply or Discard of an older proposal keeps the newer one that arrived meanwhile, and shows it', async () => {
    const NEWER: SettingsProposal = {
      ...PROPOSAL,
      from: 'tablet',
      receivedAt: '2026-12-18T10:05:00.000Z' as SettingsProposal['receivedAt'],
      revision: '22222222-2222-4222-8222-222222222222',
    };
    for (const act of ['apply', 'discard'] as const) {
      let reads = 0;
      const calls: Call[] = [];
      const mounted = await mount(
        <ProposalCard
          client={held(calls, {
            // The first read is what the owner reviewed; once it is answered a newer one is held.
            [HELD]: () => ({ proposal: reads++ === 0 ? PROPOSAL : NEWER }),
            [CLEAR]: { proposal: NEWER },
          })}
          projectId={MINE}
        />,
      );
      await settleUntil(() => has(`[data-settings-proposal-${act}]`), act, interact);
      await press(`[data-settings-proposal-${act}]`);
      await settleUntil(() => has('[data-settings-proposal="tablet"]'), 'the newer proposal', interact);
      expect(text('[data-settings-proposal] h2')).toBe('Settings from tablet, waiting for you');
      expect(has('[data-settings-proposal="finished"]')).toBe(false);
      await mounted.unmount();
    }
  });

  test('a failed clean-up after applying quotes the refusal, leaves the proposal there and still tells the screen to read again once', async () => {
    let applied = 0;
    const mounted = await mount(
      <ProposalCard
        client={held([], { [CLEAR]: refusal(500, 'could not clear') })}
        projectId={MINE}
        onApplied={() => (applied += 1)}
      />,
    );
    await settleUntil(() => has('[data-settings-proposal-apply]'), 'apply', interact);
    await press('[data-settings-proposal-apply]');
    await settleUntil(() => has('[data-settings-proposal-error]'), 'the refusal', interact);
    expect(text('[data-settings-proposal-error]')).toContain('could not clear');
    // The writes were made, so the Loops panel must read them whatever the clean-up said.
    expect(applied).toBe(1);
    await mounted.unmount();
  });

  test('resultLine says each outcome in a sentence', () => {
    expect(resultLine({ collection: 'loop-projects', outcome: 'applied' })).toBe('Loop and review rules: applied.');
    expect(resultLine({ collection: 'projects', outcome: 'held' })).toBe(`Project settings: ${HELD_HERE}`);
    expect(resultLine({ collection: 'projects', outcome: 'refused', message: 'no' })).toBe(
      'Project settings: not applied. no',
    );
  });
});

describe('where a copy may start', () => {
  const here = chip('laptop', MINE);
  const box = chip('box', THEIRS);
  const group: ProjectGroup = { key: 'k', chips: [here, box], primary: here };
  const reach = (daemon: string, client = scripted({})): DaemonReach =>
    ({
      daemon,
      machine: daemon,
      online: true,
      client,
      press: async (act: () => Promise<unknown>) => await act(),
    }) as unknown as DaemonReach;

  test('offersCopy: only where this machine and another both hold the project', () => {
    expect(offersCopy(group, 'laptop')).toBe(true);
    expect(offersCopy({ key: 'k', chips: [here], primary: here }, 'laptop')).toBe(false);
    expect(offersCopy(group, 'phone')).toBe(false);
    expect(offersCopy(undefined, 'laptop')).toBe(false);
    expect(offersCopy(group, undefined)).toBe(false);
  });

  test('copyEndsOf: each end from the shell’s rows, this page’s own client for its machine, and none for a machine with no client', () => {
    const own = scripted({});
    const viaRows = copyEndsOf(group, 'laptop', 'laptop', own, [reach('laptop'), reach('box')]);
    expect([viaRows.source?.chip.daemon, viaRows.targets.map(target => target.chip.daemon)]).toEqual([
      'laptop',
      ['box'],
    ]);
    const alone = copyEndsOf(group, 'laptop', 'laptop', own, []);
    expect(alone.source?.client).toBe(own);
    expect(alone.targets).toEqual([]);
    expect(copyEndsOf(group, 'laptop', 'laptop', undefined, []).source).toBeUndefined();
    expect(copyEndsOf(undefined, 'laptop', 'laptop', own, []).source).toBeUndefined();
  });

  test('the section says the project is on no other machine when the shell holds none', async () => {
    const mounted = await mount(<CopySettingsSection client={scripted({})} daemon="laptop" project={info(MINE)} />);
    expect(mounted.container.querySelector('[data-copy-settings-none]')?.textContent).toBe(NO_OTHER_MACHINE);
    await mounted.unmount();
  });

  test('a row offers the button only when the caller says it may, and pressing it calls back', async () => {
    let pressed = 0;
    const withButton = await mount(
      <ProjectCard project={info(MINE)} activeFerrets={0} group={group} onCopySettings={() => (pressed += 1)} />,
    );
    await press('[data-copy-settings-row]');
    expect(pressed).toBe(1);
    await withButton.unmount();
    const without = await mount(<ProjectCard project={info(MINE)} activeFerrets={0} group={group} />);
    expect(without.container.querySelector('[data-copy-settings-row]')).toBeNull();
    await without.unmount();
  });
});
