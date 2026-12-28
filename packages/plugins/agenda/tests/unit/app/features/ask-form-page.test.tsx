/**
 * A FORM ROUND ON THE ASK'S PAGE: every field kind is answered where it is asked, nothing is required, the reply is exactly what
 * the daemon reads, one press is one send, a refusal keeps every pick, a closed page loses nothing and a rewritten round keeps only
 * the answers of the fields that stayed the same. Made-up content.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { answeredNotice } from '../../../../app/lib/answered-notice.ts';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { flushKept } from '../../../../app/hooks/use-kept.ts';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { click, mountShell, spin, tableOf, typeInto } from '../../../support/app/agenda-mount.tsx';
import { FERRET, openWithBox } from '../../../support/app/item-box.tsx';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  // "Answered …" outlives a page: the next row's page would take itself for the one a press led to, and hold touches for 500 ms.
  answeredNotice.clear();
});

const SIX = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map(label => ({ label }));
const FIELDS = [
  {
    id: 'region',
    type: 'one',
    label: 'Which region?',
    options: [{ label: 'EU', description: 'Data stays in Europe' }, { label: 'US' }],
    recommended: ['US'],
  },
  { id: 'alerts', type: 'many', label: 'Which alerts?', options: [{ label: 'Page' }, { label: 'Mail' }] },
  { id: 'restart', type: 'yesno', label: 'Restart at night?', recommended: ['Yes'] },
  { id: 'size', type: 'one', label: 'Which size?', options: SIX },
  { id: 'note', type: 'text', label: 'Anything else?' },
];
const round = (fields: unknown[] = FIELDS, etag = 'etag-1') => ({
  id: 'A9',
  etag,
  state: 'open',
  waiting: 'owner',
  topic: 'A7',
  agenda: {
    title: 'Night settings',
    topic: 'A7',
    premise: 'The night job needs your settings.',
    context: '',
    whereWeAre: 'Waiting for the form.',
    links: { tasks: [], artifacts: [] },
    rounds: [{ action: { type: 'form', fields } }],
  },
  action: { type: 'form', fields },
});

const setup = (agenda: unknown = round()) => {
  const world = askWorld();
  world.daemon.asks.A9 = full(9, { type: 'agenda', from: undefined, about: { kind: 'machine' }, raiser: 'board' });
  world.daemon.agendas.A9 = agenda;
  return tableOf(world);
};
const open = async (table: ReturnType<typeof tableOf>): Promise<HTMLElement> => {
  mounted = await mountShell(<AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />);
  return mounted.container;
};
const sent = (table: ReturnType<typeof tableOf>) =>
  table.world.daemon.asked.filter(each => each.route === 'POST /v1/agendas/:id/answer');
const field = (root: ParentNode, id: string): HTMLElement =>
  root.querySelector(`[data-form-field="${id}"]`) as HTMLElement;
/** Chooses the option a person reads as `text` inside one field: a radio or a checkbox row, or a yes/no button. */
const pick = async (root: ParentNode, id: string, text: string): Promise<void> => {
  const where = field(root, id);
  const row = [...where.querySelectorAll<HTMLElement>('label, button')].find(each => each.textContent?.includes(text));
  if (row === undefined) throw new Error(`no ${text} in ${id}`);
  const input = row.querySelector<HTMLInputElement>('input');
  await interact(() => (input ?? row).click());
  await spin();
};
const send = (root: ParentNode) => click(root, '[data-form-send]');

