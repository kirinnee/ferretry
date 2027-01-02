import { describe, expect, it } from 'bun:test';
import type { LaunchPart, LaunchPartSource } from '@ferretry/core-ferrets/contract';
import {
  ALWAYS_ON_SECTIONS,
  BROWSER_INSTRUCTION,
  FERRET_SECTIONS,
  launchInstructions,
  PACK_ROUTING_ENV,
} from '../../../daemon/lib/account/fixed-layer.ts';
import {
  BROWSER_RULE_ID,
  NOT_SAID_AT_LAUNCH,
  OWN_RULES_MISSING_ID,
  type OwnRulesDeps,
  ownRuleId,
  ownRuleParts as rulesWith,
  PACK_ROUTING_FAILED_ENV,
  PACK_ROUTING_MISSING_ID,
} from '../../../daemon/lib/own-rules.ts';

const warnings: string[] = [];
const ownRuleParts = (fy: string, deps: Partial<OwnRulesDeps> = {}) =>
  rulesWith(fy, {
    warn: message => warnings.push(message),
    after: (ms, fn) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    ...deps,
  });

type Spec = Parameters<LaunchPartSource['parts']>[0];

const FY = 'fy';
const env = (values: Record<string, string>): LaunchPart => ({ kind: 'env', env: values });
const shell = (values: Record<string, string>): LaunchPart => ({ kind: 'shell', name: 'devshell', env: values });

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

  it('say the same words now for a ferret that runs, from the switches it was launched with, and never the routing line', async () => {
    for (const [who, switches] of [
      [
        { role: 'lead', mode: 'interactive' },
        { FY_PACK: '1', FY_HYPERMEDIA: '1' },
      ],
      [
        { role: 'lead', mode: 'interactive' },
        { FY_PACK: '0', FY_HYPERMEDIA: '0', FY_BROWSER_STEALTH: '1' },
      ],
      [{ role: 'helper', mode: 'auto' }, { FY_PACK: '1' }],
    ] as const)
      expect(await ownRuleParts(FY).rulesNow?.({ ...who, switches })).toEqual(await ask(who, env(switches)));
    const spec = { role: 'lead' } as unknown as Spec;
    const routed = await ownRuleParts(FY).after?.(spec, [env({ FY_PACK: '1', [PACK_ROUTING_ENV]: 'Routing: small' })]);
    const pack = routed?.find(part => part.kind === 'instruction' && part.id === ownRuleId('pack'));
    expect(pack).toMatchObject({
      text: `${FERRET_SECTIONS(FY)[1]?.text}\nRouting: small`,
      rule: FERRET_SECTIONS(FY)[1]?.text,
    });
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

  it('read the switches the way the pane does: a shell part sets none, before or after a plugin env part', async () => {
    expect(ids(await ask({ mode: 'auto' }, shell({ FY_HYPERMEDIA: '1' })))).not.toContain(ownRuleId('hypermedia'));
    expect(ids(await ask({ mode: 'interactive' }, shell({ FY_HYPERMEDIA: '0' })))).toContain(ownRuleId('hypermedia'));
    expect(ids(await ask({}, shell({ FY_PACK: '1' })))).not.toContain(ownRuleId('pack'));
    expect(ids(await ask({}, env({ FY_PACK: '0' }), shell({ FY_PACK: '1' })))).not.toContain(ownRuleId('pack'));
    expect(ids(await ask({}, shell({ FY_PACK: '0' }), env({ FY_PACK: '1' })))).toContain(ownRuleId('pack'));
  });

  it('never stay silent when the rules cannot be worked out: the ferret is told, and the log says it', async () => {
    warnings.length = 0;
    const spec = { role: 'lead' } as unknown as Spec;
    const broken = ownRuleParts(FY, {
      build: () => () => {
        throw new Error('cannot read');
      },
    });

    const parts = await broken.after?.(spec, []);

    expect(parts?.map(part => (part.kind === 'instruction' ? part.id : ''))).toEqual([OWN_RULES_MISSING_ID]);
    expect(JSON.stringify(parts)).not.toContain('cannot read');
    expect(warnings).toEqual([
      "Ferretry's own rules could not be worked out for a launch: the ferret was told they are missing",
    ]);
  });

  it('say the same when the rules are too slow', async () => {
    warnings.length = 0;
    const slow = ownRuleParts(FY, {
      deadlineMs: 20,
      build: () => async () => await new Promise<readonly LaunchPart[]>(() => undefined),
    });

    const parts = await slow.after?.({ role: 'lead' } as unknown as Spec, []);

    expect(parts?.map(part => (part.kind === 'instruction' ? part.id : ''))).toEqual([OWN_RULES_MISSING_ID]);
    expect(warnings).toHaveLength(1);
  });

  it('keep Pack mode when only its routing line failed: the rest is said, and the ferret is told the line is missing', async () => {
    warnings.length = 0;

    const parts = await ask({}, env({ FY_PACK: '1', [PACK_ROUTING_FAILED_ENV]: '1' }));

    expect(ids(parts)).toContain(ownRuleId('pack'));
    expect(ids(parts)).toContain(PACK_ROUTING_MISSING_ID);
    expect(parts.find(part => part.id === ownRuleId('pack'))?.text).toBe(
      FERRET_SECTIONS(FY).find(s => s.id === 'pack')?.text,
    );
    expect(warnings).toHaveLength(1);
    expect(ids(await ask({}, env({ FY_PACK: '0', [PACK_ROUTING_FAILED_ENV]: '1' })))).not.toContain(
      PACK_ROUTING_MISSING_ID,
    );
  });

  it('tell a helper to tell its LEAD, never the owner, when the rules are missing or only the routing line is', async () => {
    const broken = ownRuleParts(FY, {
      build: () => () => {
        throw new Error('x');
      },
    });

    const all = await broken.after?.({ role: 'helper' } as unknown as Spec, []);
    const routing = await ask({ role: 'helper' }, env({ FY_PACK: '1', [PACK_ROUTING_FAILED_ENV]: '1' }));

    const allText = all?.map(part => (part.kind === 'instruction' ? part.text : '')).join('') ?? '';
    const routingText = routing.find(part => part.id === PACK_ROUTING_MISSING_ID)?.text ?? '';
    for (const text of [allText, routingText]) {
      expect(text).toContain('Tell your lead');
      expect(text).toContain('never the owner');
      expect(text).not.toContain('Tell the person');
    }
  });

  it('let a shell export of the routing keys change nothing: the plugin keys win, both are always there', async () => {
    const failed = await ask(
      {},
      shell({ FY_PACK_ROUTING: 'shell line', FY_PACK_ROUTING_FAILED: '0' }),
      env({ FY_PACK: '1', FY_PACK_ROUTING: '', [PACK_ROUTING_FAILED_ENV]: '1' }),
    );
    const fine = await ask(
      {},
      shell({ [PACK_ROUTING_FAILED_ENV]: '1' }),
      env({ FY_PACK: '1', FY_PACK_ROUTING: 'the line', [PACK_ROUTING_FAILED_ENV]: '0' }),
    );

    expect(JSON.stringify(failed)).not.toContain('shell line');
    expect(ids(failed)).toContain(PACK_ROUTING_MISSING_ID);
    expect(ids(fine)).not.toContain(PACK_ROUTING_MISSING_ID);
    expect(fine.find(part => part.id === ownRuleId('pack'))?.text).toContain('the line');
  });

  it('say exactly the sections the launch record names (launchInstructions), so a section added there cannot be forgotten here', async () => {
    const cases: { who: Parameters<typeof ask>[0]; values: Record<string, string> }[] = [
      {
        who: {},
        values: {
          FY_SESSION_MODE: 'interactive',
          FY_HYPERMEDIA: '1',
          FY_PACK: '1',
          FY_AGENDA: '1',
          FY_PACK_ROUTING: 'pick well',
        },
      },
      {
        who: { role: 'helper' as const },
        values: { FY_SUB_FERRET: '1', FY_HYPERMEDIA: '1', FY_PACK: '1', FY_AGENDA: '1', FY_BROWSER_STEALTH: '1' },
      },
      {
        who: { mode: 'auto' as const },
        values: { FY_SESSION_MODE: 'auto', FY_HYPERMEDIA: '0', FY_PACK: '0', FY_AGENDA: '0' },
      },
      { who: {}, values: { FY_HYPERMEDIA: '0', FY_PACK: '1', FY_AGENDA: '1', FY_BROWSER_STEALTH: '1' } },
    ];
    for (const { who, values } of cases) {
      const parts = await ask(who, env(values));
      const recorded = launchInstructions(FY, values).sections.filter(
        section => !NOT_SAID_AT_LAUNCH.includes(section.id),
      );
      expect(
        parts.map(part => part.id),
        JSON.stringify(values),
      ).toEqual(recorded.map(section => ownRuleId(section.id)));
      for (const section of recorded)
        expect(parts.find(part => part.id === ownRuleId(section.id))?.text.length, section.id).toBe(section.chars);
    }
  });
});
