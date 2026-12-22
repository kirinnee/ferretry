import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { FerretChoicesAnswerSchema, OWN_PULL_SENTENCE, type ReviewThread } from '../../../contract/index.ts';
import type { PullAddress, PullsClient } from '../../../app/features/compose/api.ts';
import { useCompose } from '../../../app/features/compose/context.tsx';
import { ComposeDock, OpenComment, ReviewButton } from '../../../app/features/compose/index.ts';
import { ReplyBox } from '../../../app/features/compose/reply-box.tsx';
import { ferretMessage, chosenFerret } from '../../../app/features/compose/ferret-message.ts';
import { DiffSelectionScope } from '../../../app/features/compose/scopes.tsx';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const ADDRESS: PullAddress = { project: PROJECT, owner: 'octo', name: 'demo', number: 7 };
const HEAD = 'b'.repeat(40);
const OLD_HEAD = 'a'.repeat(40);
const PULL_URL = 'https://github.com/octo/demo/pull/7';
const THREADS = { threads: [], truncated: false, fetchedAt: '2026-11-19T00:00:00.000Z' };
const SENT = { kind: 'posted', id: '9001', url: `${PULL_URL}#pullrequestreview-9001`, replayed: false };

interface Call {
  readonly route: string;
  readonly body: Record<string, unknown> | undefined;
  readonly headers: Record<string, string> | undefined;
}

/** A scripted client: the poster read answers `login`, the ferrets read answers `ferrets`, every write goes to `onPost`. */
function scripted(onPost: (call: Call) => unknown, options: { login?: string; ferrets?: unknown } = {}) {
  const calls: Call[] = [];
  const client: PullsClient = {
    call: (async (route: string, init?: { body?: Record<string, unknown>; headers?: Record<string, string> }) => {
      if (route.startsWith('GET') && route.endsWith('/poster'))
        return { id: 'github-4242', login: options.login ?? 'octo-fake' };
      if (route.endsWith('/ferrets')) return options.ferrets ?? { branch: 'feature', ferrets: [] };
      if (route.startsWith('GET')) return THREADS;
      const call = { route, body: init?.body, headers: init?.headers };
      calls.push(call);
      return await onPost(call);
    }) as PullsClient['call'],
  };
  return { client, calls };
}

/** Holds a line comment (as the Composer's "Add to review" does) and starts a ferret message, from buttons. */
function Probe() {
  const compose = useCompose();
  return (
    <div>
      <button
        data-probe="hold"
        onClick={() =>
          compose.addPending({ path: 'src/a.ts', side: 'right', line: 12, startLine: 10, body: 'rename this' })
        }
        type="button"
      />
      <button
        data-probe="ferret"
        onClick={() =>
          compose.sendToFerret?.('const a = 1;\nconst b = 2;', {
            path: 'src/a.ts',
            side: 'right',
            startLine: 10,
            line: 11,
          })
        }
        type="button"
      />
      <ReviewButton open />
    </div>
  );
}

async function open(
  client: PullsClient,
  options: { author?: string; headSha?: string; enqueue?: Parameters<typeof ComposeDock>[0]['enqueueSend'] } = {},
) {
  return await mount(
    <ComposeDock
      address={ADDRESS}
      author={options.author ?? 'alice'}
      client={client}
      enqueueSend={options.enqueue}
      headSha={options.headSha ?? HEAD}
      onChanged={() => undefined}
      pullUrl={PULL_URL}
    >
      <Probe />
    </ComposeDock>,
  );
}

