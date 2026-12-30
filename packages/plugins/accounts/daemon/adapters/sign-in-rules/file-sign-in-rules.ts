import {
  type SignInRulesDocument,
  SignInRulesDocumentSchema,
  OriginalSignInRulesDocumentSchema,
  ProjectSignInRulesDocumentSchema,
  SIGN_IN_RULE_MAX,
  type SignInRuleRecord,
} from '../../../contract/routes/index.ts';
import type { SignInRuleStore } from '../../lib/sign-in-rules/service.ts';
import type { StateDocument } from '../state-document.ts';

/**
 * One service document over two private files. The original file keeps its old schema and format; only owner-approved
 * project fills and durable refusals go in the second file. A read never writes or migrates anything.
 */
export class FileSignInRuleStore implements SignInRuleStore {
  #original: SignInRulesDocument | undefined;
  #project: SignInRulesDocument | undefined;
  #originalDamaged = false;
  #projectDamaged = false;
  #hiddenProjects = new Set<string>();
  #warnedOmissions = new Set<string>();

  constructor(
    private readonly document: StateDocument,
    private readonly projectDocument?: StateDocument,
    private readonly warn: (message: string) => void = () => undefined,
    private readonly damaged?: () => Promise<void>,
  ) {}

  async read(): Promise<SignInRulesDocument | undefined> {
    // The single-file constructor remains the original store, useful wherever only the old format is being driven.
    if (this.projectDocument === undefined) {
      const raw = await this.document.read();
      return raw === undefined ? undefined : OriginalSignInRulesDocumentSchema.parse(raw);
    }
    let originalFailed = false;
    let projectFailed = false;
    try {
      const raw = await this.document.read();
      this.#original = raw === undefined ? undefined : OriginalSignInRulesDocumentSchema.parse(raw);
      this.#originalDamaged = false;
    } catch {
      originalFailed = true;
      if (!this.#originalDamaged)
        this.warn('The original standing-rule file could not be read; its rules ask each time.');
      this.#originalDamaged = true;
      this.#original = undefined;
    }
    try {
      const raw = await this.projectDocument.read();
      this.#project = raw === undefined ? undefined : ProjectSignInRulesDocumentSchema.parse(raw);
      this.#projectDamaged = false;
    } catch {
      projectFailed = true;
      if (!this.#projectDamaged)
        this.warn('The project standing-rule file could not be read; its rules ask each time.');
      this.#projectDamaged = true;
      this.#project = undefined;
    }
    if (originalFailed && projectFailed) throw new Error('The standing-rule files could not be read.');
    // Partial damage still keeps the existing security audit, while the healthy file remains available.
    if (originalFailed || projectFailed) await this.damaged?.().catch(() => undefined);
    if (this.#original === undefined && this.#project === undefined && !originalFailed && !projectFailed)
      return undefined;
    const byId = new Map<string, SignInRuleRecord>();
    for (const record of this.#original?.rules ?? []) byId.set(record.body.id, record);
    for (const record of this.#project?.rules ?? []) {
      const previous = byId.get(record.body.id);
      if (previous === undefined || record.body.revision > previous.body.revision) byId.set(record.body.id, record);
      // Equal revisions with different signed bodies are ambiguous, so neither approval fills.
      else if (record.body.revision === previous.body.revision) byId.delete(record.body.id);
    }
    // A rule made by an older build for the same sign-in wins over a distinct project-file approval. Each file is
    // bounded already; keep the old file first when their combined size exceeds the service's single-store limit.
    const rules: SignInRuleRecord[] = [];
    const signIns = new Set<string>();
    for (const record of [...byId.values()].sort(
      (a, b) => Number(a.body.projectFill === true) - Number(b.body.projectFill === true),
    )) {
      if (signIns.has(record.body.signIn) || rules.length >= SIGN_IN_RULE_MAX) continue;
      rules.push(record);
      signIns.add(record.body.signIn);
    }
    const selected = new Map(rules.map(rule => [rule.body.id, rule.body.revision]));
    this.#hiddenProjects = new Set(
      (this.#project?.rules ?? [])
        .filter(rule => selected.get(rule.body.id) !== rule.body.revision)
        .map(rule => rule.body.id),
    );
    const omissions = new Set<string>();
    for (const record of this.#project?.rules ?? []) {
      if (!this.#hiddenProjects.has(record.body.id)) continue;
      const key = `${record.body.id}:${record.body.revision}`;
      omissions.add(key);
      if (!this.#warnedOmissions.has(key))
        this.warn(
          `A project standing rule for ${record.body.pins.placeKeys.join(', ')} was left out: the original file takes precedence and the merged limit is ${SIGN_IN_RULE_MAX} rules. The next rule-file write removes the omitted copy.`,
        );
    }
    this.#warnedOmissions = omissions;
    const codesOff = [...(this.#original?.codesOff ?? []), ...(this.#project?.codesOff ?? [])].filter(
      mark => selected.get(mark.id) === mark.revision,
    );
    const projectFillDeclined = (this.#project?.projectFillDeclined ?? []).filter(
      mark => selected.get(mark.id) === mark.revision,
    );
    return SignInRulesDocumentSchema.parse({
      v: 1,
      rules,
      ...(codesOff.length === 0 ? {} : { codesOff }),
      ...(projectFillDeclined.length === 0 ? {} : { projectFillDeclined }),
    });
  }

  async write(document: SignInRulesDocument): Promise<void> {
    if (this.projectDocument === undefined) {
      await this.document.write(OriginalSignInRulesDocumentSchema.parse(document));
      return;
    }
    const checked = SignInRulesDocumentSchema.parse(document);
    // An old-file winner may be about to be revoked or replaced. Remove every hidden project copy BEFORE that old
    // file changes, or an end between the writes would expose an approval the owner just took back.
    if (this.#project !== undefined && this.#hiddenProjects.size > 0) {
      const hidden = this.#project.rules.filter(rule => this.#hiddenProjects.has(rule.body.id));
      const kept = this.#project.rules.filter(rule => !this.#hiddenProjects.has(rule.body.id));
      const visibleMark = (mark: { id: string; revision: number }) =>
        !hidden.some(rule => rule.body.id === mark.id && rule.body.revision === mark.revision);
      await this.#writeProject(
        ProjectSignInRulesDocumentSchema.parse({
          ...this.#project,
          rules: kept,
          codesOff: this.#project.codesOff?.filter(visibleMark),
          projectFillDeclined: this.#project.projectFillDeclined?.filter(visibleMark),
        }),
      );
      this.#hiddenProjects.clear();
    }
    const originalRules = checked.rules.filter(rule => rule.body.projectFill !== true);
    const projectRules = checked.rules.filter(rule => rule.body.projectFill === true);
    const codesFor = (rules: readonly SignInRuleRecord[]) =>
      (checked.codesOff ?? []).filter(mark =>
        rules.some(rule => rule.body.id === mark.id && rule.body.revision === mark.revision),
      );
    const originalCodes = codesFor(originalRules);
    const projectCodes = codesFor(projectRules);
    const original = OriginalSignInRulesDocumentSchema.parse({
      v: 1,
      rules: originalRules,
      ...(originalCodes.length === 0 ? {} : { codesOff: originalCodes }),
    });
    const project = ProjectSignInRulesDocumentSchema.parse({
      v: 1,
      rules: projectRules,
      ...(projectCodes.length === 0 ? {} : { codesOff: projectCodes }),
      ...(checked.projectFillDeclined === undefined || checked.projectFillDeclined.length === 0
        ? {}
        : { projectFillDeclined: checked.projectFillDeclined }),
    });
    const promotion = projectRules.some(
      rule =>
        this.#original?.rules.some(old => old.body.id === rule.body.id && old.body.revision < rule.body.revision) ===
          true &&
        this.#project?.rules.some(held => held.body.id === rule.body.id && held.body.revision >= rule.body.revision) !==
          true,
    );
    // An Allow must exist before its old copy is removed. Every narrowing/revoke removes a stale old copy FIRST.
    if (promotion) {
      await this.#writeProject(project);
      await this.#writeOriginal(original);
    } else {
      await this.#writeOriginal(original);
      await this.#writeProject(project);
    }
  }

  async #writeOriginal(next: SignInRulesDocument): Promise<void> {
    if (
      JSON.stringify(next) === JSON.stringify(this.#original) ||
      (this.#original === undefined && next.rules.length === 0 && next.codesOff === undefined)
    )
      return;
    if (this.#originalDamaged) await this.document.setAside('damaged-standing-rules');
    await this.document.write(next);
    this.#original = next;
    this.#originalDamaged = false;
  }

  async #writeProject(next: SignInRulesDocument): Promise<void> {
    if (
      JSON.stringify(next) === JSON.stringify(this.#project) ||
      (this.#project === undefined &&
        next.rules.length === 0 &&
        next.projectFillDeclined === undefined &&
        next.codesOff === undefined)
    )
      return;
    if (this.#projectDamaged) await this.projectDocument!.setAside('damaged-standing-rules');
    await this.projectDocument!.write(next);
    this.#project = next;
    this.#projectDamaged = false;
  }

  async setAside(stamp: string): Promise<void> {
    const suffix = `damaged-${stamp.replaceAll(/[^0-9A-Za-z-]/gu, '-')}`;
    if (this.#projectDamaged) await this.projectDocument?.setAside(suffix);
    if (this.#originalDamaged || !this.#projectDamaged) await this.document.setAside(suffix);
  }
}
