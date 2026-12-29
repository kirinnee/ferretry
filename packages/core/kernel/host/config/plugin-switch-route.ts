/**
 * `POST /v1/plugins/switch`: turn one plugin on or off from a screen, by the SAME rules `fy plugin on|off` follows
 * (`planSwitch` and `switchedPluginsText`, the kernel contract's one reading) and through the SAME door as
 * `PUT /v1/config/file` for `plugins.yaml`: Gate's per-file verdict (`configAccess`), the one config writer, the
 * same loosening rule. There is no second writer and no second opinion about what a switch means.
 *
 * TURNING ONE ON LOOSENS. From a paired device it needs a passkey proved for that act, and this route ASKS for it before
 * anything is written: it answers the same `403` (`loosen-config`) `POST /v1/config/confirm` answers, so the shell shows its
 * passkey prompt and sends the press again, and the switch is in effect at once. An unlock is not that proof. The press is
 * held only when something ELSE already waits in the file (a yes to the whole text would be a yes to a line nobody read); it is
 * then claimed as the person's own save, as `PUT /v1/config/file` claims itself. An edit of the FILE is not this route's: a
 * hand edit or a ferret's stays held.
 *
 * The daemon picks its plugins at boot, so a written file changes nothing until it restarts: the answer says whether
 * what the daemon runs now differs from what the file now says (`restartNeeded`).
 */
import { parseBody } from '../../contract/body.ts';
import { ApiError, type ApiResponse, jsonResponse } from '../../contract/http.ts';
import {
  buildPluginGraph,
  type GraphSubject,
  inEffectSays,
  PLUGIN_SWITCH_NEEDS_CONFIRM,
  PluginSwitchBodySchema,
  type PluginSwitchAnswer,
  type SwitchRefusal,
  planSwitch,
  simpleModeOf,
  simpleModePlan,
  switchedPluginsText,
} from '../../contract/plugin-switch.ts';
import type { ConfigFilesWriter } from '../../contract/ports.ts';
import type { RouteHandler } from '../../contract/route.ts';
import { type ConfigRouteSources, configAccess } from './routes.ts';

/** `plugins.yaml`, the one file a switch writes. */
export const PLUGINS_FILE = 'plugins.yaml';

/** A plugin the switch can name: its tokens for who-needs-whom, its title for the sentences, and whether it is core. */
export interface SwitchableManifest extends GraphSubject {
  readonly title: string;
  readonly core: boolean;
  readonly chatSet?: boolean;
  readonly startsOff?: boolean;
}

/** The refusal of a switch the plan does not allow as it was asked. */
function refusedSwitch(refusal: SwitchRefusal, manifests: readonly SwitchableManifest[]): ApiResponse {
  if (refusal.kind === 'core')
    throw new ApiError(400, `${refusal.title} is a core piece; core pieces cannot be turned on or off`, 'core_plugin');
  const names = titleList(manifests, refusal.ids);
  return jsonResponse(
    {
      error:
        refusal.kind === 'needed-by'
          ? `${refusal.title} is needed by ${names}; turning it off stops them too`
          : `${refusal.title} needs ${names}, which ${refusal.ids.length === 1 ? 'is' : 'are'} off`,
      code: PLUGIN_SWITCH_NEEDS_CONFIRM[refusal.kind],
      ids: refusal.ids,
    },
    409,
  );
}

export interface PluginSwitchSources extends ConfigRouteSources {
  /** Every plugin this daemon has compiled in, on or off. */
  manifests(): readonly SwitchableManifest[];
  /** Whether the daemon runs a plugin now; `undefined` when it holds none by that id. */
  running(id: string): boolean | undefined;
}

/** What a yes is told when something else already waits in the file: a yes to one thing is never a yes to another. */
export const OTHER_CHANGE_WAITS = 'Another change to the plugins waits for your OK. Decide that one first.';

/** The titles of these plugins as a sentence: "Board, Agenda and Voice". */
export const titleList = (manifests: readonly SwitchableManifest[], ids: readonly string[]): string => {
  const titles = ids.map(id => manifests.find(manifest => manifest.id === id)?.title ?? id);
  return titles.length < 2
    ? (titles[0] ?? '')
    : `${titles.slice(0, -1).join(', ')} and ${titles[titles.length - 1] ?? ''}`;
};

