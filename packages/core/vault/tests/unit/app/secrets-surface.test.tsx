/**
 * S4: the Secrets page creates, replaces and deletes, and shows only that a secret exists, its name and when it last
 * changed. Driven through the real surface over a recording client; the only values are obvious fakes.
 */
import { describe, expect, it } from 'bun:test';
import { publishHeldFiles, requestOpens, UnsavedChangesGuard } from '@ferretry/app';
import { noteClientDaemon } from '@ferretry/app/testing';
import { SecretsSurface } from '../../../app/features/secrets/secrets-surface.tsx';
import { click, press, settle, typeInto } from '../../support/app/dom-form.ts';
import { interact, mount, must } from '../../support/app/dom.ts';
import { FAKE_VALUE, recordingClient } from '../../support/app/input-fixtures.ts';

const CREATED = '2026-08-01T10:00:00.000Z';
const CHANGED = '2026-08-05T10:00:00.000Z';

const REFERENCE = { name: 'ANTHROPIC_KEY', origin: 'config/daemon.json → agentEnvironment.API_KEY', resolved: true };

const list = (
  secrets: readonly {
    name: string;
    createdAt: string;
    updatedAt: string;
    everyTerminal?: true;
    everyTerminalPaused?: true;
  }[],
) => ({
  v: 1,
  health: 'ready',
  secrets,
  references: [REFERENCE],
});

/** A daemon with one secret in it, that files a put and forgets a delete. */
function daemon() {
  const held = [{ name: 'ANTHROPIC_KEY', createdAt: CREATED, updatedAt: CHANGED }];
  return recordingClient(async (route, init) => {
    if (route === 'GET /v1/secrets') return list(held);
    if (route === 'POST /v1/secrets') {
      const body = init?.body as { name: string };
      const at = '2026-08-06T10:00:00.000Z';
      const index = held.findIndex(each => each.name === body.name);
      const summary = { name: body.name, createdAt: index < 0 ? at : (held[index]?.createdAt ?? at), updatedAt: at };
      if (index < 0) held.push(summary);
      else held[index] = summary;
      return summary;
    }
    if (route === 'DELETE /v1/secrets/:name') {
      const name = init?.params?.name;
      held.splice(
        held.findIndex(each => each.name === name),
        1,
      );
      return { name, removed: true };
    }
    throw new Error(`unexpected ${route}`);
  });
}

const q = <T extends Element>(root: ParentNode, selector: string): T => must(root.querySelector<T>(selector), selector);
const button = (root: ParentNode, label: string) =>
  must(
    [...root.querySelectorAll('button')].find(each => each.getAttribute('aria-label') === label),
    label,
  );

const dialog = () => q<HTMLElement>(document.body, '[role="dialog"]');
const removals = (calls: readonly { route: string; init?: unknown }[]) =>
  calls.filter(each => each.route === 'DELETE /v1/secrets/:name');

