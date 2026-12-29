/**
 * The host finds the request an `ask:input` ask is the card of, and refuses to draw a field it cannot read exactly.
 * A malformed or extra shape on the value path shows nothing to type into: it never falls through to a raw field.
 */
import { describe, expect, it } from 'bun:test';
import {
  expectRequestOnScreen,
  isRequestOnScreen,
  openRequest,
  requestOpens,
  useRequestOnScreenTitle,
} from '@ferretry/app';
import { titleWords } from '../../../app/lib/input-card.ts';
import { WithViewPlace } from '@ferretry/app/testing';
import { InputCardHost, isAskRequest } from '../../../app/features/input/input-card-host.tsx';
import { UnsureLines } from '../../../app/features/input/unsure-line.tsx';
import { click, settle, typeInto } from '../../support/app/dom-form.ts';
import { mount } from '../../support/app/dom.ts';
import {
  FAKE_VALUE,
  pageRequest,
  REQUEST_ID,
  recordingClient,
  savedRequest,
  terminalRequest,
} from '../../support/app/input-fixtures.ts';

const ask = (
  ref: Record<string, unknown> = { kind: 'input', request: REQUEST_ID },
  prompt = '[sudo] password for sam:',
) => ({
  ref,
  subject: 'Hadi needs a password',
  context: `This follows A1 in the same login.\nThe agent says: ${prompt}`,
  ferret: 'hadi',
  ferretName: 'Hadi',
});

async function host(requests: readonly unknown[], value: unknown = ask()) {
  const rig = recordingClient(async route =>
    route === 'GET /v1/ferrets/:ferretId/input-requests' ? { requests } : {},
  );
  const mounted = await mount(<InputCardHost client={rig.client} value={value} />);
  await settle();
  return { ...rig, mounted };
}

/** The machine the card is drawn on, as the shell's view place says it. */
const PLACE = {
  daemon: 'host-m',
  machine: 'x',
  online: true,
  authority: () => ({ kind: 'open' }),
  authorityOf: () => ({ kind: 'open' }),
  press: (act: () => void) => act(),
} as never;

async function placed(requests: readonly unknown[], value: unknown = ask()) {
  const rig = recordingClient(async route =>
    route === 'GET /v1/ferrets/:ferretId/input-requests' ? { requests } : {},
  );
  const mounted = await mount(
    <WithViewPlace place={PLACE}>
      <InputCardHost client={rig.client} value={value} />
    </WithViewPlace>,
  );
  return { ...rig, mounted };
}

