/**
 * The owner's card of many secrets (docs/input-requests.md, "Typed secrets and ordinary rows on one card"): one box per
 * secret row, an amber "Replaces" with its own tick, an ordinary row tagged "The ferret reads this answer", one press that
 * sends only the rows that were filled, and a half-done card that locks the saved rows. Every value is an obvious made-up one.
 */
import { describe, expect, it } from 'bun:test';
import { InputCard } from '../../../app/features/input/input-card.tsx';
import { SET_PROMISE, READS_TAG } from '../../../app/features/input/secret-set-card.tsx';
import { pasteRoute, titleWords } from '../../../app/lib/input-card.ts';
import { InputRequestSchema, unpadInputValue } from '../../../contract/index.ts';
import { click, settle, typeInto } from '../../support/app/dom-form.ts';
import { interact, mount, must } from '../../support/app/dom.ts';
import { recordingClient, REQUEST_ID, terminalRequest } from '../../support/app/input-fixtures.ts';

const NOW = Date.parse('2026-11-10T00:00:00.000Z');
const ALPHA = 'made-up-alpha-0001';
const BRAVO = 'made-up-bravo-0002';

const ROWS = [
  { id: 'a', kind: 'secret', name: 'DEMO_ALPHA', why: 'the demo alpha service' },
  { id: 'b', kind: 'secret', name: 'DEMO_BRAVO', scope: 'machine', why: 'already stored, to replace' },
  { id: 'c', kind: 'secret', name: 'DEMO_CHARLIE', why: 'left empty on purpose' },
  { id: 'region', kind: 'one', label: 'Which region?', options: ['EU', 'US'] },
  { id: 'note', kind: 'text', label: 'Anything else?' },
];

function setRequest(patch: Record<string, unknown> = {}) {
  return InputRequestSchema.parse({
    ...terminalRequest(),
    target: { kind: 'secrets', key: 'set', rows: ROWS },
    prompt: 'I need these to run the demo',
    fields: ROWS.map(row => ({
      id: row.id,
      label: 'name' in row ? row.name : row.label,
      sensitivity: row.kind === 'secret' ? 'secret' : 'plain',
    })),
    observed: {
      kind: 'secrets',
      rows: [
        { id: 'a', name: 'DEMO_ALPHA', exists: false, scope: 'project', scopeId: 'demo' },
        { id: 'b', name: 'DEMO_BRAVO', exists: true },
        { id: 'c', name: 'DEMO_CHARLIE', exists: false },
      ],
    },
    ...patch,
  });
}

const q = <T extends Element>(root: ParentNode, selector: string): T => must(root.querySelector<T>(selector), selector);

async function card(request = setRequest(), answer?: () => unknown) {
  const rig = recordingClient(async route => {
    if (route.endsWith('/deliver'))
      return (
        answer?.() ?? {
          id: REQUEST_ID,
          deliveryId: '123e4567-e89b-42d3-a456-426614174000',
          state: 'delivered',
          submitted: false,
        }
      );
    return {};
  });
  const done: string[] = [];
  const refreshed: string[] = [];
  const taken: string[] = [];
  const mounted = await mount(
    <InputCard
      client={rig.client}
      embedded
      now={NOW}
      onDone={() => done.push('done')}
      onRefresh={() => refreshed.push('refresh')}
      onTaken={() => taken.push('taken')}
      request={request}
    />,
  );
  await settle();
  return { ...rig, mounted, done, refreshed, taken };
}