describe('the Secrets page', () => {
  it('S4 keeps listings masked and offers the separate owner-confirmed reveal', async () => {
    const { client, calls } = daemon();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      const row = q(mounted.container, '[data-secret="ANTHROPIC_KEY"]');
      expect(row.textContent).toContain('ANTHROPIC_KEY');
      expect(row.textContent).toContain('••••••••••••');
      expect(row.textContent).toContain('changed 2026-08-05');
      // A reveal is an explicit, separately passkeyed read; listing never reads a value on its own.
      expect([...row.querySelectorAll('button')].map(each => each.getAttribute('aria-label'))).toEqual([
        'Reveal ANTHROPIC_KEY · Machine',
        'Limits for ANTHROPIC_KEY',
        'Replace ANTHROPIC_KEY',
        'Delete ANTHROPIC_KEY',
      ]);
      expect(calls.some(call => call.route === 'POST /v1/secrets/reveal')).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });

  it('S4 says the list shows no values and names Reveal as the one owner-only exception, never a plain write-only promise', async () => {
    const { client } = daemon();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      const text = mounted.container.textContent ?? '';
      expect(text).not.toContain('write-only');
      expect(text).not.toContain('Values never reach this browser');
      expect(text).toContain('never a value');
      expect(q(mounted.container, '[data-testid="secrets-reveal-note"]').textContent).toContain('fresh passkey');
    } finally {
      await mounted.unmount();
    }
  });

  it('S4 refuses a listing that carries a value rather than draw any of it', async () => {
    const { client } = recordingClient(async () =>
      list([{ name: 'ANTHROPIC_KEY', createdAt: CREATED, updatedAt: CHANGED, value: FAKE_VALUE } as never]),
    );
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      expect(mounted.container.textContent).toContain('Secrets unavailable');
      expect(mounted.container.querySelector('[data-secret]')).toBeNull();
      expect(mounted.container.innerHTML).not.toContain(FAKE_VALUE);
    } finally {
      await mounted.unmount();
    }
  });

  it('E2 a cancelled passkey prompt shows "Confirm it’s you to see this", never "Reading…" or data; pressing it reads again as the owner’s own read', async () => {
    let refused = true;
    const { client, calls } = recordingClient(async (_route, init) => {
      if (refused && init?.quiet !== false)
        throw Object.assign(new Error('needs a passkey confirmation'), { status: 403, code: 'grant_step_up_required' });
      return list([{ name: 'ANTHROPIC_KEY', createdAt: CREATED, updatedAt: CHANGED }]);
    });
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      expect(mounted.container.textContent).toContain('Confirm it’s you to see this');
      expect(mounted.container.textContent).not.toContain('Reading');
      expect(mounted.container.querySelector('[data-secret]')).toBeNull();
      expect(calls.map(each => each.init?.quiet)).toEqual([undefined]);
      refused = false;
      await interact(() => {
        q<HTMLButtonElement>(mounted.container, '[data-confirm-to-see] button').click();
      });
      await settle();
      // The press is the owner's: the second read says so (`quiet: false`), and only then is data shown.
      expect(calls.map(each => each.init?.quiet)).toEqual([undefined, false]);
      expect(q(mounted.container, '[data-secret="ANTHROPIC_KEY"]').textContent).toContain('ANTHROPIC_KEY');
    } finally {
      await mounted.unmount();
    }
  });

  it('S4 creates a secret, sends the value once, clears the field at once and shows the name afterwards', async () => {
    const { client, calls } = daemon();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      const form = q(mounted.container, 'form');
      const name = q<HTMLInputElement>(form, 'input:not([type=password])');
      const value = q<HTMLInputElement>(form, 'input[type=password]');
      await typeInto(name, 'new_token');
      await typeInto(value, FAKE_VALUE);
      expect(name.value).toBe('NEW_TOKEN');
      await interact(() => {
        q<HTMLButtonElement>(form, 'button[type=submit]').click();
      });
      // The value left the field when Save was pressed.
      expect(value.value).toBe('');
      await settle();
      const put = must(
        calls.find(each => each.route === 'POST /v1/secrets'),
        'a put',
      );
      expect(put.init?.body).toEqual({ name: 'NEW_TOKEN', value: FAKE_VALUE });
      expect(q(mounted.container, '[data-secret="NEW_TOKEN"]').textContent).toContain('set 2026-08-06');
      // Neither the page nor any call after the put carries the value again.
      expect(mounted.container.innerHTML).not.toContain(FAKE_VALUE);
      expect(JSON.stringify(calls.filter(each => each.init?.body === undefined))).not.toContain(FAKE_VALUE);
    } finally {
      await mounted.unmount();
    }
  });

  it('leaving asks while a name or a value is typed, is told only that, and asks nothing once it is saved', async () => {
    const { client } = daemon();
    const before = JSON.stringify(window.history.state);
    const mounted = await mount(
      <UnsavedChangesGuard>
        <SecretsSurface client={client} />
      </UnsavedChangesGuard>,
    );
    await settle();
    // The browser's own question on leaving: the guard cancels the event only while a form holds unsaved words.
    const asks = (): boolean => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    try {
      const form = q(mounted.container, 'form');
      const name = q<HTMLInputElement>(form, 'input:not([type=password])');
      const value = q<HTMLInputElement>(form, 'input[type=password]');
      expect(asks()).toBe(false);
      await typeInto(name, 'new_token');
      expect(asks()).toBe(true);
      await typeInto(name, '');
      expect(asks()).toBe(false);
      await typeInto(value, FAKE_VALUE);
      expect(asks()).toBe(true);
      expect(document.documentElement.innerHTML).not.toContain(FAKE_VALUE);
      expect(JSON.stringify(window.history.state)).toBe(before);
      await typeInto(name, 'new_token');
      await interact(() => {
        q<HTMLButtonElement>(form, 'button[type=submit]').click();
      });
      await settle();
      expect(asks()).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });

  it('S4 never puts the typed value in the value attribute of the field, the markup or a DOM snapshot', async () => {
    const { client } = daemon();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      const form = q(mounted.container, 'form');
      const value = q<HTMLInputElement>(form, 'input[type=password]');
      await typeInto(q(form, 'input:not([type=password])'), 'NEW_TOKEN');
      await typeInto(value, FAKE_VALUE);
      // Typed, and Save is ready: the field holds it, but only as its live value, never as the `value` attribute.
      expect(value.value).toBe(FAKE_VALUE);
      expect(q<HTMLButtonElement>(form, 'button[type=submit]').disabled).toBe(false);
      expect(value.getAttribute('value')).toBeNull();
      expect(value.outerHTML).not.toContain(FAKE_VALUE);
      expect(mounted.container.innerHTML).not.toContain(FAKE_VALUE);
      // A re-render while it is typed (the name changes) does not sync it into the markup either.
      await typeInto(q(form, 'input:not([type=password])'), 'OTHER_TOKEN');
      expect(value.value).toBe(FAKE_VALUE);
      expect(value.getAttribute('value')).toBeNull();
      expect(mounted.container.innerHTML).not.toContain(FAKE_VALUE);
    } finally {
      await mounted.unmount();
    }
  });

  it('S4 keeps Save disabled and says so while the typed value is too short, without holding it', async () => {
    const { client } = daemon();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      const form = q(mounted.container, 'form');
      await typeInto(q(form, 'input:not([type=password])'), 'NEW_TOKEN');
      await typeInto(q(form, 'input[type=password]'), 'x');
      expect(q<HTMLButtonElement>(form, 'button[type=submit]').disabled).toBe(true);
      expect(form.textContent).toContain('At least');
    } finally {
      await mounted.unmount();
    }
  });

  it('S4 replaces a secret by naming it, saying it is a replacement, and shows it as changed', async () => {
    const { client, calls } = daemon();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      await click(button(mounted.container, 'Replace ANTHROPIC_KEY'));
      const form = q(mounted.container, 'form');
      await typeInto(q(form, 'input[type=password]'), FAKE_VALUE);
      expect(form.textContent).toContain('ANTHROPIC_KEY already exists — saving replaces it.');
      await interact(() => {
        q<HTMLButtonElement>(form, 'button[type=submit]').click();
      });
      await settle();
      expect(calls.some(each => each.route === 'POST /v1/secrets')).toBe(true);
      expect(q(mounted.container, '[data-secret="ANTHROPIC_KEY"]').textContent).toContain('changed 2026-08-06');
    } finally {
      await mounted.unmount();
    }
  });

  it('S4 one click on Delete asks first, names the secret and what uses it, and deletes nothing', async () => {
    const { client, calls } = daemon();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      await click(button(mounted.container, 'Delete ANTHROPIC_KEY'));
      await settle();
      expect(removals(calls)).toHaveLength(0);
      expect(q(mounted.container, '[data-secret="ANTHROPIC_KEY"]')).toBeDefined();
      const words = dialog().textContent ?? '';
      expect(words).toContain('Delete ANTHROPIC_KEY?');
      expect(words).toContain('${secret:ANTHROPIC_KEY}');
      expect(words).toContain('stops working');
      expect(words).toContain('agentEnvironment.API_KEY');
      expect(words).not.toContain(FAKE_VALUE);
      // Cancel is where focus rests, so a stray Enter keeps the secret.
      expect(document.activeElement).toBe(q(document.body, '[data-secret-delete-cancel]'));
    } finally {
      await mounted.unmount();
    }
  });

  it('S4 confirming the delete removes the secret by its name and the list no longer shows it', async () => {
    const { client, calls } = daemon();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      await click(button(mounted.container, 'Delete ANTHROPIC_KEY'));
      await click(q(document.body, '[data-secret-delete-confirm]'));
      await settle();
      expect(removals(calls)).toHaveLength(1);
      expect(removals(calls)[0]).toMatchObject({ init: { params: { name: 'ANTHROPIC_KEY' } } });
      expect(mounted.container.querySelector('[data-secret]')).toBeNull();
      expect(q(mounted.container, '[data-testid="secrets-empty"]').textContent).toContain('No secrets');
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('B5-24 the Delete box stays open and shows it is working while the daemon answers, and a second press sends once', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => (release = resolve));
    const { client, calls } = recordingClient(async (route, init) => {
      if (route === 'GET /v1/secrets') return list([{ name: 'ANTHROPIC_KEY', createdAt: CREATED, updatedAt: CHANGED }]);
      if (route === 'DELETE /v1/secrets/:name') {
        await gate;
        return { name: init?.params?.name, removed: true };
      }
      throw new Error(`unexpected ${route}`);
    });
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      await click(button(mounted.container, 'Delete ANTHROPIC_KEY'));
      const confirm = q<HTMLButtonElement>(document.body, '[data-secret-delete-confirm]');
      await click(confirm);
      expect(confirm.getAttribute('aria-busy')).toBe('true');
      expect(confirm.getAttribute('aria-disabled')).toBe('true');
      expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
      await click(confirm);
      release();
      await settle();
      expect(removals(calls)).toHaveLength(1);
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('S4 Cancel and Escape both keep the secret', async () => {
    const { client, calls } = daemon();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      await click(button(mounted.container, 'Delete ANTHROPIC_KEY'));
      await click(q(document.body, '[data-secret-delete-cancel]'));
      await settle();
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      await click(button(mounted.container, 'Delete ANTHROPIC_KEY'));
      await press(document.body, 'Escape');
      await settle();
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(removals(calls)).toHaveLength(0);
      expect(q(mounted.container, '[data-secret="ANTHROPIC_KEY"]')).toBeDefined();
    } finally {
      await mounted.unmount();
    }
  });

  it('S4 clears the value field when the page is hidden', async () => {
    const { client } = daemon();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    const original = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    try {
      const value = q<HTMLInputElement>(mounted.container, 'input[type=password]');
      await typeInto(value, FAKE_VALUE);
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      await interact(() => document.dispatchEvent(new Event('visibilitychange')));
      expect(value.value).toBe('');
    } finally {
      if (original === undefined) Reflect.deleteProperty(document, 'visibilityState');
      else Object.defineProperty(document, 'visibilityState', original);
      await mounted.unmount();
    }
  });

  it('S4 says a store it could not read is unreadable, never that it is empty', async () => {
    const { client } = recordingClient(async () => {
      throw new Error('the daemon did not answer');
    });
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      expect(mounted.container.textContent).toContain('Secrets unavailable');
      expect(mounted.container.textContent).toContain('not the same as an empty store');
      expect(mounted.container.querySelector('[data-testid="secrets-empty"]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('S4 warns a damaged store is not empty and lists nothing to set over', async () => {
    const { client } = recordingClient(async () => ({
      v: 1,
      health: 'damaged',
      diagnosis: 'vault.key is missing',
      secrets: [],
      references: [],
    }));
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      expect(q(mounted.container, '[data-testid="secrets-damaged"]').textContent).toContain('It is not empty');
      expect(mounted.container.querySelector('[data-testid="secrets-empty"]')).toBeNull();
    } finally {
      await mounted.unmount();
    }
  });

  it('says when the "In every terminal" marks could not be read, and still lists the secrets', async () => {
    const stamp = '2026-01-01T00:00:00.000Z';
    const { client } = recordingClient(async () => ({
      v: 1,
      health: 'ready',
      marksProblem: 'The "In every terminal" marks could not be read, so none is shown.',
      secrets: [{ name: 'GITHUB_TOKEN', createdAt: stamp, updatedAt: stamp }],
      references: [],
    }));
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      expect(mounted.container.textContent).toContain('marks could not be read');
      expect(mounted.container.querySelector('[data-secret="GITHUB_TOKEN"]')).not.toBeNull();
    } finally {
      await mounted.unmount();
    }
  });
});