describe('the input card host: one card, never two', () => {
  it('leaves the line of an answer nobody is sure of on its own machine’s page, also when the item went away at the press', async () => {
    let answer: () => void = () => undefined;
    const sent = new Promise<void>(resolve => {
      answer = resolve;
    });
    const rig = recordingClient(async route => {
      if (route.endsWith('/deliver')) {
        await sent;
        throw Object.assign(new Error('x'), { status: 503, code: 'arrival_unknown' });
      }
      return route === 'GET /v1/ferrets/:ferretId/input-requests' ? { requests: [terminalRequest()] } : {};
    });
    const lines = await mount(<UnsureLines daemon="host-m" />);
    const item = await mount(
      <WithViewPlace place={PLACE}>
        <InputCardHost client={rig.client} value={ask()} />
      </WithViewPlace>,
    );
    try {
      await settle();
      await typeInto(item.container.querySelector('[data-input-value]'), FAKE_VALUE);
      await click(item.container.querySelector('[data-input-send]'));
      await item.unmount();
      expect(lines.container.innerHTML).toBe('');
      answer();
      await settle();
      expect(lines.container.querySelector('[data-input-unsure] p')?.textContent).toBe(
        'We are not sure that what you sent for Hadi arrived. Look at the terminal.',
      );
      await click(lines.container.querySelector('[data-input-unsure-close]'));
      expect(lines.container.innerHTML).toBe('');
    } finally {
      await lines.unmount();
    }
  });

  it('holds its ask on the screen once it has READ the request, and gives it back when it goes', async () => {
    const { mounted } = await placed([terminalRequest()]);
    await settle();
    expect(isRequestOnScreen('host-m', 'A7')).toBe(true);
    await mounted.unmount();
    expect(isRequestOnScreen('host-m', 'A7')).toBe(false);
  });

  it('holds nothing while the request is still being read, so the window still shows the ask', async () => {
    const waiting = recordingClient(() => new Promise(() => undefined));
    const mounted = await mount(
      <WithViewPlace place={PLACE}>
        <InputCardHost client={waiting.client} value={ask()} />
      </WithViewPlace>,
    );
    await settle();
    expect(mounted.container.querySelector('[data-input-request]')).toBeNull();
    expect(isRequestOnScreen('host-m', 'A7')).toBe(false);
    await mounted.unmount();
  });

  it('gives the ask’s page the words the card calls itself, once it has read the request', async () => {
    const Probe = () => <span data-probe-title="">{useRequestOnScreenTitle('host-m', 'A7') ?? 'none'}</span>;
    const probe = await mount(<Probe />);
    expect(probe.container.querySelector('[data-probe-title]')?.textContent).toBe('none');
    const { mounted } = await placed([terminalRequest()]);
    await settle();
    expect(probe.container.querySelector('[data-probe-title]')?.textContent).toBe(
      titleWords(terminalRequest(), 'Hadi'),
    );
    await mounted.unmount();
    await settle();
    expect(probe.container.querySelector('[data-probe-title]')?.textContent).toBe('none');
    await probe.unmount();
  });

  it('ends the page’s "coming" when the request is gone, cannot be read, or the read failed, and when it has read', async () => {
    // The ask carries its own id (`A7`) as the agenda hands it over: that is how the card names what was coming.
    const named = { ...ask(), ask: 'A7' };
    const leaves: (() => void)[] = [expectRequestOnScreen('host-m', 'A7')];
    try {
      const gone = await placed([], named);
      await settle();
      expect(gone.mounted.container.querySelector('[data-input-gone]')).not.toBeNull();
      expect(isRequestOnScreen('host-m', 'A7')).toBe(false);
      await gone.mounted.unmount();

      leaves.push(expectRequestOnScreen('host-m', 'A7'));
      const failing = recordingClient(async () => {
        throw new Error('the machine did not answer');
      });
      const failed = await mount(
        <WithViewPlace place={PLACE}>
          <InputCardHost client={failing.client} value={named} />
        </WithViewPlace>,
      );
      await settle();
      expect(isRequestOnScreen('host-m', 'A7')).toBe(false);
      await failed.unmount();

      // A card that read holds the ask itself: what was coming has come, and the hold goes with the card.
      leaves.push(expectRequestOnScreen('host-m', 'A7'));
      const open = await placed([terminalRequest()], named);
      await settle();
      expect(isRequestOnScreen('host-m', 'A7')).toBe(true);
      await open.mounted.unmount();
      expect(isRequestOnScreen('host-m', 'A7')).toBe(false);
    } finally {
      for (const leave of leaves) leave();
    }
  });

  it('holds nothing when the request is gone, cannot be read here, or the read failed', async () => {
    const gone = await placed([]);
    await settle();
    expect(gone.mounted.container.querySelector('[data-input-gone]')).not.toBeNull();
    expect(isRequestOnScreen('host-m', 'A7')).toBe(false);
    await gone.mounted.unmount();

    const failing = recordingClient(async () => {
      throw new Error('the machine did not answer');
    });
    const failed = await mount(
      <WithViewPlace place={PLACE}>
        <InputCardHost client={failing.client} value={ask()} />
      </WithViewPlace>,
    );
    await settle();
    expect(failed.container.querySelector('[role="alert"]')).not.toBeNull();
    expect(isRequestOnScreen('host-m', 'A7')).toBe(false);
    await failed.unmount();
  });

  it('holds nothing outside a machine view (no place to say which machine)', async () => {
    const { mounted } = await host([terminalRequest()]);
    await settle();
    expect(mounted.container.querySelector(`[data-input-request="${REQUEST_ID}"]`)).not.toBeNull();
    expect(isRequestOnScreen('host-m', 'A7')).toBe(false);
    await mounted.unmount();
  });

  it('brings its own card into view, and into its first field, when its ask is tapped, and opens no window', async () => {
    const { mounted } = await placed([terminalRequest()]);
    await settle();
    const place = mounted.container.querySelector<HTMLElement>('[data-input-card-place]');
    const scrolled: unknown[] = [];
    if (place !== null) place.scrollIntoView = (options?: unknown) => void scrolled.push(options);
    openRequest({ daemon: 'host-m', ask: 'A7' });
    expect(scrolled).toHaveLength(1);
    expect(document.activeElement).toBe(place?.querySelector('input, textarea, select, button') ?? null);
    expect(requestOpens.take('host-m')).toBeUndefined();
    await mounted.unmount();
  });
});

