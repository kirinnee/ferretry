import { NeedsBoard, useNeedsTotal } from '@ferretry/app';
import { ensureDom, interact, mount } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { describe, expect, it } from 'bun:test';
import { createWardenNeedsPanel } from '../../../app/views/warden-home.tsx';
import { withOffer, WARDEN_OFFER_TITLE } from '../../../app/views/warden-offer.tsx';
import { writeSetupAnswer } from '../../../app/lib/setup-answer.ts';
import { wardenConfig, wardenStatus } from '../../support/app/warden.ts';

ensureDom();

type Record = 'none' | 'saved' | 'skipped' | 'declined';
const settle = async (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 20)));

/** One machine: its status, and the one small record a person's answer leaves (kept as the daemon keeps it: across a remount). */
const machine = (start: Record | 'broken', settings: Parameters<typeof wardenConfig>[0] = {}) => {
  let answer: Record | 'broken' = start;
  const client = {
    call: async (route: string, options?: { readonly body?: { readonly answer?: Record } }) => {
      if (route === 'GET /v1/warden/status') return wardenStatus({ lastSweepAt: new Date().toISOString() });
      if (route === 'GET /v1/warden/config')
        return { config: wardenConfig({ accounts: [], ...settings }), accounts: [], warnings: [], jevKey: 'named' };
      if (route === 'GET /v1/warden/setup-answer') {
        if (answer === 'broken') throw new Error('could not read');
        return { answer };
      }
      if (route === 'PUT /v1/warden/setup-answer') {
        answer = options?.body?.answer ?? 'none';
        return { answer };
      }
      throw new Error(`unexpected ${route}`);
    },
  } as unknown as PluginClient;
  return { client, answer: () => answer };
};

function Count() {
  const { count, reading } = useNeedsTotal();
  return <p data-count>{`${reading ? 'reading' : String(count)}`}</p>;
}

const draw = async (client: PluginClient) => {
  const Needs = createWardenNeedsPanel(client);
  return mount(
    <NeedsBoard>
      <Count />
      <Needs />
    </NeedsBoard>,
  );
};
const count = (view: Awaited<ReturnType<typeof mount>>): string | null | undefined =>
  view.container.querySelector('[data-count]')?.textContent;

describe('the one quiet offer on the first page', () => {
  it('shows one line, counted once, while no person has answered (an older machine, or a default-written file)', async () => {
    const { client } = machine('none');
    const view = await draw(client);
    try {
      await settle();
      expect(view.container.textContent).toContain(WARDEN_OFFER_TITLE);
      expect(view.container.querySelectorAll('.fy-need')).toHaveLength(1);
      expect(count(view)).toBe('1');
    } finally {
      await view.unmount();
    }
  });

  for (const [why, settings] of [
    ['Jev is already on (it costs money, and the line says "free")', { layers: { jev: true, llm: false } }],
    ['the LLM Warden is already on', { layers: { jev: true, llm: true } }],
    ['the Warden is switched off', { enabled: false }],
  ] as const)
    it(`offers nothing where ${why}`, async () => {
      const view = await draw(machine('none', settings).client);
      try {
        await settle();
        expect(view.container.textContent).not.toContain(WARDEN_OFFER_TITLE);
        expect(count(view)).toBe('0');
      } finally {
        await view.unmount();
      }
    });

  it('shows nothing when the settings cannot be read', async () => {
    const base = machine('none').client;
    const view = await draw({
      call: async (route: string, options?: unknown) => {
        if (route === 'GET /v1/warden/config') throw new Error('could not read');
        return (base.call as (route: string, options?: unknown) => Promise<unknown>)(route, options);
      },
    } as unknown as PluginClient);
    try {
      await settle();
      expect(view.container.textContent).not.toContain(WARDEN_OFFER_TITLE);
    } finally {
      await view.unmount();
    }
  });

  it('is not an all-clear while the record is still being read', async () => {
    const view = await draw({
      call: async (route: string) =>
        route === 'GET /v1/warden/status'
          ? wardenStatus({ lastSweepAt: new Date().toISOString() })
          : new Promise(() => undefined),
    } as unknown as PluginClient);
    try {
      await settle();
      expect(count(view)).toBe('reading');
    } finally {
      await view.unmount();
    }
  });

  for (const answered of ['saved', 'skipped', 'declined'] as const)
    it(`never shows after "${answered}", on this page or any later one`, async () => {
      const { client } = machine(answered);
      for (let visit = 0; visit < 2; visit += 1) {
        const view = await draw(client);
        try {
          await settle();
          expect(view.container.textContent).not.toContain(WARDEN_OFFER_TITLE);
          expect(count(view)).toBe('0');
        } finally {
          await view.unmount();
        }
      }
    });

  it('No is remembered: once declined, the next visit draws nothing', async () => {
    const { client, answer } = machine('none');
    const first = await draw(client);
    try {
      await settle();
      expect(first.container.textContent).toContain(WARDEN_OFFER_TITLE);
    } finally {
      await first.unmount();
    }
    await writeSetupAnswer(client, 'declined');
    expect(answer()).toBe('declined');
    const second = await draw(client);
    try {
      await settle();
      expect(second.container.textContent).not.toContain(WARDEN_OFFER_TITLE);
      expect(count(second)).toBe('0');
    } finally {
      await second.unmount();
    }
  });

  it('shows nothing when the record cannot be read: never a loop of offers', async () => {
    const view = await draw(machine('broken').client);
    try {
      await settle();
      expect(view.container.textContent).not.toContain(WARDEN_OFFER_TITLE);
      expect(count(view)).toBe('0');
    } finally {
      await view.unmount();
    }
  });
});

describe('withOffer', () => {
  it('adds the offer’s own line to what the page is told, and never turns a reading into a number', () => {
    expect(withOffer(0, 'shown')).toBe(1);
    expect(withOffer({ failed: 'ferret checks', drawn: 2 }, 'shown')).toEqual({ failed: 'ferret checks', drawn: 3 });
    expect(withOffer(0, 'none')).toBe(0);
    expect(withOffer(undefined, 'shown')).toBeUndefined();
    expect(withOffer(undefined, 'reading')).toBeUndefined();
    expect(withOffer(2, 'reading')).toEqual({ reading: true, drawn: 2 });
    expect(withOffer({ failed: 'x' }, 'reading')).toEqual({ failed: 'x', reading: true });
  });
});