describe('the Secrets page: In every terminal', () => {
  const WARNING = 'Every ferret can read these. They share your user.';

  /** A daemon with one secret that remembers its mark; `refuse` makes turning it on fail the way a cancelled passkey does. */
  function marking(refuse = false) {
    let marked = false;
    return recordingClient(async (route, init) => {
      if (route === 'GET /v1/secrets')
        return list([
          { name: 'GITHUB_TOKEN', createdAt: CREATED, updatedAt: CHANGED, ...(marked ? { everyTerminal: true } : {}) },
        ]);
      if (route === 'PUT /v1/secrets/:name/every-terminal') {
        if (refuse)
          throw Object.assign(new Error('to put a secret in every terminal from this device, confirm with a passkey'), {
            status: 403,
            code: 'grant_step_up_required',
          });
        marked = true;
        return { name: init?.params?.name, everyTerminal: true };
      }
      if (route === 'DELETE /v1/secrets/:name/every-terminal') {
        marked = false;
        return { name: init?.params?.name, everyTerminal: false };
      }
      throw new Error(`unexpected ${route}`);
    });
  }

  const box = (root: ParentNode) => q<HTMLInputElement>(root, 'input[data-every-terminal="GITHUB_TOKEN"]');

  it('shows the plain warning beside the mark whether it is off or on, and the mark starts off', async () => {
    const { client } = marking();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      const row = q(mounted.container, '[data-secret="GITHUB_TOKEN"]');
      expect(row.textContent).toContain('In every terminal');
      expect(row.textContent).toContain(WARNING);
      expect(box(row).checked).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });

  it('turning it on asks the daemon to mark that name and shows it on; turning it off unmarks it', async () => {
    const { client, calls } = marking();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      await click(box(mounted.container));
      await settle();
      expect(box(mounted.container).checked).toBe(true);
      await click(box(mounted.container));
      await settle();
      expect(box(mounted.container).checked).toBe(false);
      const marks = calls.filter(each => each.route.endsWith('/every-terminal'));
      expect(marks.map(each => [each.route, each.init?.params])).toEqual([
        ['PUT /v1/secrets/:name/every-terminal', { name: 'GITHUB_TOKEN' }],
        ['DELETE /v1/secrets/:name/every-terminal', { name: 'GITHUB_TOKEN' }],
      ]);
    } finally {
      await mounted.unmount();
    }
  });

  it('a mark the daemon paused because the secret has limits says so beside the switch, and the switch still turns it off', async () => {
    const { client, calls } = recordingClient(async (route, init) => {
      if (route === 'GET /v1/secrets')
        return list([
          {
            name: 'GITHUB_TOKEN',
            createdAt: CREATED,
            updatedAt: CHANGED,
            everyTerminal: true,
            everyTerminalPaused: true,
          },
        ]);
      if (route === 'DELETE /v1/secrets/:name/every-terminal')
        return { name: init?.params?.name, everyTerminal: false };
      throw new Error(`unexpected ${route}`);
    });
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      const row = q(mounted.container, '[data-secret="GITHUB_TOKEN"]');
      expect(row.textContent).toContain('Paused: has limits');
      expect(box(row).checked).toBe(true);
      await click(box(mounted.container));
      await settle();
      expect(calls.some(each => each.route === 'DELETE /v1/secrets/:name/every-terminal')).toBe(true);
    } finally {
      await mounted.unmount();
    }
  });

  it('a refused turn-on says why and leaves the mark off', async () => {
    const { client } = marking(true);
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      await click(box(mounted.container));
      await settle();
      expect(mounted.container.textContent).toContain('confirm with a passkey');
      expect(box(mounted.container).checked).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });
});

