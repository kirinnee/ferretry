import type { ChannelView, RuntimeCatalog, RuntimeView, StackView } from '../../../contract/index.ts';
import { disabledWords, indent, listOrNone, unavailable } from '../fleet/account-render.ts';
import { harnessName } from '../../../contract/harness-words.ts';

const kind = (runtime: RuntimeView): string => runtime.harnessDisplayName ?? harnessName(runtime.harness);

/** The name the owner gave a runtime with its stored name beside it; the stored name alone when it has none. */
const named = (runtime: RuntimeView): string =>
  runtime.label === undefined ? runtime.name : `${runtime.label} (${runtime.name})`;

const login = (runtime: RuntimeView): string => {
  const word = runtime.credential.status;
  const needsKey = word === 'needs_sign_in' && runtime.credential.store === 'environment';
  const status = word === undefined ? '' : ` (${needsKey ? 'needs a key' : word.replace(/_/gu, ' ')})`;
  return `${runtime.credential.label ?? runtime.credential.id}${status}`;
};

/** The Runtimes tab in a terminal. */
export function renderRuntimeList(catalog: RuntimeCatalog, binaryName: string): string {
  if (catalog.runtimes.length === 0) {
    return `No runtimes yet. Set this machine up with \`${binaryName} onboard\`, or add one with \`${binaryName} runtime add\`.`;
  }
  const lines: string[] = [];
  for (const runtime of catalog.runtimes) {
    lines.push(
      `${named(runtime)}  ${kind(runtime)}  — ${disabledWords(runtime.disabled) ?? unavailable(runtime.launch) ?? 'ready to launch'}`,
      ...indent([`Login: ${login(runtime)} · Profile: ${runtime.profile}`]),
    );
  }
  return lines.join('\n');
}

/** A profile's stack for one harness: what applies, what is skipped, and what overrides what. */
export function renderStack(stack: StackView): string[] {
  const reason = unavailable(stack.available);
  return [
    ...(reason === undefined ? [] : [reason]),
    `Applies, oldest first: ${listOrNone(stack.applied)}`,
    ...stack.skipped.map(skipped => `Skipped: ${skipped.sentence}`),
    ...stack.partial.map(partial => `Partly supported: ${partial.reference} — ${partial.reason}`),
    ...stack.conflicts.map(conflict => `Overrides: ${conflict.sentence}`),
  ];
}

/** How its replies are talked to: what runs now, what was asked for, and the plain line when there is nothing to switch. */
const repliesLine = (channel: ChannelView): string => {
  if (channel.replies.control === 'line') return `Replies: ${channel.replies.line}`;
  // A conditional default is not "Live (default)": the launch has a gate the view cannot see, so say the condition.
  if (channel.asked === 'default' && channel.replies.defaultCondition !== undefined)
    return `Replies: default — ${channel.replies.defaultCondition}`;
  const now = channel.resolved === 'protocol' ? 'Live' : 'Normal';
  const asked = channel.asked === 'default' ? 'default' : `set to ${channel.asked}`;
  return `Replies: ${now} (${asked})${channel.why === undefined ? '' : ` — ${channel.why}`}`;
};

/** One runtime: its login, its profile's stack, its models and, for an agent, the fixed layer. */
export function renderRuntime(runtime: RuntimeView): string {
  const lines = [
    `${named(runtime)}  ${kind(runtime)}`,
    ...indent([
      `Launch: ${unavailable(runtime.launch) ?? 'ready'}`,
      ...(runtime.disabled === undefined
        ? []
        : [`Switch: ${disabledWords(runtime.disabled)} (on its ${runtime.disabled.source})`]),
      `Login: ${login(runtime)}`,
      `Profile: ${runtime.profile}`,
      ...(runtime.channel === undefined ? [] : [repliesLine(runtime.channel)]),
      ...renderStack(runtime.stack).map(line => `  ${line}`),
    ]),
  ];
  const models = runtime.modelSet;
  if (models.source === 'harness-default') lines.push(...indent([`Models: the ${kind(runtime)} default`]));
  else {
    const offered = models.models.map(model =>
      model.available ? model.id : `${model.id} (not available on this login)`,
    );
    lines.push(
      ...indent([
        `Models (${models.name}): ${offered.join(', ')}`,
        `Starts with: ${models.default ?? 'none of them is available on this login'}`,
        ...(models.note === undefined ? [] : [models.note]),
      ]),
    );
  }
  if (runtime.fixedLayer !== undefined) {
    lines.push(
      ...indent([
        `Added last because Ferretry launches it as an agent (agent permissions: ${runtime.fixedLayer.agentPermissions}):`,
        ...runtime.fixedLayer.entries.map(entry => `  ${entry.key} = ${entry.value}`),
        ...runtime.fixedLayer.overridden.map(entry => `  ${entry.sentence}`),
      ]),
    );
  }
  if (runtime.sameAs.length > 0) lines.push(...indent([`Same login and profile as: ${runtime.sameAs.join(', ')}`]));
  return lines.join('\n');
}
