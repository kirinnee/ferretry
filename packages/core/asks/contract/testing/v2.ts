/**
 * The AsksApi v2 conformance suite and a stub store that passes it (PLAN §9 W0b: "v2 types compile against a stub
 * store"). A1's sqlite store and the train's bridge run the SAME suite; a consumer's tests use the stub.
 */
import { describe, expect, test } from 'bun:test';
import {
  type AnswerInput,
  type AskChild,
  type AskChildQuery,
  AskConflictError,
  type AskFindQuery,
  type AskFull,
  type AskId,
  type AskMessage,
  AskNotFoundError,
  AskQueryError,
  type AskRef,
  type AskRow,
  type AskTab,
  type AskVersion,
  type AsksApiV2,
  type CloseInput,
  digestOf,
  findRows,
  fitRow,
  InMemoryReceipts,
  type Page,
  type RaiseInput,
  RaiseInputSchema,
  type RaiseMeta,
  RaiseMetaSchema,
  type RequestMeta,
  RequestMetaSchema,
  type SnoozeInput,
  askRefText,
} from '../v2/index.ts';

const NOW = '2026-12-08T12:00:00.000Z';

/** An in-memory AsksApiV2 over the shared pure Find. The reference for the conformance suite; lost on restart. */
export class StubAsksV2 implements AsksApiV2 {
  readonly #asks = new Map<string, AskFull>();
  readonly #raiseKeys = new Map<string, AskRef>();
  readonly #receipts = new InMemoryReceipts<AskRef | undefined>();
  readonly #caller: string;
  #seq = 0;
  #version = 0;
  #clock = 0;

  constructor(caller = 'stub') {
    this.#caller = caller;
  }

  /** Time advances one second per write, so `at` orders asks the way a real clock would. */
  #at(): string {
    this.#clock += 1;
    return new Date(Date.parse(NOW) + this.#clock * 1_000).toISOString();
  }