const press = async (mounted: Mounted, selector: string) => {
  const element = must(
    mounted.container.querySelector<HTMLElement>(selector) ?? document.querySelector<HTMLElement>(selector),
    selector,
  );
  await interact(() => element.click());
};
const find = <T extends Element>(selector: string): T => must(document.querySelector<T>(selector), selector);
const typeInto = async (selector: string, value: string) => {
  const box = find<HTMLTextAreaElement>(selector);
  await interact(() => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    set?.call(box, value);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const submit = () => find<HTMLButtonElement>('[data-review-submit]');
const readyAs = async () =>
  await settleUntil(() => submit().textContent?.includes('@octo-fake') === true, 'the account', interact);
const choose = async (event: string) => {
  const radio = find<HTMLInputElement>(`[data-review-event="${event}"]`);
  await interact(() => radio.click());
};

describe('the Review button and sheet', () => {
  it('says how many line comments wait, opens the sheet, and submits ONE review with them as the account shown', async () => {
    const { client, calls } = scripted(() => SENT);
    const mounted = await open(client);
    expect(find('[data-review-open]').textContent).toBe('Review');
    await press(mounted, '[data-probe="hold"]');
    expect(find('[data-review-open]').textContent).toBe('Review · 1 comment');
    await press(mounted, '[data-review-open]');
    await readyAs();
    // Opening the sheet sends nothing.
    expect(calls).toEqual([]);
    // Each verdict row is a 44 px target (the native radio alone is about 33 px at 390).
    for (const event of ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'])
      expect(find<HTMLInputElement>(`[data-review-event="${event}"]`).closest('label')?.className).toContain(
        'min-h-control',
      );
    expect(find('[data-review-held]').textContent).toContain('src/a.ts:10-12');
    expect(find('[data-review-held]').textContent).toContain('rename this');
    await choose('REQUEST_CHANGES');
    // Choosing a verdict sends nothing either: only Submit does.
    expect(calls).toEqual([]);
    await typeInto('[data-review-body]', 'Please look at the notes.');
    expect(calls).toEqual([]);
    expect(submit().textContent).toBe('Submit review as @octo-fake');
    await interact(() => submit().click());
    await settleUntil(() => calls.length === 1, 'the review', interact);
    expect(calls[0]?.route).toBe('POST /v1/pulls/:project/:repo/:number/review');
    expect(calls[0]?.body).toEqual({
      account: { id: 'github-4242', login: 'octo-fake' },
      event: 'REQUEST_CHANGES',
      body: 'Please look at the notes.',
      commitId: HEAD,
      comments: [{ path: 'src/a.ts', side: 'right', line: 12, startLine: 10, body: 'rename this' }],
    });
    expect(calls[0]?.headers?.['x-fy-request-id']).toMatch(/.{16,}/u);
    // Sent: the held comments are spent, the sheet is closed and the page says so.
    await settleUntil(() => mounted.container.querySelector('[data-review-done]') !== null, 'the notice', interact);
    expect(find('[data-review-open]').textContent).toBe('Review');
    await mounted.unmount();
  });

  it('an approval needs no words; a comment or a change request needs a summary, held line comments or not', async () => {
    const { client, calls } = scripted(() => SENT);
    const mounted = await open(client);
    await press(mounted, '[data-probe="hold"]');
    await press(mounted, '[data-review-open]');
    await readyAs();
    expect(find('[data-review-held]')).toBeDefined();
    // One line comment is held, and still the two summary-less events cannot be sent (GitHub requires the summary).
    expect(submit().disabled).toBe(true);
    await choose('REQUEST_CHANGES');
    expect(submit().disabled).toBe(true);
    await typeInto('[data-review-body]', 'Summary.');
    expect(submit().disabled).toBe(false);
    await typeInto('[data-review-body]', '');
    expect(submit().disabled).toBe(true);
    await choose('APPROVE');
    expect(submit().disabled).toBe(false);
    await interact(() => submit().click());
    await settleUntil(() => calls.length === 1, 'the approval', interact);
    expect(calls[0]?.body).toMatchObject({ event: 'APPROVE', body: '' });
    await mounted.unmount();
  });

  it('the author of the pull request cannot approve or request changes: both are off, with the reason, and a comment still goes', async () => {
    const { client, calls } = scripted(() => SENT);
    const mounted = await open(client, { author: 'Octo-Fake' });
    await press(mounted, '[data-review-open]');
    await readyAs();
    expect(find<HTMLInputElement>('[data-review-event="APPROVE"]').disabled).toBe(true);
    expect(find<HTMLInputElement>('[data-review-event="REQUEST_CHANGES"]').disabled).toBe(true);
    expect(find<HTMLInputElement>('[data-review-event="COMMENT"]').checked).toBe(true);
    expect(find('[data-review-own]').textContent).toBe(OWN_PULL_SENTENCE);
    await typeInto('[data-review-body]', 'A note to myself.');
    await interact(() => submit().click());
    await settleUntil(() => calls.length === 1, 'the comment review', interact);
    expect(calls[0]?.body).toMatchObject({ event: 'COMMENT' });
    await mounted.unmount();
  });

  it('a line comment written on an older commit blocks the review until it is removed', async () => {
    const { client, calls } = scripted(() => SENT);
    const mounted = await mount(
      <ComposeDock address={ADDRESS} client={client} headSha={OLD_HEAD} onChanged={() => undefined} pullUrl={PULL_URL}>
        <Probe />
      </ComposeDock>,
    );
    await press(mounted, '[data-probe="hold"]');
    await mounted.render(
      <ComposeDock address={ADDRESS} client={client} headSha={HEAD} onChanged={() => undefined} pullUrl={PULL_URL}>
        <Probe />
      </ComposeDock>,
    );
    await press(mounted, '[data-review-open]');
    await readyAs();
    expect(find('[data-review-stale]').textContent).toContain('new commits');
    expect(submit().disabled).toBe(true);
    await press(mounted, '[data-review-stale] button');
    await settleUntil(() => document.querySelector('[data-review-stale]') === null, 'the stale note going', interact);
    await typeInto('[data-review-body]', 'now fine');
    expect(submit().disabled).toBe(false);
    expect(calls).toHaveLength(0);
    await mounted.unmount();
  });

  it('a secret in the words stops with a second tap, and the second tap sends it', async () => {
    const key = 'my key is ghp_0123456789abcdefghijklmnopqrstuvwxyzAB';
    let tries = 0;
    const { client, calls } = scripted(() => {
      tries += 1;
      if (tries === 1)
        throw Object.assign(new Error('This looks like a secret. Remove it, or post anyway.'), {
          code: 'pulls_secret_shaped',
        });
      return SENT;
    });
    const mounted = await open(client);
    await press(mounted, '[data-review-open]');
    await readyAs();
    await typeInto('[data-review-body]', key);
    await interact(() => submit().click());
    await settleUntil(() => document.querySelector('[data-review-secret]') !== null, 'the stop', interact);
    const anyway = must(
      [...document.querySelectorAll<HTMLButtonElement>('[data-review-secret] button')].find(
        b => b.textContent === 'Post anyway',
      ),
      'post anyway',
    );
    await interact(() => anyway.click());
    await settleUntil(() => calls.length === 2, 'the second tap', interact);
    expect(calls[1]?.body).toMatchObject({ postAnyway: true });
    await mounted.unmount();
  });

  it('shows the daemon’s own sentence when GitHub refuses', async () => {
    const { client } = scripted(() => {
      throw Object.assign(new Error('GitHub did not accept that review; the line may have left the diff.'), {
        code: 'pulls_refused',
      });
    });
    const mounted = await open(client);
    await press(mounted, '[data-review-open]');
    await readyAs();
    await choose('APPROVE');
    await interact(() => submit().click());
    await settleUntil(() => document.querySelector('[data-review-failed]') !== null, 'the failure', interact);
    expect(find('[data-review-failed]').textContent).toContain('GitHub did not accept that review');
    await mounted.unmount();
  });
});

describe('Add to review', () => {
  it('a comment on diff lines can be held instead of posted, and then rides along in the review', async () => {
    const { client, calls } = scripted(() => SENT);
    const mounted = await mount(
      <ComposeDock address={ADDRESS} client={client} headSha={HEAD} onChanged={() => undefined} pullUrl={PULL_URL}>
        <LineProbe />
        <ReviewButton open />
      </ComposeDock>,
    );
    await press(mounted, '[data-probe="lines"]');
    await settleUntil(
      () => mounted.container.querySelector('[data-compose-add-to-review]') !== null,
      'the button',
      interact,
    );
    // Nothing to hold yet: the button waits for words.
    expect(find<HTMLButtonElement>('[data-compose-add-to-review]').disabled).toBe(true);
    await typeInto('[data-compose-box]', 'rename this');
    await press(mounted, '[data-compose-add-to-review]');
    // Held, not posted: the box is gone, the button counts it and nothing went out.
    expect(mounted.container.querySelector('[data-compose]')).toBeNull();
    expect(find('[data-review-open]').textContent).toBe('Review · 1 comment');
    expect(calls).toHaveLength(0);
    await press(mounted, '[data-review-open]');
    await readyAs();
    // The held comment alone is not a review GitHub takes: the summary comes first.
    expect(submit().disabled).toBe(true);
    await typeInto('[data-review-body]', 'See the line comment.');
    await interact(() => submit().click());
    await settleUntil(() => calls.length === 1, 'the review', interact);
    expect(calls[0]?.body?.comments).toEqual([
      { path: 'src/a.ts', side: 'right', line: 12, startLine: 10, body: 'rename this' },
    ]);
    await mounted.unmount();
  });

  it('a reply or a comment on the pull request has no such button: only lines can wait for a review', async () => {
    const { client } = scripted(() => SENT);
    const mounted = await open(client);
    await mounted.unmount();
    const comment = await mount(
      <ComposeDock address={ADDRESS} client={client} headSha={HEAD} onChanged={() => undefined} pullUrl={PULL_URL}>
        <OpenComment />
      </ComposeDock>,
    );
    await press(comment, '[data-compose-open]');
    await settleUntil(() => comment.container.querySelector('[data-compose]') !== null, 'the box', interact);
    expect(comment.container.querySelector('[data-compose-add-to-review]')).toBeNull();
    await comment.unmount();
  });
});

function LineProbe() {
  const compose = useCompose();
  return (
    <button
      data-probe="lines"
      onClick={() => compose.commentOnLines({ path: 'src/a.ts', side: 'right', startLine: 10, line: 12 })}
      type="button"
    />
  );
}

describe('Resolve on a thread', () => {
  const thread = (resolved: boolean): ReviewThread => ({
    id: 'PRRT_abc123',
    resolved,
    outdated: false,
    path: 'src/a.ts',
    line: 12,
    side: 'right',
    comments: [
      {
        id: 'c1',
        author: { login: 'bob' },
        body: 'why?',
        createdAt: '2026-02-01T10:00:00Z',
        url: `${PULL_URL}#discussion_r1`,
      },
    ],
  });

  it('resolves an open thread as the account shown, once per tap, and asks for the threads again', async () => {
    const { client, calls } = scripted(() => ({ kind: 'posted', id: 'PRRT_abc123', replayed: false }));
    const mounted = await mount(
      <ComposeDock address={ADDRESS} client={client} headSha={HEAD} onChanged={() => undefined} pullUrl={PULL_URL}>
        <Reloads />
        <ReplyBox thread={thread(false)} />
      </ComposeDock>,
    );
    await settleUntil(() => mounted.container.querySelector('[data-thread-resolve]') !== null, 'the button', interact);
    expect(find('[data-thread-resolve]').textContent).toBe('Resolve');
    await press(mounted, '[data-thread-resolve]');
    await settleUntil(() => calls.length === 1, 'the resolve', interact);
    expect(calls[0]?.route).toBe('POST /v1/pulls/:project/:repo/:number/resolve');
    expect(calls[0]?.body).toEqual({
      account: { id: 'github-4242', login: 'octo-fake' },
      threadId: 'PRRT_abc123',
      resolved: true,
    });
    expect(calls[0]?.headers?.['x-fy-request-id']).toMatch(/.{16,}/u);
    await settleUntil(() => find('[data-probe="reloads"]').textContent === '1', 'the threads read again', interact);
    await mounted.unmount();
  });

  it('a resolved thread offers to reopen it', async () => {
    const { client, calls } = scripted(() => ({ kind: 'posted', id: 'PRRT_abc123', replayed: false }));
    const mounted = await mount(
      <ComposeDock address={ADDRESS} client={client} headSha={HEAD} onChanged={() => undefined} pullUrl={PULL_URL}>
        <ReplyBox thread={thread(true)} />
      </ComposeDock>,
    );
    await settleUntil(() => mounted.container.querySelector('[data-thread-resolve]') !== null, 'the button', interact);
    expect(find('[data-thread-resolve]').textContent).toBe('Reopen');
    await press(mounted, '[data-thread-resolve]');
    await settleUntil(() => calls.length === 1, 'the reopen', interact);
    expect(calls[0]?.body).toMatchObject({ resolved: false });
    await mounted.unmount();
  });

  it('a refusal is said in the daemon’s words and nothing else changes', async () => {
    const { client } = scripted(() => {
      throw Object.assign(new Error('GitHub did not let this account resolve here'), { code: 'pulls_denied' });
    });
    const mounted = await mount(
      <ComposeDock address={ADDRESS} client={client} headSha={HEAD} onChanged={() => undefined} pullUrl={PULL_URL}>
        <ReplyBox thread={thread(false)} />
      </ComposeDock>,
    );
    await settleUntil(() => mounted.container.querySelector('[data-thread-resolve]') !== null, 'the button', interact);
    await press(mounted, '[data-thread-resolve]');
    await settleUntil(
      () => mounted.container.querySelector('[data-thread-resolve-failed]') !== null,
      'the failure',
      interact,
    );
    expect(find('[data-thread-resolve-failed]').textContent).toBe('GitHub did not let this account resolve here');
    await mounted.unmount();
  });
});

function Reloads() {
  const { threadsReload } = useCompose();
  return <span data-probe="reloads">{threadsReload}</span>;
}

describe('Send to ferret', () => {
  const ONE = FerretChoicesAnswerSchema.parse({
    branch: 'feature',
    preferred: 'f1',
    ferrets: [
      { id: 'f1', name: 'anya', onBranch: true, working: true },
      { id: 'f2', name: 'bo', onBranch: false, working: false },
    ],
  });
  const MANY = FerretChoicesAnswerSchema.parse({
    branch: 'feature',
    ferrets: [
      { id: 'f1', name: 'anya', onBranch: true, working: true },
      { id: 'f2', name: 'bo', onBranch: true, working: false },
    ],
  });
  const sendButton = () => find<HTMLButtonElement>('[data-ferret-send]');

  it('goes to the ferret on the pull request’s branch, with the quote, where it is from and the note, once per id', async () => {
    const sent: Array<readonly [string, string, string]> = [];
    const { client } = scripted(() => SENT, { ferrets: ONE });
    const mounted = await open(client, {
      enqueue: async (ferret, text, id) => {
        sent.push([ferret, text, id]);
        return { queued: true };
      },
    });
    await press(mounted, '[data-probe="ferret"]');
    await settleUntil(() => document.querySelector('[data-ferret-target="f1"]') !== null, 'the target', interact);
    expect(sendButton().textContent).toBe('Send to anya');
    const box = find<HTMLTextAreaElement>('[data-ferret-box]');
    expect(box.value).toContain('About octo/demo#7 https://github.com/octo/demo/pull/7');
    expect(box.value).toContain('> `src/a.ts:10-11`');
    expect(box.value).toContain('> const a = 1;');
    await typeInto('[data-ferret-box]', `${box.value}Is this the same bug as before?`);
    await interact(() => sendButton().click());
    await settleUntil(() => sent.length === 1, 'the send', interact);
    expect(sent[0]?.[0]).toBe('f1');
    expect(sent[0]?.[1]).toContain('Is this the same bug as before?');
    expect(sent[0]?.[1]).toContain('> const b = 2;');
    expect(sent[0]?.[2]).toMatch(/.{16,}/u);
    await settleUntil(() => document.querySelector('[data-ferret-sent]') !== null, 'sent', interact);
    expect(find('[data-ferret-sent]').textContent).toBe('Sent to anya.');
    await mounted.unmount();
  });

  it('a second tap after the message was queued is not a second message; editing makes a new send', async () => {
    const sent: Array<readonly [string, string, string]> = [];
    const { client } = scripted(() => SENT, { ferrets: ONE });
    const mounted = await open(client, {
      enqueue: async (ferret, text, id) => {
        sent.push([ferret, text, id]);
        return { queued: true };
      },
    });
    await press(mounted, '[data-probe="ferret"]');
    await settleUntil(() => document.querySelector('[data-ferret-target="f1"]') !== null, 'the target', interact);
    await interact(() => sendButton().click());
    await settleUntil(() => document.querySelector('[data-ferret-sent]') !== null, 'sent', interact);
    // The first promise has settled: the same words and target must not be queued again.
    expect(sendButton().disabled).toBe(true);
    await interact(() => sendButton().click());
    expect(sent).toHaveLength(1);
    // A new message is a new send, under a new id.
    await typeInto('[data-ferret-box]', `${find<HTMLTextAreaElement>('[data-ferret-box]').value}And one more thing.`);
    expect(sendButton().disabled).toBe(false);
    await interact(() => sendButton().click());
    await settleUntil(() => sent.length === 2, 'the second message', interact);
    expect(sent[1]?.[2]).not.toBe(sent[0]?.[2]);
    await mounted.unmount();
  });

  it('with more than one ferret on the branch (or none) nobody is chosen for the person: they pick, and only then can it send', async () => {
    const sent: string[] = [];
    const { client } = scripted(() => SENT, { ferrets: MANY });
    const mounted = await open(client, {
      enqueue: async ferret => {
        sent.push(ferret);
        return { queued: true };
      },
    });
    await press(mounted, '[data-probe="ferret"]');
    await settleUntil(() => document.querySelector('[data-ferret-target]') !== null, 'the picker', interact);
    expect(find('#ferret-target').textContent).toContain('Pick a ferret');
    expect(sendButton().disabled).toBe(true);
    expect(document.body.textContent).toContain('More than one ferret is on this branch');
    await interact(() => find<HTMLButtonElement>('#ferret-target').click());
    const option = must(
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(node =>
        (node.textContent ?? '').includes('bo'),
      ),
      'the option for bo',
    );
    await interact(() => option.click());
    expect(sendButton().disabled).toBe(false);
    expect(sendButton().textContent).toBe('Send to bo');
    await interact(() => sendButton().click());
    await settleUntil(() => sent.length === 1, 'the send', interact);
    expect(sent).toEqual(['f2']);
    await mounted.unmount();
  });

  it('says so when no ferret runs, and shows the machine’s sentence when it refuses', async () => {
    const none = scripted(() => SENT, { ferrets: { branch: 'feature', ferrets: [] } });
    const first = await open(none.client, { enqueue: async () => ({ queued: true }) });
    await press(first, '[data-probe="ferret"]');
    await settleUntil(() => document.querySelector('[data-ferret-none]') !== null, 'the empty list', interact);
    expect(sendButton().disabled).toBe(true);
    await first.unmount();

    const { client } = scripted(() => SENT, { ferrets: ONE });
    const mounted = await open(client, { enqueue: async () => ({ refused: 'That ferret is not on this machine.' }) });
    await press(mounted, '[data-probe="ferret"]');
    await settleUntil(() => document.querySelector('[data-ferret-target="f1"]') !== null, 'the target', interact);
    await interact(() => sendButton().click());
    await settleUntil(() => document.querySelector('[data-ferret-refused]') !== null, 'the refusal', interact);
    expect(find('[data-ferret-refused]').textContent).toBe('That ferret is not on this machine.');
    await mounted.unmount();
  });

  it('a selection of diff lines offers Send to ferret only when Conversation can take it', async () => {
    const scene = (
      <DiffSelectionScope>
        <div data-diff-line="add" data-diff-number="10" data-diff-path="src/a.ts" data-diff-side="right">
          <span data-text="one">const a = 1;</span>
        </div>
      </DiffSelectionScope>
    );
    const select = (mounted: Mounted) => {
      const text = must(mounted.container.querySelector('[data-text="one"]')?.firstChild, 'text');
      const range = document.createRange();
      range.setStart(text, 0);
      range.setEnd(text, 5);
      const selection = must(window.getSelection(), 'selection');
      selection.removeAllRanges();
      selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    };
    const labels = (mounted: Mounted) =>
      [...(mounted.container.querySelector('[data-selection-actions="diff"]')?.querySelectorAll('button') ?? [])].map(
        b => b.textContent,
      );
    const { client } = scripted(() => SENT, { ferrets: ONE });
    const without = await mount(
      <ComposeDock address={ADDRESS} client={client} headSha={HEAD} onChanged={() => undefined} pullUrl={PULL_URL}>
        {scene}
      </ComposeDock>,
    );
    select(without);
    await settleUntil(() => labels(without).length > 0, 'the toolbar', interact);
    expect(labels(without)).toEqual(['Quote', 'Comment on these lines']);
    await without.unmount();

    const withIt = await open(client, { enqueue: async () => ({ queued: true }) });
    await withIt.unmount();
    const mounted = await mount(
      <ComposeDock
        address={ADDRESS}
        client={client}
        enqueueSend={async () => ({ queued: true })}
        headSha={HEAD}
        onChanged={() => undefined}
        pullUrl={PULL_URL}
      >
        {scene}
      </ComposeDock>,
    );
    select(mounted);
    await settleUntil(() => labels(mounted).length > 0, 'the toolbar', interact);
    expect(labels(mounted)).toEqual(['Quote', 'Send to ferret', 'Comment on these lines']);
    await press(mounted, '[data-selection-send-to-ferret]');
    await settleUntil(() => document.querySelector('[data-ferret-composer]') !== null, 'the composer', interact);
    expect(find<HTMLTextAreaElement>('[data-ferret-box]').value).toContain('> `src/a.ts:10`');
    expect(find<HTMLTextAreaElement>('[data-ferret-box]').value).toContain('> const');
    await mounted.unmount();
  });
});

describe('the message to a ferret, as text', () => {
  it('heads a diff quote with where it is, names the pull request, and is empty for nothing', () => {
    const text = ferretMessage({
      repo: 'octo/demo',
      number: 7,
      pullUrl: PULL_URL,
      selected: 'a‮b\nline two',
      range: { path: 'src/a.ts', side: 'left', startLine: 3, line: 3 },
    });
    expect(text.startsWith(`About octo/demo#7 ${PULL_URL}\n\n> \`src/a.ts:3 (old side)\`\n>\n> ab\n> line two`)).toBe(
      true,
    );
    expect(text.endsWith('\n\n')).toBe(true);
    expect(ferretMessage({ repo: 'octo/demo', number: 7, pullUrl: PULL_URL, selected: ' \n ' })).toBe('');
  });

  it('never carries an address that is not GitHub’s', () => {
    const text = ferretMessage({ repo: 'octo/demo', number: 7, pullUrl: 'https://evil.example/x', selected: 'hi' });
    expect(text).not.toContain('evil.example');
    expect(text.startsWith('About octo/demo#7\n\n> hi')).toBe(true);
  });

  it('chooses the picked ferret while it is on the list, else the one named, else nobody', () => {
    const many = FerretChoicesAnswerSchema.parse({
      branch: 'b',
      preferred: 'f1',
      ferrets: [
        { id: 'f1', name: 'anya', onBranch: true, working: true },
        { id: 'f2', name: 'bo', onBranch: false, working: false },
      ],
    });
    expect(chosenFerret(many, undefined)).toBe('f1');
    expect(chosenFerret(many, 'f2')).toBe('f2');
    expect(chosenFerret(many, 'gone')).toBe('f1');
    expect(chosenFerret({ ...many, preferred: undefined }, undefined)).toBeUndefined();
  });
});