describe('the Secrets page across scopes', () => {
  const PROJECT = '11111111-1111-4111-8111-111111111111';
  const at = { createdAt: CREATED, updatedAt: CHANGED };

  /** One name on three layers, a ferret one the owner has not kept. */
  function layered() {
    let kept = false;
    return recordingClient(async route => {
      if (route === 'GET /v1/secrets')
        return {
          v: 1,
          health: 'ready',
          references: [],
          secrets: [
            { name: 'API_KEY', ...at },
            { name: 'API_KEY', ...at, scope: 'project', scopeId: PROJECT, hides: ['machine'] },
            {
              name: 'API_KEY',
              ...at,
              scope: 'ferret',
              scopeId: 'mxferret1',
              hides: ['machine', 'project'],
              ...(kept ? { kept: true } : {}),
            },
          ],
        };
      if (route === 'POST /v1/secrets/:name/keep') {
        kept = true;
        return { name: 'API_KEY', kept: true };
      }
      if (route === 'DELETE /v1/secrets/:name') return { name: 'API_KEY', removed: true };
      throw new Error(`unexpected ${route}`);
    });
  }

  it('shows each row’s layer and what it hides, one row per scope even for one name', async () => {
    const { client } = layered();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      const rows = [...mounted.container.querySelectorAll('[data-secret="API_KEY"]')];
      expect(rows.map(row => row.getAttribute('data-secret-scope'))).toEqual(['machine', 'project', 'ferret']);
      expect(rows[0]?.textContent).toContain('Machine');
      expect(rows[1]?.textContent).toContain('Project 11111111');
      expect(rows[1]?.textContent).toContain('Project value hides the machine value.');
      expect(rows[2]?.textContent).toContain('Ferret value hides the machine and project value.');
      // A narrower value is set with `fy secret set --project|--ferret`: only the machine's can be replaced here.
      const replaces = [...mounted.container.querySelectorAll('button')].filter(each =>
        (each.getAttribute('aria-label') ?? '').startsWith('Replace'),
      );
      expect(replaces).toHaveLength(1);
    } finally {
      await mounted.unmount();
    }
  });

  it('Keep is offered on a ferret secret only, and sends that row’s own key', async () => {
    const { client, calls } = layered();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      const keeps = [...mounted.container.querySelectorAll('button')].filter(each =>
        (each.getAttribute('aria-label') ?? '').startsWith('Keep'),
      );
      expect(keeps).toHaveLength(1);
      await click(must(keeps[0], 'keep'));
      await settle();
      expect(calls.find(call => call.route === 'POST /v1/secrets/:name/keep')?.init).toEqual({
        params: { name: 'ferret:mxferret1:API_KEY' },
      });
      expect(mounted.container.textContent).toContain('Ferret mxferret · kept');
      expect(
        [...mounted.container.querySelectorAll('button')].some(each =>
          (each.getAttribute('aria-label') ?? '').startsWith('Keep'),
        ),
      ).toBe(false);
    } finally {
      await mounted.unmount();
    }
  });

  it('Delete on a project row removes that scope’s value, never the machine’s of the same name', async () => {
    const { client, calls } = layered();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      await click(button(mounted.container, `Delete API_KEY (Project 11111111)`));
      await settle();
      await click(q(dialog(), '[data-secret-delete-confirm]'));
      await settle();
      expect(removals(calls).map(call => call.init)).toEqual([{ params: { name: `project:${PROJECT}:API_KEY` } }]);
    } finally {
      await mounted.unmount();
    }
  });
});

