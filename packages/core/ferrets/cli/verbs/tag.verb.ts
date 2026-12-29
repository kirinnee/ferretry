import type { VerbInvocation } from '@ferretry/kernel/manifest';
import { TagController, type TagFlags } from '../lib/session/tag-controller.ts';
import { text } from '../lib/verb-io.ts';
import { defineVerbs } from './context.ts';

// `fy tag add|rm|ls`: the ferret this runs inside unless `-s` names one.
export default defineVerbs(({ api, environment, verb, json }) => {
  const tags = (work: (controller: TagController, invocation: VerbInvocation, flags: TagFlags) => Promise<void>) =>
    verb(async (invocation, presenter) => {
      const session = text(invocation, 'session', 's');
      const flags: TagFlags = { ...(session === undefined ? {} : { session }), ...json(invocation) };
      await work(new TagController(api, presenter, environment.callerSessionId), invocation, flags);
    });
  return {
    'tag add <tag...>': tags(
      async (controller, invocation, flags) => await controller.change({ add: invocation.args }, flags),
    ),
    'tag rm <tag...>': tags(
      async (controller, invocation, flags) => await controller.change({ remove: invocation.args }, flags),
    ),
    'tag ls': tags(async (controller, _invocation, flags) => await controller.list(flags)),
  };
});
