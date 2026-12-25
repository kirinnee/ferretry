/**
 * A held change whose words say "you cannot allow it here" has NO Allow anywhere it could be pressed (catlin: the card said it,
 * and the button still asked the passkey and was refused after). The app reads the fact from the sentences it already gets,
 * with the daemon's own words: these rows hold the texts equal and every place that draws Allow or Confirm.
 */
import { describe, expect, it } from 'bun:test';
import { interact, mount, must } from '@ferretry/app/testing';
import { HeldChangeCard } from '../../../app/config-files/held-change-request.tsx';
import { CANNOT_ALLOW_WORDS, cannotBeAllowedHere } from '../../../app/config-files/cannot-allow.ts';
import { ConfirmButton, IDLE } from '../../../app/config-files/confirm-button.tsx';
import { cannotBeAllowed, heldForAgentsSentences } from '../../../host/config/held-for-agents.ts';
import { heldRequestOf } from '../../../host/config/held-requests.ts';
import { mcpItemAgentHeld } from '../../../../../plugins/mcp/contract/agent-hold.ts';
import { recordingClient } from '../../support/app-client.ts';

const mcpSentences = (before: unknown, after: unknown): readonly string[] =>
  heldForAgentsSentences(
    { heldForAgents: (b, a) => mcpItemAgentHeld(b as never, a as never) },
    'mcp/x.yaml',
    before,
    after,
  );

/** What the daemon says, for each kind of "cannot allow": a hidden key, too long to show, and could not be checked. */
const CANNOT = [
  ...mcpSentences(undefined, { command: 'notes-cli', args: ['send', '--api-key', 'kettle-sofa'] }),
  ...mcpSentences(undefined, { command: `npx ${'a'.repeat(2500)}` }),
  'This change could not be checked, so you cannot allow it here. Open the file and add it yourself.',
];
const ORDINARY = [
  ...mcpSentences(undefined, { command: 'npx', args: ['-y', 'notes-helper'] }),
  'raises the limit from 5 to 50',
];

const pending = (changes: readonly string[]) => ({
  path: 'mcp/x.yaml',
  etag: 'etag-1',
  changes: [...changes],
  ask: 'A7',
  madeByLine: 'Made by the ferret :wren (named by its session credential).',
});

describe('the words the app reads are the words the daemon writes', () => {
  it('holds the app text equal to the daemon’s (the Runtimes editor’s own row holds the same literal)', () => {
    expect(CANNOT_ALLOW_WORDS).toBe('you cannot allow it here');
    expect(cannotBeAllowed(`x ${CANNOT_ALLOW_WORDS} y`)).toBe(true);
    for (const sentence of CANNOT) {
      expect(cannotBeAllowed(sentence)).toBe(true);
      expect(cannotBeAllowedHere([sentence])).toBe(true);
    }
    for (const sentence of ORDINARY) {
      expect(cannotBeAllowed(sentence)).toBe(false);
      expect(cannotBeAllowedHere([sentence])).toBe(false);
    }
  });
});

describe('no Allow where it would only be refused', () => {
  it('the card (Needs you, and the window that opens by itself): Refuse alone, and an ordinary card keeps Allow', async () => {
    const recorded = recordingClient(() => ({}));
    const draw = (changes: readonly string[]) => (
      <HeldChangeCard
        client={recorded.client}
        pending={pending(changes)}
        onDone={() => undefined}
        onRefresh={() => undefined}
      />
    );
    for (const sentence of CANNOT) {
      const view = await mount(draw([sentence]));
      expect(view.container.querySelector('[data-held-change-allow]')).toBeNull();
      expect(view.container.querySelector('[data-held-change-refuse]')).not.toBeNull();
      await view.unmount();
    }
    const mixed = await mount(draw([ORDINARY[0] as string, CANNOT[0] as string]));
    expect(mixed.container.querySelector('[data-held-change-allow]')).toBeNull();
    await mixed.unmount();
    const ordinary = await mount(draw(ORDINARY));
    expect(ordinary.container.querySelector('[data-held-change-allow]')).not.toBeNull();
    await ordinary.unmount();
  });

  it('Settings › Files Confirm (the list and the editor): none for such a change, one for an ordinary one', async () => {
    for (const sentence of CANNOT) {
      const view = await mount(
        <ConfirmButton state={IDLE} name="mcp/x.yaml" changes={[sentence]} onConfirm={() => undefined} />,
      );
      expect(view.container.querySelector('[data-config-confirm]')).toBeNull();
      await view.unmount();
    }
    const ordinary = await mount(
      <ConfirmButton state={IDLE} name="mcp/x.yaml" changes={ORDINARY} onConfirm={() => undefined} />,
    );
    await interact(() =>
      must(ordinary.container.querySelector('[data-config-confirm]'), 'confirm').getAttribute('data-config-confirm'),
    );
    expect(ordinary.container.querySelector('[data-config-confirm]')).not.toBeNull();
    await ordinary.unmount();
  });

  it('the Request the daemon raises keeps both options (Asks needs two and a yes among them) and says plainly that Allow is not possible here', () => {
    const edit = (sentences: readonly string[]) => ({
      id: 'mcp/x.yaml@e1',
      plugin: 'mcp',
      path: 'mcp/x.yaml',
      etag: 'e1',
      removal: false,
      sentences,
    });
    for (const sentence of CANNOT) {
      const options = heldRequestOf(edit([sentence])).round.action.options;
      expect(options.map(option => option.id)).toEqual(['allow', 'refuse']);
      expect(options[0]?.label).toBe('Allow (not possible here)');
    }
    const ordinary = heldRequestOf(edit(ORDINARY)).round.action.options;
    expect(ordinary.map(option => option.id)).toEqual(['allow', 'refuse']);
    expect(ordinary[0]?.label).toBe('Allow');
  });
});