describe('answering a form in the app', () => {
  it('draws every field kind, marks the recommendation and picks nothing for the owner', async () => {
    const root = await open(setup());
    expect(root.querySelector('[data-agenda-form]')).not.toBeNull();
    expect(root.textContent).not.toContain('fy topic agenda answer');
    expect(field(root, 'region').querySelectorAll('input[type="radio"]')).toHaveLength(2);
    expect(field(root, 'region').textContent).toContain('Data stays in Europe');
    expect(field(root, 'region').textContent).toContain('My pick');
    expect(field(root, 'alerts').querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
    expect(field(root, 'restart').querySelectorAll('button[aria-pressed]')).toHaveLength(2);
    expect(field(root, 'restart').textContent).toContain('My pick');
    expect(field(root, 'size').querySelector('input[type="radio"]')).toBeNull();
    expect(field(root, 'note').querySelector('textarea')).not.toBeNull();
    expect(root.querySelector('[data-form-count]')?.textContent).toContain('0 of 5 answered');
    expect(root.querySelector('[data-form-hint]')?.textContent).toBe('Leave empty what you do not want to answer.');
    expect(root.querySelectorAll('[aria-pressed="true"], input:checked')).toHaveLength(0);
    // Send is off while nothing is answered.
    expect((root.querySelector('[data-form-send]') as HTMLButtonElement).disabled).toBe(true);
  });

  it('sends only what is answered: a list for pick-many, nothing for the rest, under the etag it read', async () => {
    const table = setup();
    const root = await open(table);
    await pick(root, 'region', 'EU');
    await pick(root, 'alerts', 'Page');
    await pick(root, 'alerts', 'Mail');
    await pick(root, 'restart', 'No');
    await typeInto(field(root, 'note').querySelector('textarea') as HTMLTextAreaElement, ' fine ');
    expect(root.querySelector('[data-form-count]')?.textContent).toContain('4 of 5 answered');
    await send(root);
    expect(sent(table)).toHaveLength(1);
    expect(sent(table)[0]?.body).toEqual({
      etag: 'etag-1',
      reply: { type: 'form', values: { region: 'EU', alerts: ['Page', 'Mail'], restart: 'No', note: 'fine' } },
    });
  });

  it('says "Answered." where the page goes back to, and tells a deck the same, after a sent form round', async () => {
    const table = setup();
    let left = 0;
    mounted = await mountShell(
      <AskPage
        ask="A9"
        onBack={() => {
          left += 1;
        }}
        runtime={table.runtime}
      />,
    );
    const root = mounted.container;
    await pick(root, 'restart', 'Yes');
    await send(root);
    expect(left).toBe(1);
    expect(answeredNotice.snapshot()).toMatch(/^Answered “.+”\.$/u);
  });

  it('tells a deck what was sent: a form, not a label', async () => {
    const table = setup();
    const told: unknown[] = [];
    const seam = {
      facts: () => {},
      onSending: () => true,
      onSent: (_id: string, sent?: unknown) => void told.push(sent),
      onRefused: () => {},
      onUnknown: () => {},
    };
    mounted = await mountShell(<AskPage ask="A9" deck={seam as never} onBack={() => {}} runtime={table.runtime} />);
    const root = mounted.container;
    await pick(root, 'restart', 'Yes');
    await send(root);
    expect(told).toEqual([{ sent: 'form' }]);
  });

  it('lets any field stay empty: one answer is enough and goes at once', async () => {
    const table = setup();
    const root = await open(table);
    await pick(root, 'restart', 'Yes');
    await send(root);
    expect(sent(table)[0]?.body).toEqual({ etag: 'etag-1', reply: { type: 'form', values: { restart: 'Yes' } } });
  });

  it('takes a pick back with the same press or Clear', async () => {
    const root = await open(setup());
    await pick(root, 'restart', 'Yes');
    await pick(root, 'restart', 'Yes');
    expect(root.querySelector('[data-form-count]')?.textContent).toContain('0 of 5');
    await pick(root, 'region', 'US');
    await click(root, '[data-form-field="region"] [data-form-clear]');
    expect(root.querySelector('[data-form-count]')?.textContent).toContain('0 of 5');
  });

  it('a double press is one send', async () => {
    const table = setup();
    const root = await open(table);
    await pick(root, 'restart', 'Yes');
    const button = root.querySelector('[data-form-send]') as HTMLButtonElement;
    button.click();
    button.click();
    await spin();
    expect(sent(table)).toHaveLength(1);
  });

  it('a refusal shows the machine’s sentence and keeps every pick', async () => {
    const table = setup();
    table.world.daemon.answer = { status: 409, code: 'invalid', message: 'field region is one of: EU, US' };
    const root = await open(table);
    await pick(root, 'region', 'EU');
    await pick(root, 'restart', 'No');
    await send(root);
    expect(root.textContent).toContain('field region is one of: EU, US');
    expect(root.querySelector('[data-form-count]')?.textContent).toContain('2 of 5 answered');
    expect((field(root, 'region').querySelector('input:checked') as HTMLInputElement | null)?.checked).toBe(true);
    expect((root.querySelector('[data-form-send]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('closing the page loses nothing', async () => {
    const table = setup();
    let root = await open(table);
    await pick(root, 'region', 'EU');
    await typeInto(field(root, 'note').querySelector('textarea') as HTMLTextAreaElement, 'kept words');
    await mounted?.unmount();
    root = await open(table);
    expect(root.querySelector('[data-form-count]')?.textContent).toContain('2 of 5 answered');
    expect((field(root, 'note').querySelector('textarea') as HTMLTextAreaElement).value).toBe('kept words');
    expect(root.querySelector('[data-form-changed]')).toBeNull();
  });

  it('a rewritten round keeps only the answers of fields that stayed the same and says so once', async () => {
    const table = setup();
    let root = await open(table);
    await pick(root, 'region', 'EU');
    await pick(root, 'restart', 'Yes');
    await mounted?.unmount();
    const changed = FIELDS.map(each =>
      each.id === 'restart' ? { id: 'restart', type: 'text', label: 'Restart how?' } : each,
    );
    table.world.daemon.agendas.A9 = round(changed, 'etag-2');
    root = await open(table);
    expect(root.querySelector('[data-form-changed]')?.textContent).toContain('The form changed');
    expect(root.querySelector('[data-form-count]')?.textContent).toContain('1 of 5 answered');
    await mounted?.unmount();
    root = await open(table);
    expect(root.querySelector('[data-form-changed]')).toBeNull();
  });

  describe('what was typed for a reworded question is never erased (it waits beside the form under the OLD question)', () => {
    const rewordRestart = FIELDS.map(each =>
      each.id === 'restart' ? { id: 'restart', type: 'yesno', label: 'Keep it running?' } : each,
    );
    const reload = async (table: ReturnType<typeof tableOf>): Promise<HTMLElement> => {
      flushKept();
      await mounted?.unmount();
      return open(tableOf(table.world));
    };

    it('a reworded question: his Yes stays under the OLD wording, is not filled in, survives a reload, and Remove takes it for good', async () => {
      const table = setup();
      let root = await open(table);
      await pick(root, 'region', 'EU');
      await pick(root, 'restart', 'Yes');
      flushKept();
      await mounted?.unmount();
      table.world.daemon.agendas.A9 = round(rewordRestart, 'etag-2');
      root = await open(table);
      const left = field(root, 'restart').querySelector('[data-left-words]');
      expect(left?.textContent).toContain('You had typed for the old question:');
      expect(left?.textContent).toContain('Restart at night?');
      expect(left?.textContent).toContain('Yes');
      expect(field(root, 'restart').querySelectorAll('[aria-pressed="true"]')).toHaveLength(0);
      expect(root.querySelector('[data-form-count]')?.textContent).toContain('1 of 5 answered');
      expect(root.querySelector('[data-form-changed]')?.textContent).toContain(
        'What you had typed for the others is shown below.',
      );
      // After a reload the words are still there (they were written beside the draft).
      root = await reload(table);
      expect(field(root, 'restart').querySelector('[data-left-words]')?.textContent).toContain('Restart at night?');
      // Remove: gone now and after a reload.
      await click(root, '[data-left-remove]');
      await spin();
      expect(root.querySelector('[data-left-words]')).toBeNull();
      root = await reload(table);
      expect(root.querySelector('[data-left-words]')).toBeNull();
    });

    it('a field that is gone altogether leaves its words once, at the end of the form', async () => {
      const table = setup();
      let root = await open(table);
      await typeInto(field(root, 'note').querySelector('textarea') as HTMLTextAreaElement, 'A word for the ferret');
      flushKept();
      await mounted?.unmount();
      table.world.daemon.agendas.A9 = round(
        FIELDS.filter(each => each.id !== 'note'),
        'etag-2',
      );
      root = await open(table);
      const blocks = root.querySelectorAll('[data-left-words]');
      expect(blocks).toHaveLength(1);
      expect(blocks[0]?.closest('[data-form-field]')).toBeNull();
      expect(blocks[0]?.textContent).toContain('Anything else?');
      expect(blocks[0]?.textContent).toContain('A word for the ferret');
    });

    it('reworded twice: both stay, newest first', async () => {
      const table = setup();
      let root = await open(table);
      await pick(root, 'restart', 'Yes');
      flushKept();
      await mounted?.unmount();
      table.world.daemon.agendas.A9 = round(rewordRestart, 'etag-2');
      root = await open(table);
      await pick(root, 'restart', 'No');
      flushKept();
      await mounted?.unmount();
      const again = FIELDS.map(each =>
        each.id === 'restart' ? { id: 'restart', type: 'yesno', label: 'Run all night?' } : each,
      );
      table.world.daemon.agendas.A9 = round(again, 'etag-3');
      root = await open(table);
      const texts = [...root.querySelectorAll('[data-left-words]')].map(each => each.textContent ?? '');
      expect(texts).toHaveLength(2);
      expect(texts[0]).toContain('Keep it running?');
      expect(texts[0]).toContain('No');
      expect(texts[1]).toContain('Restart at night?');
      expect(texts[1]).toContain('Yes');
    });

    it('a NEW ROUND with the same questions holds what was half answered for the round before, marked, and no box quotes it', async () => {
      const table = setup();
      let root = await open(table);
      await pick(root, 'region', 'EU');
      flushKept();
      await mounted?.unmount();
      const next = round(FIELDS, 'etag-2');
      next.agenda.rounds = [next.agenda.rounds[0], next.agenda.rounds[0]] as never;
      table.world.daemon.agendas.A9 = next;
      root = await open(table);
      expect(root.textContent).not.toContain('You had typed for');
      expect(root.querySelector('[data-form-count]')?.textContent).toContain('1 of 5 answered');
      expect(field(root, 'region').querySelector('[data-from-before]')?.textContent).toBe('from before');
      // Touched now: it is his answer of this round.
      await pick(root, 'region', 'US');
      expect(root.querySelector('[data-from-before]')).toBeNull();
      root = await reload(table);
      expect(root.querySelector('[data-form-count]')?.textContent).toContain('1 of 5 answered');
      expect(root.querySelector('[data-from-before]')).toBeNull();
    });
  });

  it('a next round of the same shape opens blank: the last round picks never carry over', async () => {
    const table = setup();
    let root = await open(table);
    await pick(root, 'region', 'EU');
    await pick(root, 'restart', 'Yes');
    await send(root);
    expect(sent(table)).toHaveLength(1);
    await mounted?.unmount();
    // The raiser adds a second round with the very same fields: a new question, however alike.
    const next = round(FIELDS, 'etag-2');
    next.agenda.rounds = [next.agenda.rounds[0], next.agenda.rounds[0]] as never;
    table.world.daemon.agendas.A9 = next;
    root = await open(table);
    expect(root.querySelector('[data-form-count]')?.textContent).toContain('0 of 5 answered');
    expect(root.querySelector('[data-form-hint]')?.textContent).toBe('Leave empty what you do not want to answer.');
    expect(root.querySelectorAll('[aria-pressed="true"], input:checked')).toHaveLength(0);
    expect(root.querySelector('[data-form-changed]')).toBeNull();
  });

  it('opens a form whose pick-many field is named constructor, empty, and answers it', async () => {
    const odd = [
      { id: 'constructor', type: 'many', label: 'Which?', options: [{ label: 'A' }, { label: 'B' }] },
      { id: 'tostring', type: 'text', label: 'Why?' },
    ];
    const table = setup(round(odd));
    const root = await open(table);
    expect(field(root, 'constructor').querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
    await pick(root, 'constructor', 'B');
    await send(root);
    expect(sent(table)[0]?.body).toEqual({ etag: 'etag-1', reply: { type: 'form', values: { constructor: ['B'] } } });
  });

  it('leaves words in the message box alone and says they did not travel', async () => {
    // A form a part of the program raised about a ferret: that ferret's message box stands under it, and only the form is its answer.
    const table = tableOf(askWorld());
    const about = { from: FERRET, type: 'agenda', raisedBy: 'daemon', raiser: 'board' } as const;
    table.world.daemon.asks.A1 = full(1, about);
    table.world.daemon.agendas.A1 = { ...round(), id: 'A1' };
    const page = await openWithBox(table);
    mounted = page.mounted;
    try {
      const { root, box } = page;
      expect(root.querySelector('[data-ask-reply] [data-stand-in-composer]')).not.toBeNull();
      await pick(root, 'restart', 'Yes');
      expect(root.querySelector('[data-form-words]')).toBeNull();
      await page.type('a note for the ferret');
      expect(root.querySelector('[data-form-words]')?.textContent).toContain('They stay there.');
      await send(root);
      expect(sent(table).map(each => each.body)).toEqual([
        { etag: 'etag-1', reply: { type: 'form', values: { restart: 'Yes' } } },
      ]);
      expect(box.draft).toBe('a note for the ferret');
    } finally {
      page.release();
    }
  });
});