  async raise(input: RaiseInput, meta: RaiseMeta): Promise<AskRef> {
    const parsed = RaiseInputSchema.parse(input);
    const { requestId, raiseKey, by = this.#caller } = RaiseMetaSchema.parse(meta);
    const ref = await this.#receipts.once(by, requestId, digestOf('raise', [parsed, raiseKey ?? null]), async () => {
      const known = raiseKey === undefined ? undefined : this.#raiseKeys.get(raiseKey);
      if (known !== undefined) return known;
      this.#seq += 1;
      this.#version += 1;
      const id = `A${this.#seq}` as AskId;
      const at = this.#at();
      this.#asks.set(id, {
        id,
        ref: askRefText(id),
        type: parsed.kind,
        state: 'open',
        title: parsed.title,
        urgency: parsed.urgency,
        waiting: 'owner',
        about: parsed.about,
        ...(parsed.from === undefined ? {} : { from: parsed.from }),
        raisedBy: parsed.raisedBy,
        at,
        summary: parsed.why.slice(0, 160),
        why: parsed.why,
        ...(parsed.recommendation === undefined ? {} : { recommendation: parsed.recommendation }),
        ...(parsed.context === undefined ? {} : { context: parsed.context }),
        version: 1,
        ...(raiseKey === undefined ? {} : { raiseKey }),
      });
      if (raiseKey !== undefined) this.#raiseKeys.set(raiseKey, id);
      return id;
    });
    return ref as AskRef;
  }

  async #change(
    ref: AskRef,
    verb: string,
    payload: unknown,
    meta: RequestMeta,
    patch: Partial<AskFull>,
  ): Promise<void> {
    const { requestId, by = this.#caller } = RequestMetaSchema.parse(meta);
    await this.#receipts.once(by, requestId, digestOf(verb, [ref, payload]), async () => {
      const ask = this.#asks.get(ref);
      if (ask === undefined) throw new AskNotFoundError(ref);
      this.#version += 1;
      this.#asks.set(ref, { ...ask, ...patch, version: ask.version + 1 });
      return undefined;
    });
  }

  async answer(ref: AskRef, answer: AnswerInput, meta: RequestMeta): Promise<void> {
    await this.#change(ref, 'answer', answer, meta, {
      state: 'answered',
      waiting: 'ferret',
      answer,
      closedAt: this.#at(),
    });
  }

  async close(ref: AskRef, input: CloseInput, meta: RequestMeta): Promise<void> {
    await this.#change(ref, 'close', input, meta, { state: 'dismissed', closedAt: this.#at() });
  }

  async snooze(ref: AskRef, input: SnoozeInput, meta: RequestMeta): Promise<void> {
    await this.#change(
      ref,
      'snooze',
      input,
      meta,
      input.until === null ? { snoozedUntil: undefined as never } : { snoozedUntil: input.until },
    );
  }

  async find(query: AskFindQuery): Promise<Page<AskRow>> {
    return findRows(
      [...this.#asks.values()].map(
        ({ id, ref, type, state, title, urgency, waiting, about, from, raisedBy, at, summary }) =>
          fitRow({
            id,
            ref,
            type,
            state,
            title,
            urgency,
            waiting,
            about,
            ...(from === undefined ? {} : { from }),
            raisedBy,
            at,
            ...(summary === undefined ? {} : { summary }),
          }),
      ),
      query,
      { version: this.#version, now: NOW },
    );
  }

  async show(ref: AskRef): Promise<AskFull | undefined> {
    return this.#asks.get(ref);
  }

  child(ref: AskRef, which: 'tabs', query?: AskChildQuery): Promise<Page<AskTab>>;
  child(ref: AskRef, which: 'messages', query?: AskChildQuery): Promise<Page<AskMessage>>;
  child(ref: AskRef, which: 'versions', query?: AskChildQuery): Promise<Page<AskVersion>>;
  async child(ref: AskRef, which: AskChild): Promise<Page<AskTab | AskMessage | AskVersion>> {
    if (!this.#asks.has(ref)) throw new AskNotFoundError(ref);
    return { v: 1, entity: `ask.${which}`, rows: [], next: null, version: this.#version, indexedAt: NOW };
  }
}

/** One raise input; `n` makes each distinct. */
export const sampleRaise = (n: number, extra: Partial<RaiseInput> = {}): RaiseInput => ({
  kind: 'yesno',
  title: `Ship release ${n}?`,
  why: `Release ${n} is built and green.`,
  raisedBy: 'daemon',
  ...extra,
});

/**
 * What the suite needs from an implementation. `fresh` gives a new empty store each test. `raise` may be wrapped when the
 * implementation needs its own boards (the bridge raises on a ferret's board).
 */
export interface AsksV2Fixture {
  readonly api: AsksApiV2;
  /** The input an implementation can raise (it may add `from`); defaults to {@link sampleRaise}. */
  readonly input?: (n: number, extra?: Partial<RaiseInput>) => RaiseInput;
}

export function asksV2Conformance(name: string, fresh: () => AsksV2Fixture | Promise<AsksV2Fixture>): void {
  describe(`AsksApiV2 conformance: ${name}`, () => {
    const make = async () => {
      const fixture = await fresh();
      return { api: fixture.api, input: fixture.input ?? sampleRaise };
    };

    test('the same requestId and payload twice is ONE ask', async () => {
      const { api, input } = await make();
      const first = await api.raise(input(1), { requestId: 'r1' });
      const second = await api.raise(input(1), { requestId: 'r1' });
      expect(second).toBe(first);
      expect((await api.find({})).rows).toHaveLength(1);
    });

    test('the same requestId with another payload is a conflict, and nothing is raised', async () => {
      const { api, input } = await make();
      await api.raise(input(1), { requestId: 'r1' });
      await expect(api.raise(input(2), { requestId: 'r1' })).rejects.toBeInstanceOf(AskConflictError);
      expect((await api.find({})).rows).toHaveLength(1);
    });

    test('a request id belongs to its caller: another caller with the same id is another request', async () => {
      const { api, input } = await make();
      const mine = await api.raise(input(1), { requestId: 'r1', by: 'device:a' });
      const theirs = await api.raise(input(2), { requestId: 'r1', by: 'device:b' });
      expect(theirs).not.toBe(mine);
      expect((await api.find({})).rows).toHaveLength(2);
    });

    test('a raiseKey is ONE ask however many requests carry it', async () => {
      const { api, input } = await make();
      const first = await api.raise(input(1), { requestId: 'r1', raiseKey: 'loop:L3:ci:7' });
      const second = await api.raise(input(1), { requestId: 'r2', raiseKey: 'loop:L3:ci:7' });
      expect(second).toBe(first);
      expect((await api.find({})).rows).toHaveLength(1);
    });

    test('a bad input is refused by the schema before anything is written', async () => {
      const { api, input } = await make();
      await expect(api.raise({ ...input(1), kind: 'choice' }, { requestId: 'r1' })).rejects.toThrow();
      await expect(api.raise({ ...input(1), urgency: 9 }, { requestId: 'r2' })).rejects.toThrow();
      await expect(api.raise(input(1), { requestId: 'has space' })).rejects.toThrow();
      expect((await api.find({})).rows).toHaveLength(0);
    });

    test('find returns at most `limit` rows and a cursor that walks every ask once, newest first', async () => {
      const { api, input } = await make();
      const ids: string[] = [];
      for (let n = 1; n <= 7; n += 1) ids.push(await api.raise(input(n), { requestId: `r${n}` }));
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = await api.find({ limit: 3, ...(cursor === undefined ? {} : { cursor }) });
        expect(page.rows.length).toBeLessThanOrEqual(3);
        seen.push(...page.rows.map(row => row.id));
        cursor = page.next ?? undefined;
        pages += 1;
        // An ask raised between pages never duplicates or skips one already on the way.
        if (pages === 1) await api.raise(input(99), { requestId: 'late' });
      } while (cursor !== undefined);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toEqual([...ids].reverse());
    });

    test('a cursor from another query is refused', async () => {
      const { api, input } = await make();
      for (let n = 1; n <= 4; n += 1) await api.raise(input(n), { requestId: `r${n}` });
      const page = await api.find({ limit: 2 });
      expect(page.next).not.toBeNull();
      await expect(api.find({ limit: 2, type: ['yesno'], cursor: page.next as string })).rejects.toBeInstanceOf(
        AskQueryError,
      );
    });

    test('an unknown type, state or sort is a 400 that lists the valid values', async () => {
      const { api } = await make();
      await expect(api.find({ type: ['nope' as never] })).rejects.toThrow(/types: .*yesno/u);
      await expect(api.find({ state: ['nope' as never] })).rejects.toThrow(/states: open/u);
      await expect(api.find({ sort: 'nope' as never })).rejects.toThrow(/sorts: /u);
      await expect(api.find({ limit: 201 })).rejects.toBeInstanceOf(AskQueryError);
    });

    test('a row is a summary of at most 512 bytes, with its ^A reference', async () => {
      const { api, input } = await make();
      await api.raise(input(1, { title: 'T'.repeat(240), why: 'W'.repeat(2_000) }), { requestId: 'r1' });
      const [row] = (await api.find({})).rows;
      expect(Buffer.byteLength(JSON.stringify(row))).toBeLessThanOrEqual(512);
      expect(row?.ref).toBe(`^${row?.id}`);
    });

    test('`since` answers a reset page one (no change log is promised here)', async () => {
      const { api, input } = await make();
      await api.raise(input(1), { requestId: 'r1' });
      const page = await api.find({ since: 0 });
      expect(page.reset).toBe(true);
      expect(page.rows).toHaveLength(1);
    });

    test('show returns the full ask, and a missing one is undefined', async () => {
      const { api, input } = await make();
      const ref = await api.raise(input(1), { requestId: 'r1' });
      expect(await api.show(ref)).toMatchObject({ id: ref, why: 'Release 1 is built and green.', state: 'open' });
      expect(await api.show('A9999' as AskRef)).toBeUndefined();
    });

    test('tabs, messages and versions are pages of their own', async () => {
      const { api, input } = await make();
      const ref = await api.raise(input(1), { requestId: 'r1' });
      for (const which of ['tabs', 'messages', 'versions'] as const) {
        const page = await api.child(ref, which);
        expect(page.v).toBe(1);
        expect(page.next).toBeNull();
      }
    });

    test('dismissing is applied once; the closed ask leaves the open page', async () => {
      const { api, input } = await make();
      const ref = await api.raise(input(1), { requestId: 'r1' });
      await api.close(ref, { reason: 'dismissed' }, { requestId: 'c1', by: 'host' });
      await api.close(ref, { reason: 'dismissed' }, { requestId: 'c1', by: 'host' });
      expect((await api.find({})).rows).toHaveLength(0);
      expect((await api.find({ state: ['dismissed'] })).rows.map(row => row.id)).toEqual([ref]);
    });
  });
}