describe('the card of many secrets', () => {
  it('should draw one row per secret, the fixed true line, and an ordinary row tagged as read by the ferret', async () => {
    const { mounted } = await card();
    const root = mounted.container;

    // The ferret's own sentence about the whole ask stands at the top, as plain text and marked as its words.
    const says = q<HTMLElement>(root, '[data-input-agent-says]');
    expect(says.textContent).toBe('The ferret says: “I need these to run the demo”');
    expect(says.children).toHaveLength(0);
    expect(
      says.compareDocumentPosition(q(root, '[data-input-set-promise]')) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(root.querySelector('[data-input-set-promise]')?.textContent).toBe(SET_PROMISE);
    expect(SET_PROMISE).toContain('can use it in commands');
    expect(root.querySelectorAll('[data-input-row-kind="secret"]').length).toBe(3);
    expect(root.querySelectorAll('input[type="password"]').length).toBe(3);
    expect(root.querySelectorAll('[data-input-row-kind="ordinary"]').length).toBe(2);
    for (const tag of root.querySelectorAll('[data-input-row-reads]')) expect(tag.textContent).toBe(READS_TAG);
    // The ordinary rows have no secret box and the secret rows are never tagged as read.
    expect(q(root, '[data-input-row="region"]').querySelector('input[type="password"]')).toBeNull();
    expect(q(root, '[data-input-row="a"]').querySelector('[data-input-row-reads]')).toBeNull();
  });

  it('should help a plain text row that asks for a password, as a help and not as protection', async () => {
    const rows = [
      ...ROWS.filter(row => row.kind === 'secret'),
      { id: 'pw', kind: 'text', label: 'Your password for the demo site' },
    ];
    const request = setRequest({ target: { kind: 'secrets', key: 'set', rows } });
    const { mounted } = await card(request);
    const root = mounted.container;

    expect(q(root, '[data-input-row="pw"] [data-input-row-help]').textContent).toContain(
      'A password belongs in a secret row',
    );
    expect(root.querySelector('[data-input-row="note"]')).toBeNull();
    expect(root.querySelectorAll('[data-input-row-help]').length).toBe(1);
  });

  it('should flag the row that replaces, with its own tick off by default, and the scope in words', async () => {
    const { mounted } = await card();
    const root = mounted.container;

    expect(q(root, '[data-input-row="b"] [data-input-row-replaces]').textContent).toContain('Replaces');
    expect(q<HTMLInputElement>(root, '[data-input-row-tick="b"]').checked).toBe(false);
    expect(root.querySelector('[data-input-row="a"] [data-input-row-new]')).not.toBeNull();
    expect(q(root, '[data-input-row="b"]').textContent).toContain('Every ferret on this computer can use it');
    expect(q(root, '[data-input-row="a"]').textContent).toContain('Ferrets of this project can use it');
  });

  it('should send only the rows that were filled, the tick of the replacing row, and never a value in the markup', async () => {
    const { mounted, calls, done } = await card();
    const root = mounted.container;

    await typeInto(q(root, '[data-input-field="a"]'), ALPHA);
    await typeInto(q(root, '[data-input-field="b"]'), BRAVO);
    await click(q(root, '[data-input-row-tick="b"]'));
    expect(root.innerHTML).not.toContain(ALPHA);
    expect(root.innerHTML).not.toContain(BRAVO);
    await click(q(root, '[data-input-row="region"] [role="radio"]'));
    await click(q(root, '[data-input-send]'));
    await settle();

    const deliver = calls.find(call => call.route.endsWith('/deliver'));
    const body = (deliver?.init as { body?: { fields?: { field: string; padded: string }[]; replace?: string[] } })
      ?.body;
    expect(body?.fields?.map(field => field.field).sort()).toEqual(['a', 'b', 'region']);
    expect(body?.replace).toEqual(['b']);
    // A press that saves what was typed never carries the field that ends the card.
    expect((body as { finish?: boolean } | undefined)?.finish).toBeUndefined();
    expect(unpadInputValue(body?.fields?.find(field => field.field === 'a')?.padded ?? '')).toBe(ALPHA);
    expect(JSON.stringify(deliver)).not.toContain('DEMO_CHARLIE');
    expect(done).toEqual(['done']);
    // The boxes were emptied the moment Send was pressed.
    expect(q<HTMLInputElement>(root, '[data-input-field="a"]').value).toBe('');
  });

  it('should lock a saved row and say why a refused one was not saved, after a half-done press', async () => {
    const half = setRequest({
      results: [
        { id: 'a', status: 'saved' },
        {
          id: 'b',
          status: 'refused',
          sentence: 'A value with this name exists and "Replace it" was not ticked, so nothing was saved for it.',
        },
      ],
    });
    const { mounted } = await card(half);
    const root = mounted.container;

    expect(root.querySelector('[data-input-row="a"] input[type="password"]')).toBeNull();
    expect(q(root, '[data-input-row="a"] [data-input-row-status]').textContent).toBe('Saved.');
    expect(q(root, '[data-input-row="b"] [data-input-row-status]').textContent).toContain('Not saved');
    expect(root.querySelector('[data-input-row="b"] input[type="password"]')).not.toBeNull();
  });

  it('should say above the button that a row was not saved, name it and not a value, and keep Save off until it is typed again', async () => {
    const half = setRequest({
      results: [
        { id: 'a', status: 'saved' },
        { id: 'b', status: 'refused', sentence: 'A value with this name exists and "Replace it" was not ticked.' },
      ],
    });
    const { mounted } = await card(half);
    const root = mounted.container;

    const line = q(root, '[data-input-failure]');
    expect(line.getAttribute('role')).toBe('alert');
    expect(line.textContent).toBe('1 saved. DEMO_BRAVO was not saved: tick Replace and type it again.');
    expect(q(root, '[data-input-finish]').textContent).toBe('Finish without the other 2');
    expect(q<HTMLButtonElement>(root, '[data-input-send]').disabled).toBe(true);
    // Typing it again makes Save ready, and the line stays until the answer.
    await typeInto(q(root, '[data-input-field="b"]'), BRAVO);
    expect(q(root, '[data-input-send]').textContent).toBe('Save 1');
    expect(root.querySelector('[data-input-failure]')).not.toBeNull();
    expect(root.innerHTML).not.toContain(BRAVO);
  });

  it('should name several unsaved rows, say nothing when none was refused, and nothing once every row is written', async () => {
    const two = await card(
      setRequest({
        results: [
          { id: 'b', status: 'refused', sentence: 'exists' },
          { id: 'c', status: 'refused', sentence: 'the store said no' },
        ],
      }),
    );
    expect(q(two.mounted.container, '[data-input-failure]').textContent).toBe(
      'DEMO_BRAVO and DEMO_CHARLIE were not saved: type them again, ticking Replace where it shows.',
    );
    expect(q(two.mounted.container, '[data-input-finish]').textContent).toBe('Finish without any');

    const clean = await card(setRequest({ results: [{ id: 'a', status: 'saved' }] }));
    expect(clean.mounted.container.querySelector('[data-input-failure]')).toBeNull();

    const written = await card(
      setRequest({
        results: [
          { id: 'a', status: 'saved' },
          { id: 'b', status: 'replaced' },
        ],
      }),
    );
    expect(written.mounted.container.querySelector('[data-input-failure]')).toBeNull();
  });

  it('should offer a press of its own to finish without the empty rows, carrying the field, and save the typed rows with it', async () => {
    const { mounted, calls } = await card();
    const root = mounted.container;

    await typeInto(q(root, '[data-input-field="a"]'), ALPHA);
    expect(q(root, '[data-input-send]').textContent).toBe('Save 1');
    expect(q(root, '[data-input-finish]').textContent).toBe('Finish without the other 2');
    await click(q(root, '[data-input-finish]'));
    await settle();

    const deliver = calls.find(call => call.route.endsWith('/deliver'));
    const body = (deliver?.init as { body?: { fields?: { field: string }[]; finish?: boolean } })?.body;
    expect(body?.finish).toBe(true);
    expect(body?.fields?.map(field => field.field)).toEqual(['a']);
    expect(JSON.stringify(deliver)).not.toContain('DEMO_CHARLIE');
  });

  it('should keep Save as Save and offer the finishing press as its own button when nothing is typed after a row was saved', async () => {
    const half = setRequest({ results: [{ id: 'a', status: 'saved' }] });
    const { mounted, calls } = await card(half);
    const root = mounted.container;

    expect(q(root, '[data-input-send]').textContent).toBe('Save');
    expect(q<HTMLButtonElement>(root, '[data-input-send]').disabled).toBe(true);
    expect(q(root, '[data-input-finish]').textContent).toBe('Finish without the other 2');
    await click(q(root, '[data-input-finish]'));
    await settle();

    const deliver = calls.find(call => call.route.endsWith('/deliver'));
    const body = (deliver?.init as { body?: { fields?: unknown[]; finish?: boolean } })?.body;
    expect(body?.finish).toBe(true);
    expect(body?.fields).toBeUndefined();
  });

  it('should leave the card open after two quick presses of Save: Save is off once nothing is typed and never carries finish', async () => {
    const { mounted, calls } = await card();
    const root = mounted.container;

    await typeInto(q(root, '[data-input-field="a"]'), ALPHA);
    await click(q(root, '[data-input-send]'));
    await click(q(root, '[data-input-send]'));
    await settle();

    const delivers = calls.filter(call => call.route.endsWith('/deliver'));
    expect(delivers.length).toBe(1);
    expect((delivers[0]?.init as { body?: { finish?: boolean } })?.body?.finish).toBeUndefined();
  });

  it('should say, in one line and with no name or value, that the boxes were emptied when the page was left, until something is typed again', async () => {
    const { mounted } = await card();
    const root = mounted.container;
    const original = Object.getOwnPropertyDescriptor(document, 'visibilityState');

    await typeInto(q(root, '[data-input-field="a"]'), ALPHA);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    await interact(() => document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    try {
      expect(q<HTMLInputElement>(root, '[data-input-field="a"]').value).toBe('');
      const line = q(root, '[data-input-failure]');
      expect(line.textContent).toBe('Emptied because you left this page. Save each one before you go for the next.');
      expect(line.getAttribute('role')).toBe('alert');
      expect(line.textContent).not.toContain('DEMO_ALPHA');
      expect(root.querySelectorAll('[data-input-failure]').length).toBe(1);
      await typeInto(q(root, '[data-input-field="a"]'), ALPHA);
      expect(root.querySelector('[data-input-failure]')).toBeNull();
    } finally {
      if (original === undefined) Reflect.deleteProperty(document, 'visibilityState');
      else Object.defineProperty(document, 'visibilityState', original);
    }
  });

  it('should keep one line at a time above the button, the refusal first, and say nothing of emptied boxes when nothing was typed', async () => {
    const half = setRequest({
      results: [
        { id: 'a', status: 'saved' },
        { id: 'b', status: 'refused', sentence: 'A value with this name exists and "Replace it" was not ticked.' },
      ],
    });
    const { mounted } = await card(half);
    const root = mounted.container;
    const original = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    await interact(() => document.dispatchEvent(new Event('visibilitychange')));
    await settle();
    try {
      expect(root.querySelectorAll('[data-input-failure]').length).toBe(1);
      expect(q(root, '[data-input-failure]').textContent).toContain('DEMO_BRAVO was not saved');
    } finally {
      if (original === undefined) Reflect.deleteProperty(document, 'visibilityState');
      else Object.defineProperty(document, 'visibilityState', original);
    }
  });

  it('should title the request by how many secrets it asks for, and name the store when a paste looks at the secret store', () => {
    expect(titleWords(setRequest(), 'Hadi')).toBe('^A7 · Hadi needs secrets');
    const one = setRequest({ target: { kind: 'secrets', key: 'set', rows: ROWS.slice(0, 1) } });
    expect(titleWords(one, 'Hadi')).toBe('^A7 · Hadi needs a secret');
    const pasted = { ...setRequest(), source: { kind: 'sealed', name: 'vercel', from: { kind: 'clipboard' } } };
    expect(pasteRoute(pasted as unknown as Parameters<typeof pasteRoute>[0])?.to).toBe('the secret store');
  });

  it('should keep the same press id after a lost answer, and take a new one after the daemon refused', async () => {
    const lost = Object.assign(new Error('the carrier closed'), { status: 0, code: 'carrier_closed', carrier: true });
    const refused = Object.assign(new Error('refused'), { status: 403, code: 'forbidden' });
    const failures = [lost, refused];
    const ids: string[] = [];
    const rig = recordingClient(async (route, init) => {
      if (!route.endsWith('/deliver')) return {};
      ids.push((init as { body?: { deliveryId?: string } } | undefined)?.body?.deliveryId ?? '');
      throw failures[ids.length - 1] ?? refused;
    });
    const mounted = await mount(
      <InputCard client={rig.client} embedded now={NOW} onDone={() => undefined} request={setRequest()} />,
    );
    await settle();
    const root = mounted.container;

    for (let press = 0; press < 3; press += 1) {
      await typeInto(q(root, '[data-input-field="a"]'), ALPHA);
      await click(q(root, '[data-input-send]'));
      await settle();
      // Whatever the way it failed, the box is empty and the value is nowhere in the page.
      expect(q<HTMLInputElement>(root, '[data-input-field="a"]').value).toBe('');
      expect(root.innerHTML).not.toContain(ALPHA);
    }

    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[1]);
  });

  it('should keep the card open and ask the host to read it again when the daemon says some rows are not saved', async () => {
    const { mounted, refreshed, done } = await card(setRequest(), () => ({
      id: REQUEST_ID,
      deliveryId: '123e4567-e89b-42d3-a456-426614174000',
      state: 'pending',
      submitted: false,
      results: [{ id: 'a', status: 'saved' }],
    }));
    const root = mounted.container;

    await typeInto(q(root, '[data-input-field="a"]'), ALPHA);
    await click(q(root, '[data-input-send]'));
    await settle();

    expect(done).toEqual([]);
    expect(refreshed.length).toBeGreaterThan(0);
  });

  it('should say the machine took his press once it took a Send or a Dismiss, and never for a refused one or a row still not saved', async () => {
    const sent = await card();
    await typeInto(q(sent.mounted.container, '[data-input-field="a"]'), ALPHA);
    await click(q(sent.mounted.container, '[data-input-send]'));
    await settle();
    expect(sent.taken).toEqual(['taken']);

    const dismissed = await card();
    await click(q(dismissed.mounted.container, '[data-input-cancel]'));
    await settle();
    expect(dismissed.taken).toEqual(['taken']);

    const refused = await card(setRequest(), () => {
      throw new Error('The machine did not take it.');
    });
    await typeInto(q(refused.mounted.container, '[data-input-field="a"]'), ALPHA);
    await click(q(refused.mounted.container, '[data-input-send]'));
    await settle();
    expect(refused.taken).toEqual([]);
  });
});