/** What one switch is asked to do: the plugins, the way, and what the person said yes to beside them. */
export interface SwitchAct {
  readonly ids: readonly string[];
  readonly to: 'on' | 'off';
  readonly withDependents: boolean;
  readonly withNeeds: boolean;
  /**
   * The yes to a FERRET'S ask (`plugin-asks.ts`): `plugins.yaml` must still be the version the card was drawn over, nothing else may wait
   * in it, and the passkey a loosening asks for is asked whichever way the switch goes. A press in Settings has none of this.
   */
  readonly asked?: { readonly etag: string };
}

/**
 * Turns plugins on or off for a person: THE ONE WAY, for a press in Settings and for the yes to a ferret's ask alike (the same judge, the
 * same writer, the same words).
 */
export function pluginSwitcher(sources: PluginSwitchSources): (act: SwitchAct) => Promise<ApiResponse> {
  const access = configAccess(sources);
  return async request => {
    const manifests = sources.manifests();
    const written: string[] = [];
    const shownIds: string[] = [];
    for (const id of request.ids) {
      const subject = manifests.find(manifest => manifest.id === id);
      if (subject === undefined) throw new ApiError(404, `there is no plugin ${id}`, 'unknown_plugin');
      const one = planSwitch({
        subject,
        to: request.to,
        graph: buildPluginGraph(manifests),
        running: sources.running,
        withDependents: request.withDependents,
        withNeeds: request.withNeeds,
      });
      if (one.kind === 'refused') return refusedSwitch(one.refusal, manifests);
      written.push(...one.ids.filter(each => !written.includes(each)));
      shownIds.push(...one.shown.filter(each => !shownIds.includes(each)));
    }
    const plan = { ids: written, shown: shownIds };
    const target = access.resolve(PLUGINS_FILE);
    if (target === undefined)
      throw new ApiError(503, 'this daemon has no plugins.yaml to write, so nothing was changed', 'unavailable');
    const verdict = access.judge(target, 'write');
    if (!verdict.allowed) return verdict.response;
    const writer = access.writerOrFail();
    const file = await writer.read(target);
    const asked = request.asked;
    if (asked !== undefined && file?.status.state === 'held')
      throw new ApiError(409, OTHER_CHANGE_WAITS, 'config_conflict');
    if (asked !== undefined && (file?.etag ?? '') !== asked.etag)
      throw new ApiError(409, 'plugins.yaml changed since; nothing was changed, look at it again', 'config_conflict');
    const startsOff = (id: string): boolean => manifests.find(manifest => manifest.id === id)?.startsOff === true;
    const edit = switchedPluginsText(file?.text ?? '', plan.ids, request.to, startsOff);
    if (edit.kind === 'unreadable')
      throw new ApiError(
        422,
        'plugins.yaml cannot be read as it is, so nothing was changed; fix it first (fy config check)',
        'config_invalid',
      );
    // Behind the file: what the daemon runs now is not what the file says (a hand edit, or an earlier switch). Judged
    // by the plugins written, as `fy plugin on|off` does: Board on with an `agenda: off` line starts no Agenda.
    const behind = plan.ids.some(id => sources.running(id) !== (request.to === 'on'));
    // Simple mode on: the line is written but the loader ignores it, so no restart would change a thing.
    const simple = simpleModeOf(file?.text ?? '') === true;
    const base = {
      to: request.to,
      ids: [...plan.ids],
      shown: [...plan.shown],
      ...(simple ? { simpleMode: true } : {}),
    };
    if (edit.kind === 'same') {
      // The file already says so because THIS edit is held for the owner: it is not in effect, so nothing is behind and
      // no restart would change a thing (the CLI says it waits for confirmation too). A held edit that is some other
      // change, with this switch already in the version in effect, leaves this one unchanged.
      if (
        file?.status.state === 'held' &&
        !(file.written !== undefined && inEffectSays(file.written, plan.ids, request.to, startsOff))
      )
        return jsonResponse({
          ...base,
          outcome: 'pending',
          restartNeeded: false,
          etag: file.etag,
          changes: [...file.status.sentences],
        } satisfies PluginSwitchAnswer);
      return jsonResponse({
        ...base,
        outcome: 'unchanged',
        restartNeeded: behind && !simple,
      } satisfies PluginSwitchAnswer);
    }
    // The yes to a ferret's ask takes the passkey whichever way the switch goes (off can loosen too), once, before anything is written.
    if (asked !== undefined) {
      const confirm = access.judge(target, 'confirm');
      if (!confirm.allowed) return confirm.response;
    }
    const claim = asked === undefined ? verdict.claimLoosening : undefined;
    // Gate's own request for the passkey, taken where the writer finds that the edit loosens and this call holds no proof.
    let passkeyAsked: ApiResponse | undefined;
    const mayLoosen = (): boolean => {
      // A passkey proof is taken only by an edit that really loosens, atomically (one proof, one loosening).
      if (claim?.() === true) return true;
      const confirm = access.judge(target, 'confirm');
      if (!confirm.allowed) passkeyAsked = confirm.response;
      return confirm.allowed;
    };
    // Refused rather than held, so the passkey is asked for with the file untouched; over a change that already waits the
    // writer asks nobody and holds the whole text, so there is nothing to ask a passkey for.
    const askFirst = claim !== undefined && (file === undefined || file.status.state !== 'held');
    // The person's own press: claimed before the write, because the file's state moves inside it.
    const settle = sources.held?.writing({ owner: true }, PLUGINS_FILE);
    let outcome: Awaited<ReturnType<ConfigFilesWriter['write']>> | undefined;
    try {
      outcome = await writer.write(target, edit.text, {
        confirmedLoosening: verdict.mayLoosen === true || asked !== undefined,
        // Gate admitted the call to a route that changes a file (`access.judge(target, 'write')` above refused every ferret): a person's.
        byPerson: true,
        ...(claim === undefined ? {} : { judge: mayLoosen }),
        ...(askFirst || asked !== undefined ? { refuseIfHeld: true as const } : {}),
        ...(file === undefined || !file.exists ? {} : { ifMatch: file.etag }),
      });
    } finally {
      settle?.(outcome?.kind === 'held' ? outcome.etag : undefined);
    }
    switch (outcome.kind) {
      case 'written':
        return jsonResponse({
          ...base,
          outcome: 'applied',
          restartNeeded: behind && !simple,
          etag: outcome.etag,
        } satisfies PluginSwitchAnswer);
      case 'held':
        return jsonResponse({
          ...base,
          outcome: 'pending',
          restartNeeded: false,
          etag: outcome.etag,
          changes: [...outcome.sentences],
        } satisfies PluginSwitchAnswer);
      case 'conflict':
        throw new ApiError(409, 'plugins.yaml changed while it was being written; try again', 'config_conflict');
      case 'refused':
        if (passkeyAsked !== undefined) return passkeyAsked;
        // Something began to wait in the file since it was read, so nobody was asked: read it again.
        if (outcome.reason === 'would_hold')
          throw new ApiError(409, 'plugins.yaml changed while it was being written; try again', 'config_conflict');
        throw new ApiError(
          422,
          `plugins.yaml would not check (${outcome.reason}); nothing was changed`,
          'config_invalid',
        );
    }
  };
}

export function pluginSwitchRoute(sources: PluginSwitchSources): {
  readonly 'POST /v1/plugins/switch': RouteHandler;
  readonly 'GET /v1/plugins/simple': RouteHandler;
} {
  const switchTo = pluginSwitcher(sources);
  return {
    // What turning simple mode on stops and keeps: the list the Settings confirm shows (the CLI computes the same one).
    'GET /v1/plugins/simple': async () =>
      jsonResponse(
        simpleModePlan(
          sources.manifests().map(manifest => ({ ...manifest, on: sources.running(manifest.id) === true })),
        ),
      ),
    'POST /v1/plugins/switch': async call => {
      const body = await parseBody(call.request, PluginSwitchBodySchema, { maxBytes: 4096 });
      return await switchTo({
        ids: [body.id],
        to: body.to,
        withDependents: body.withDependents === true,
        withNeeds: body.withNeeds === true,
      });
    },
  };
}
