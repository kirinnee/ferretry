/**
 * The agenda half of `fy tool need` (REG-W4b-2): ONE open ask per project and tool. A ferret's repeat is the open ask; once an ask is
 * closed (allowed, declined, withdrawn) the next need is a new ask, so a decline is not for life. The ask approves nothing by being
 * raised: the owner's answer reaches {@link import('../lib/need-apply.ts').NeedApply} before Asks marks it answered.
 */
import {
  AskRefusedError,
  type AsksApiV2,
  clipAtWord,
  clipLines,
  ferretInTitle,
  MAX_WHY,
  NOTICE_LINE_LENGTH,
  RaiseKeySchema,
} from '@ferretry/core-asks/contract/v2';
import { needKey, parseNeedKey } from '../lib/need-key.ts';
import type { ApprovalStore, NeedAsks, NeedRaised, NeedRequest, OpenNeed, OpenNeeds } from '../lib/ports.ts';

const ALL_STATES = ['open', 'answered', 'dismissed', 'archived'] as const;

/** The open permission asks are walked a page at a time, and the list stops at this many requests or pages: a read is bounded. */
const MAX_PAGES = 5;
const MAX_NEEDS = 100;

export class AsksNeeds implements NeedAsks {
  constructor(
    private readonly asks: Pick<AsksApiV2, 'raise' | 'find' | 'askedAgain'>,
    private readonly approvals: Pick<ApprovalStore, 'put'>,
  ) {}

  async raise(request: NeedRequest): Promise<NeedRaised> {
    if (request.about.join('\n').length + request.ferret.length + 12 > MAX_WHY)
      return {
        refused: 'This tool has more details than an ask can show in full; install it yourself with fy tool add.',
      };
    // A closed ask keeps its key for good, so the next free round is found by walking past the closed ones: only OPEN asks are
    // limited (by Asks, per ferret), never how many a tool and project have had in all.
    for (let round = 1; ; round += 1) {
      const key = RaiseKeySchema.parse(needKey(request.project.id, request.tool, round, request.update?.rev));
      const held = await this.asks.find({ key, state: [...ALL_STATES], limit: 1 });
      const found = held.rows[0];
      if (found?.state === 'open') {
        // Asked for again after the owner wrote on it: it is theirs to answer again.
        await this.asks.askedAgain?.(found.id).catch(() => false);
        return { ask: found.id, repeat: true };
      }
      if (found !== undefined) continue;
      try {
        // Recorded before the ask exists, so there is no ask an Allow cannot check.
        const approval = request.update?.approval ?? request.install;
        if (approval !== undefined) await this.approvals.put(key, approval);
        return { ask: await this.#raise(request, key), repeat: false };
      } catch (error) {
        if (error instanceof AskRefusedError) return { refused: error.message };
        throw error;
      }
    }
  }

  async #raise(request: NeedRequest, key: string): Promise<string> {
    const { project, tool, ferret, why, update } = request;
    const who = ferretInTitle(request.ferretName);
    const version = update?.approval.to.version ?? 'a newer version';
    return await this.asks.raise(
      {
        kind: 'permission',
        title:
          update === undefined
            ? `${who} wants the tool ${clipAtWord(tool, 12)}`
            : `${who} wants to update ${clipAtWord(tool, 10)}`,
        // The ask's page shows this and not the context, so what an Approve changes is said here, ahead of the ferret's words. Its
        // first line says what Approve does; every line after it is a point.
        why: clipLines(
          [
            update === undefined
              ? clipAtWord(`It is installed in ${project.name} once you approve.`, NOTICE_LINE_LENGTH)
              : clipAtWord(`It is updated to ${version} in ${project.name} once you approve.`, NOTICE_LINE_LENGTH),
            `- Tool: ${tool}`,
            `- Project: ${project.name}`,
            ...request.about,
            '',
            `${who} says:`,
            ...why.split(/\r\n|[\r\n\u2028\u2029]/u).map(line => `> ${line}`),
          ].join('\n'),
          MAX_WHY,
        ),
        context: ['Tool', ...request.about.map(line => `- ${line}`)].join('\n'),
        howToResolve:
          update === undefined
            ? `Approve installs ${tool} in ${project.name}; ${who} can then use it with \`fy tool run ${tool} -- …\` (once any sign-in it needs is done) and has it on its path from its next start. Reject installs nothing.`
            : `Approve updates ${tool} to ${update.approval.to.version ?? 'the newer version'} in ${project.name} only; \`fy tool undo ${tool}\` goes back. Reject changes nothing.`,
        about: { kind: 'ferret', ref: ferret },
        from: ferret,
        raisedBy: 'daemon',
      },
      { requestId: `tools.need:${crypto.randomUUID()}`, raiseKey: key },
    );
  }
}

/**
 * The other direction: the tool requests still open, newest first, names only (never a ferret's reason or any other words of the ask).
 * Only this plugin's own asks are read, and what each is about is its raise key.
 */
export class AsksOpenNeeds implements OpenNeeds {
  constructor(
    private readonly asks: Pick<AsksApiV2, 'find' | 'show'>,
    private readonly raiser: string,
  ) {}

  async open(): Promise<readonly OpenNeed[]> {
    const found: OpenNeed[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES && found.length < MAX_NEEDS; page += 1) {
      const held = await this.asks.find({
        in: 'machine',
        type: ['permission'],
        state: ['open'],
        limit: 200,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const row of held.rows) {
        if (row.raiser !== this.raiser) continue;
        const full = await this.asks.show(row.id);
        const about = parseNeedKey(full?.raiseKey);
        if (full === undefined || full.state !== 'open' || about === undefined) continue;
        found.push({
          ask: full.id,
          project: about.project,
          tool: about.tool,
          ...(full.from === undefined ? {} : { ferret: full.from }),
          at: full.at,
          ...(about.rev === undefined ? {} : { update: true as const }),
        });
      }
      if (held.next === null) break;
      cursor = held.next;
    }
    return found.slice(0, MAX_NEEDS);
  }
}
