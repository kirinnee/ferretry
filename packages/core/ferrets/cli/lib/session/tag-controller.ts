import type { FerretSummary } from '../../../contract/index.ts';
import { displayName } from './display.ts';
import { SessionCommandError } from './errors.ts';
import type { ISessionApi, TagChange } from './ports.ts';
import type { SessionPresenter } from './presenter.ts';

export interface TagFlags {
  /** Another ferret, by id or first name; without it, the ferret the command runs inside. */
  readonly session?: string;
  readonly json?: boolean;
}

/** `fy tag add | rm | ls`. The daemon decides who may change what: a ferret itself and its helpers, and never a person's tag. */
export class TagController {
  constructor(
    private readonly api: Pick<ISessionApi, 'list' | 'get' | 'tag'>,
    private readonly presenter: SessionPresenter,
    /** The ferret the command runs inside (`FY_SESSION_ID`). */
    private readonly own: string | undefined,
  ) {}

  async change(change: TagChange, flags: TagFlags): Promise<void> {
    const ferret = flags.session ?? this.own;
    if (ferret === undefined) throw new SessionCommandError('name the ferret with -s, for this is not run inside one');
    this.#say(await this.api.tag(ferret, change), flags);
  }

  async list(flags: TagFlags): Promise<void> {
    const ferret = flags.session ?? this.own;
    if (ferret !== undefined) return this.#say(await this.api.get(ferret), flags);
    const byTag = new Map<string, string[]>();
    for (const view of await this.api.list())
      for (const tag of view.tags ?? []) byTag.set(tag, [...(byTag.get(tag) ?? []), displayName(view.name)]);
    const all = [...byTag].sort(([left], [right]) => left.localeCompare(right));
    if (flags.json === true) this.presenter.json(all.map(([tag, ferrets]) => ({ tag, ferrets })));
    else
      this.presenter.lines(
        all.length === 0 ? ['no tags'] : all.map(([tag, ferrets]) => `${tag}: ${ferrets.join(', ')}`),
      );
  }

  #say(view: FerretSummary, flags: TagFlags): void {
    const { tags = [], tagsByAgents = [] } = view;
    if (flags.json === true) this.presenter.json({ id: view.id, tags, tagsByAgents });
    else this.presenter.lines([`${displayName(view.name)}: ${tags.length === 0 ? 'no tags' : tags.join(', ')}`]);
  }
}