describe('the input card host', () => {
  it('reads the ferret’s open requests and draws the one whose id the ask carries', async () => {
    const other = terminalRequest({ id: 'd'.repeat(32), prompt: 'a different prompt', agendaItemId: 'A9' });
    const { mounted, calls } = await host([other, terminalRequest()]);
    try {
      expect(calls[0]).toEqual({
        route: 'GET /v1/ferrets/:ferretId/input-requests',
        init: { params: { ferretId: 'hadi' } },
      });
      expect(mounted.container.querySelector(`[data-input-request="${REQUEST_ID}"]`)).not.toBeNull();
      expect(mounted.container.querySelectorAll('[data-input-value]')).toHaveLength(1);
    } finally {
      await mounted.unmount();
    }
  });

  it('draws the saved-login offers of a listed request, read through the contract’s own request shape', async () => {
    const { mounted } = await host([savedRequest()]);
    try {
      expect(mounted.container.querySelector('[data-input-offer="SUDO_STUDIO_BOX"]')).not.toBeNull();
      expect(mounted.container.querySelector('[data-input-other-toggle]')).not.toBeNull();
      // No value is anywhere on the card: an offer is a handle and a label.
      expect(mounted.container.innerHTML).not.toContain(FAKE_VALUE);
    } finally {
      await mounted.unmount();
    }
  });

  it('says the app needs updating for a request whose saved offers it cannot read', async () => {
    const odd = savedRequest({
      saved: {
        offers: [{ id: 'SUDO_STUDIO_BOX', label: 'sudo', fills: 'password', matched: true, secret: FAKE_VALUE }],
      },
    });
    const { mounted } = await host([odd]);
    try {
      expect(mounted.container.textContent).toContain('needs a newer version of the app');
      expect(mounted.container.querySelector('[data-input-offer]')).toBeNull();
      expect(mounted.container.innerHTML).not.toContain(FAKE_VALUE);
    } finally {
      await mounted.unmount();
    }
  });

  it('names a request by the id the ask carries, whatever the prompt says, and by nothing else', () => {
    const request = terminalRequest();
    expect(isAskRequest(request, { ref: { kind: 'input', request: REQUEST_ID } })).toBe(true);
    expect(isAskRequest(request, { ref: { kind: 'input', request: 'e'.repeat(32) } })).toBe(false);
    expect(isAskRequest(request, { ref: { kind: 'input' } })).toBe(false);
  });

  it("names a request by the card's own id when the ask carries no request, and by nothing else", () => {
    const request = terminalRequest({ agendaItemId: 'A8' });
    expect(isAskRequest(request, { ref: { kind: 'input' }, ask: 'A8' })).toBe(true);
    expect(isAskRequest(request, { ref: { kind: 'input' }, ask: 'A9' })).toBe(false);
    // A request named outright wins: the card id never overrides a different request id.
    expect(isAskRequest(request, { ref: { kind: 'input', request: 'e'.repeat(32) }, ask: 'A8' })).toBe(false);
  });

  it('binds the request of the card it is the ask of when the list names no request id', async () => {
    const first = terminalRequest({ id: 'c'.repeat(32), agendaItemId: 'A8' });
    const second = terminalRequest({ id: 'd'.repeat(32), agendaItemId: 'A9' });
    const { mounted } = await host([first, second], { ...ask({ kind: 'input' }), ask: 'A9' });
    try {
      expect(mounted.container.querySelector(`[data-input-request="${second.id}"]`)).not.toBeNull();
      expect(mounted.container.querySelector(`[data-input-request="${first.id}"]`)).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('binds the request whose id it was given when two open requests share one prompt', async () => {
    const first = terminalRequest({ id: 'c'.repeat(32), agendaItemId: 'A8' });
    const second = terminalRequest({ id: 'd'.repeat(32), agendaItemId: 'A9' });
    const { mounted } = await host([first, second], ask({ kind: 'input', request: second.id }));
    try {
      expect(mounted.container.querySelector(`[data-input-request="${second.id}"]`)).not.toBeNull();
      expect(mounted.container.querySelector(`[data-input-request="${first.id}"]`)).toBeNull();
      expect(mounted.container.querySelectorAll('[data-input-value]')).toHaveLength(1);
    } finally {
      await mounted.unmount();
    }
  });

  it('says the request is gone for an id the ferret does not list, and binds no other with the same prompt', async () => {
    const { mounted } = await host([terminalRequest()], ask({ kind: 'input', request: 'e'.repeat(32) }));
    try {
      expect(mounted.container.textContent).toContain('This request is closed. There is nothing to fill in any more.');
      expect(mounted.container.querySelector('[data-input-request]')).toBeNull();
      expect(mounted.container.querySelector('[data-input-value]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('says the request is gone for an ask that carries no id, even when a prompt matches', async () => {
    const { mounted } = await host([terminalRequest()], ask({ kind: 'input' }));
    try {
      expect(mounted.container.textContent).toContain('This request is closed. There is nothing to fill in any more.');
      expect(mounted.container.querySelector('[data-input-value]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('says a request that is no longer listed is no longer open, and draws no field', async () => {
    const { mounted } = await host([]);
    try {
      expect(mounted.container.textContent).toContain('This request is closed. There is nothing to fill in any more.');
      expect(mounted.container.querySelector('[data-input-value]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('draws no field for a request with an extra shape on a field, and says the app needs updating', async () => {
    const odd = terminalRequest({
      fields: [{ id: 'value', label: 'Password', sensitivity: 'secret', default: FAKE_VALUE }],
    });
    const { mounted } = await host([odd]);
    try {
      expect(mounted.container.textContent).toContain('needs a newer version of the app');
      expect(mounted.container.querySelector('[data-input-value]')).toBeNull();
      expect(mounted.container.innerHTML).not.toContain(FAKE_VALUE);
    } finally {
      await mounted.unmount();
    }
  });

  it('reads a sensitivity it does not know as a secret, and draws no field for a target it does not know', async () => {
    // The contract's reader (a newer daemon's kind is the most careful one): a masked box, never a plain one.
    const odd = terminalRequest({ fields: [{ id: 'value', label: 'Password', sensitivity: 'telepathic' }] });
    const careful = await host([odd]);
    try {
      const box = careful.mounted.container.querySelector<HTMLInputElement>('[data-input-value]');
      expect(box?.type).toBe('password');
    } finally {
      await careful.mounted.unmount();
    }
    const elsewhere = pageRequest({ target: { kind: 'carrier-pigeon', key: 'coop' } });
    const { mounted } = await host([elsewhere]);
    try {
      expect(mounted.container.querySelector('[data-input-value]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('draws a paste of a secure copy with no field to type into', async () => {
    const paste = terminalRequest({
      source: { kind: 'sealed', name: 'some_copy', from: { kind: 'command', program: 'gh' } },
      target: { kind: 'secret', key: 'SOME_COPY' },
    });
    const { mounted } = await host([paste]);
    try {
      expect(mounted.container.querySelector('[data-input-paste]')).not.toBeNull();
      expect(mounted.container.querySelector('[data-input-value]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('draws nothing for a value that is not an ask, and reads nothing', async () => {
    const { mounted, calls } = await host([terminalRequest()], { not: 'an ask' });
    try {
      expect(mounted.container.querySelector('[data-input-request]')).toBeNull();
      expect(calls).toEqual([]);
    } finally {
      await mounted.unmount();
    }
  });
});