describe('the Secrets page: per-secret limits', () => {
  /** A daemon whose one secret is limited to one host; it answers a save by narrowing, and a widening as held. */
  function limited() {
    let hosts: string[] = ['api.anthropic.com'];
    let held: string[] = [];
    return recordingClient(async (route, init) => {
      if (route === 'GET /v1/secrets')
        return {
          ...list([{ name: 'ANTHROPIC_KEY', createdAt: CREATED, updatedAt: CHANGED }]),
          limits: [
            { name: 'ANTHROPIC_KEY', hosts, programs: [], suggestedHosts: [], ...(held.length > 0 ? { held } : {}) },
          ],
        };
      if (route === 'PUT /v1/secrets/:name/limits') {
        const asked = ((init?.body ?? {}) as { hosts?: string[] }).hosts ?? hosts;
        if (asked.some(host => !hosts.includes(host))) held = ['ANTHROPIC_KEY: hosts evil.example added to the limit'];
        else hosts = asked;
        return { name: 'ANTHROPIC_KEY', hosts, programs: [], held };
      }
      throw new Error(`unexpected ${route}`);
    });
  }

  it('W2-3 shows what a secret is limited to, and saving a narrower list sends only the lists', async () => {
    const { client, calls } = limited();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      expect(q(mounted.container, '[data-secret-limits-summary]').textContent).toContain('only to api.anthropic.com');
      await click(button(mounted.container, 'Limits for ANTHROPIC_KEY'));
      const hosts = q<HTMLTextAreaElement>(document.body, '[data-secret-limits] textarea');
      expect(hosts.value).toBe('api.anthropic.com');
      expect(document.body.textContent).toContain('can still send the value anywhere');
      await typeIntoArea(hosts, '');
      await click(q(document.body, '[data-secret-limits-save]'));
      await settle();
      const puts = calls.filter(each => each.route === 'PUT /v1/secrets/:name/limits');
      expect(puts).toHaveLength(1);
      expect(puts[0]).toMatchObject({ init: { params: { name: 'ANTHROPIC_KEY' }, body: { hosts: [], programs: [] } } });
      expect(JSON.stringify(calls)).not.toContain(FAKE_VALUE);
    } finally {
      await mounted.unmount();
    }
  });

  it('W2-3 says a widening waits while the tighter limits stay on screen, and one Decide opens its Request', async () => {
    const { client } = limited();
    noteClientDaemon(client, 'vault-machine');
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      await click(button(mounted.container, 'Limits for ANTHROPIC_KEY'));
      await typeIntoArea(
        q<HTMLTextAreaElement>(document.body, '[data-secret-limits] textarea'),
        'api.anthropic.com\nevil.example',
      );
      await click(q(document.body, '[data-secret-limits-save]'));
      await settle();
      expect(q(document.body, '[data-secret-limits-held]').textContent).toContain('evil.example');
      expect(q(mounted.container, '[data-secret-limits-summary]').textContent).toContain('only to api.anthropic.com');
      expect(q(mounted.container, '[data-secret-limits-summary]').textContent).toContain('waits for the owner');
      await interact(() => publishHeldFiles('vault-machine', new Map([['vault-limits/ANTHROPIC_KEY.yaml', 'A3']])));
      expect(mounted.container.querySelectorAll('[data-held-decide]')).toHaveLength(1);
      await click(q(mounted.container, '[data-held-decide-button]'));
      expect(requestOpens.take('vault-machine')).toBe('A3');
      await interact(() => publishHeldFiles('vault-machine', undefined));
    } finally {
      await mounted.unmount();
    }
  });
});

