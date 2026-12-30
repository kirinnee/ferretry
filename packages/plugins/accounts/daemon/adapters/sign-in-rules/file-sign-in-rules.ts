import {
  type SignInRulesDocument,
  SignInRulesDocumentSchema,
  LegacySignInRulesDocumentSchema,
  ProjectSignInRulesDocumentSchema,
  type SignInRuleRecord,
} from '../../../contract/routes/index.ts';
import type { SignInRuleStore } from '../../lib/sign-in-rules/service.ts';
import type { StateDocument } from '../state-document.ts';

/**
 * One service document over two private files. The original file keeps its old schema and format; only owner-approved
 * project fills and durable refusals go in the second file. A read never writes or migrates anything.
 */
export class FileSignInRuleStore implements SignInRuleStore {
  #legacy: SignInRulesDocument | undefined;
  #project: SignInRulesDocument | undefined;
  #legacyDamaged = false;
  #projectDamaged = false;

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
      return raw === undefined ? undefined : LegacySignInRulesDocumentSchema.parse(raw);
    }
    let legacyFailed = false;
    let projectFailed = false;
    try {
      const raw = await this.document.read();
      this.#legacy = raw === undefined ? undefined : LegacySignInRulesDocumentSchema.parse(raw);
      this.#legacyDamaged = false;
    } catch {
      legacyFailed = true;
      if (!this.#legacyDamaged)
        this.warn('The original standing-rule file could not be read; its rules ask each time.');
      this.#legacyDamaged = true;
      this.#legacy = undefined;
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
    if (legacyFailed && projectFailed) throw new Error('The standing-rule files could not be read.');
    // Partial damage still keeps the existing security audit, while the healthy file remains available.
    if (legacyFailed || projectFailed) await this.damaged?.().catch(() => undefined);
    if (this.#legacy === undefined && this.#project === undefined && !legacyFailed && !projectFailed) return undefined;
    const byId = new Map<string, SignInRuleRecord>();
    for (const record of this.#legacy?.rules ?? []) byId.set(record.body.id, record);
    for (const record of this.#project?.rules ?? []) {
      const previous = byId.get(record.body.id);
      if (previous === undefined || record.body.revision > previous.body.revision) byId.set(record.body.id, record);
      // Equal revisions with different signed bodies are ambiguous, so neither approval fills.
      else if (record.body.revision === previous.body.revision) byId.delete(record.body.id);
    }
    const codesOff = [...(this.#legacy?.codesOff ?? []), ...(this.#project?.codesOff ?? [])].filter(
      mark => byId.get(mark.id)?.body.revision === mark.revision,
    );
    const projectFillDeclined = (this.#project?.projectFillDeclined ?? []).filter(
      mark => byId.get(mark.id)?.body.revision === mark.revision,
    );
    return SignInRulesDocumentSchema.parse({
      v: 1,
      rules: [...byId.values()],
      ...(codesOff.length === 0 ? {} : { codesOff }),
      ...(projectFillDeclined.length === 0 ? {} : { projectFillDeclined }),
    });
  }

  async write(document: SignInRulesDocument): Promise<void> {
    if (this.projectDocument === undefined) {
      await this.document.write(LegacySignInRulesDocumentSchema.parse(document));
      return;
    }
    const checked = SignInRulesDocumentSchema.parse(document);
    const legacyRules = checked.rules.filter(rule => rule.body.projectFill !== true);
    const projectRules = checked.rules.filter(rule => rule.body.projectFill === true);
    const codesFor = (rules: readonly SignInRuleRecord[]) =>
      (checked.codesOff ?? []).filter(mark =>
        rules.some(rule => rule.body.id === mark.id && rule.body.revision === mark.revision),
      );
    const legacyCodes = codesFor(legacyRules);
    const projectCodes = codesFor(projectRules);
    const legacy = LegacySignInRulesDocumentSchema.parse({
      v: 1,
      rules: legacyRules,
      ...(legacyCodes.length === 0 ? {} : { codesOff: legacyCodes }),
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
        this.#legacy?.rules.some(old => old.body.id === rule.body.id && old.body.revision < rule.body.revision) ===
          true &&
        this.#project?.rules.some(held => held.body.id === rule.body.id && held.body.revision >= rule.body.revision) !==
          true,
    );
    // An Allow must exist before its old copy is removed. Every narrowing/revoke removes a stale old copy FIRST.
    if (promotion) {
      await this.#writeProject(project);
      await this.#writeLegacy(legacy);
    } else {
      await this.#writeLegacy(legacy);
      await this.#writeProject(project);
    }
  }

  async #writeLegacy(next: SignInRulesDocument): Promise<void> {
    if (
      JSON.stringify(next) === JSON.stringify(this.#legacy) ||
      (this.#legacy === undefined && next.rules.length === 0 && next.codesOff === undefined)
    )
      return;
    if (this.#legacyDamaged) await this.document.setAside('damaged-standing-rules');
    await this.document.write(next);
    this.#legacy = next;
    this.#legacyDamaged = false;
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
    if (this.#legacyDamaged || !this.#projectDamaged) await this.document.setAside(suffix);
  }
}
