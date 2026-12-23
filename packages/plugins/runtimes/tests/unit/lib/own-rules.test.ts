import { describe, expect, it } from 'bun:test';
import type { LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import {
  ALWAYS_ON_SECTIONS,
  BROWSER_INSTRUCTION,
  FERRET_SECTIONS,
  PACK_ROUTING_ENV,
} from '../../../daemon/lib/account/fixed-layer.ts';
import { BROWSER_RULE_ID, NOT_SAID_AT_LAUNCH, ownRuleId, ownRuleParts } from '../../../daemon/lib/own-rules.ts';

type Spec = Parameters<LaunchPartSource['parts']>[0];

const FY = 'fy';
const env = (values: Record<string, string>): LaunchPart => ({ kind: 'env', env: values });

/** What the source says for a launch: the record's role and mode, and the switches the other sources set. */
async function ask(
  who: { role?: 'lead' | 'helper'; parent?: string; mode?: 'interactive' | 'auto' },
  ...others: readonly LaunchPart[]
): Promise<readonly { id: string; text: string }[]> {
  const spec = { role: who.role ?? 'lead', parent: who.parent, mode: who.mode } as unknown as Spec;
  const parts = await ownRuleParts(FY).after?.(spec, others);
  return (parts ?? []).flatMap(part => (part.kind === 'instruction' ? [{ id: part.id, text: part.text }] : []));
}

const ids = (parts: readonly { id: string }[]): string[] => parts.map(part => part.id);

describe("Ferretry's own rules as launch parts", () => {
  it('say nothing in the first step: they wait for the other sources', async () => {
    expect(await ownRuleParts(FY).parts({} as unknown as Spec)).toEqual([]);
  });

  it('walk every section of the wrapper: always-on ones for everybody, the sub-ferret one for a helper', async () => {
    const lead = await ask({});
    const helper = await ask({ role: 'helper' });

    for (const section of ALWAYS_ON_SECTIONS(FY, false))
      expect(lead).toContainEqual({ id: ownRuleId(section.id), text: section.text });
    expect(ids(lead)).not.toContain(ownRuleId('sub-ferret'));
    for (const section of ALWAYS_ON_SECTIONS(FY, true))
      expect(helper).toContainEqual({ id: ownRuleId(section.id), text: section.text });
    expect(ids(helper)).toContain(ownRuleId('sub-ferret'));
    // A ferret with a parent is a helper whatever its role says (the record's own rule).
    expect(ids(await ask({ role: 'lead', parent: 'parent-1' }))).toContain(ownRuleId('sub-ferret'));
  });

  it('say each per-ferret section when its switch is 1 and not when it is 0 or absent; the agenda text is never said', async () => {
    for (const section of FERRET_SECTIONS(FY)) {
      const said = !NOT_SAID_AT_LAUNCH.includes(section.id);
      const on = await ask({ mode: 'auto' }, env({ [section.env]: '1' }));
      const off = await ask({ mode: 'auto' }, env({ [section.env]: '0' }));
      const absent = await ask({ mode: 'auto' });

      expect(ids(on).includes(ownRuleId(section.id)), `${section.id} on`).toBe(said);
      expect(ids(off), `${section.id} off`).not.toContain(ownRuleId(section.id));
      expect(ids(absent), `${section.id} absent`).not.toContain(ownRuleId(section.id));
      if (said) expect(on.find(part => part.id === ownRuleId(section.id))?.text).toBe(section.text);
    }
  });

  it('keep a section nobody listed from being forgotten: every section is said or named as not said', () => {
    for (const section of FERRET_SECTIONS(FY))
      expect(['hypermedia', 'pack', ...NOT_SAID_AT_LAUNCH]).toContain(section.id);
  });

  it('say the browser rule always, with the stealth words only when the switch is 1', async () => {
    const off = (await ask({})).find(part => part.id === BROWSER_RULE_ID);
    const on = (await ask({}, env({ FY_BROWSER_STEALTH: '1' }))).find(part => part.id === BROWSER_RULE_ID);
    const odd = (await ask({}, env({ FY_BROWSER_STEALTH: 'yes' }))).find(part => part.id === BROWSER_RULE_ID);

    expect(off?.text).toBe(BROWSER_INSTRUCTION.off);
    expect(on?.text).toBe(BROWSER_INSTRUCTION.on);
    expect(odd?.text).toBe(BROWSER_INSTRUCTION.off);
  });

  it('give hypermedia to an interactive ferret by default, and let the owner switch win either way', async () => {
    expect(ids(await ask({ mode: 'interactive' }))).toContain(ownRuleId('hypermedia'));
    expect(ids(await ask({ mode: 'auto' }))).not.toContain(ownRuleId('hypermedia'));
    expect(ids(await ask({}))).not.toContain(ownRuleId('hypermedia'));
    expect(ids(await ask({ mode: 'interactive' }, env({ FY_HYPERMEDIA: '0' })))).not.toContain(ownRuleId('hypermedia'));
    expect(ids(await ask({ mode: 'auto' }, env({ FY_HYPERMEDIA: '1' })))).toContain(ownRuleId('hypermedia'));
  });

  it('add the routing line to Pack mode, without quotes, backslashes or control characters', async () => {
    const pack = FERRET_SECTIONS(FY).find(section => section.id === 'pack')?.text ?? '';
    const plain = await ask({}, env({ FY_PACK: '1' }));
    const routed = await ask(
      {},
      env({ FY_PACK: '1' }),
      env({ [PACK_ROUTING_ENV]: 'Routing: use "fast"\\ models\u0001\u007f only' }),
    );
    const none = await ask({}, env({ FY_PACK: '1', [PACK_ROUTING_ENV]: '' }));

    expect(plain.find(part => part.id === ownRuleId('pack'))?.text).toBe(pack);
    expect(none.find(part => part.id === ownRuleId('pack'))?.text).toBe(pack);
    expect(routed.find(part => part.id === ownRuleId('pack'))?.text).toBe(`${pack}\nRouting: use fast models only`);
  });

  it('read the switches the way the pane does: the last env part wins', async () => {
    const parts = await ask({ mode: 'auto' }, env({ FY_PACK: '0' }), env({ FY_PACK: '1' }));

    expect(ids(parts)).toContain(ownRuleId('pack'));
  });

  it('say each section once, in the wrapper order, before anything of the person', async () => {
    const parts = await ask({ role: 'helper', mode: 'interactive' }, env({ FY_PACK: '1' }));

    expect(ids(parts)).toEqual([
      'ferretry-tools',
      'ferretry-settings',
      'ferretry-sub-ferret',
      'ferretry-browser',
      'ferretry-hypermedia',
      'ferretry-pack',
    ]);
    expect(new Set(ids(parts)).size).toBe(parts.length);
  });
});