/** Types into a controlled React textarea: the native setter of the textarea, then `input`. */
async function typeIntoArea(element: HTMLTextAreaElement, value: string): Promise<void> {
  await interact(() => {
    must(Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set, 'a value setter').call(
      element,
      value,
    );
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('the Secrets page: limits belong to the scoped secret a row is', () => {
  const PROJECT = '11111111-1111-4111-8111-111111111111';
  const at = { createdAt: CREATED, updatedAt: CHANGED };

  /** One name on two layers: the machine one limited to one host, the project one (which hides it) to another. */
  function layered() {
    return recordingClient(async route => {
      if (route === 'GET /v1/secrets')
        return {
          v: 1,
          health: 'ready',
          references: [],
          secrets: [
            { name: 'API_KEY', ...at },
            { name: 'API_KEY', ...at, scope: 'project', scopeId: PROJECT, hides: ['machine'] },
          ],
          limits: [
            { name: 'API_KEY', hosts: ['machine.example'], programs: [], suggestedHosts: [] },
            {
              name: 'API_KEY',
              scope: 'project',
              scopeId: PROJECT,
              hosts: ['api.groq.com'],
              programs: [],
              suggestedHosts: [],
            },
          ],
        };
      if (route === 'PUT /v1/secrets/:name/limits')
        return { name: 'API_KEY', scope: 'project', scopeId: PROJECT, hosts: [], programs: [], held: [] };
      throw new Error(`unexpected ${route}`);
    });
  }

  it('shows each row its own limits, and saves the project row’s under its stored key, never the machine’s', async () => {
    const { client, calls } = layered();
    const mounted = await mount(<SecretsSurface client={client} />);
    await settle();
    try {
      const summaries = [...mounted.container.querySelectorAll('[data-secret-limits-summary]')].map(
        each => each.textContent,
      );
      expect(summaries).toEqual(['Limited: only to machine.example', 'Limited: only to api.groq.com']);
      await click(button(mounted.container, 'Limits for API_KEY (Project 11111111)'));
      const hosts = q<HTMLTextAreaElement>(document.body, '[data-secret-limits] textarea');
      expect(hosts.value).toBe('api.groq.com');
      expect(document.body.textContent).toContain('Limits for API_KEY (Project 11111111)');
      await typeIntoArea(hosts, '');
      await click(q(document.body, '[data-secret-limits-save]'));
      await settle();
      const puts = calls.filter(each => each.route === 'PUT /v1/secrets/:name/limits');
      expect(puts.map(each => each.init)).toEqual([
        { params: { name: `project:${PROJECT}:API_KEY` }, body: { hosts: [], programs: [] } },
      ]);
    } finally {
      await mounted.unmount();
    }
  });
});
