import { StalePage, type Action, type Page, type Snapshot } from "./browser/page.ts";
import type { Picker } from "./brain/pick.ts";
import type { Plan } from "./brain/plan.ts";

export interface Step { at: number; what: string; ms: number }
export interface Outcome { status: "done" | "blocked" | "stuck"; steps: Step[]; decisions: number; tokens: number; modelMs: number }

const same = (a: Action, b: Action) =>
  a.kind === b.kind && a.node === b.node && a.label === b.label && a.option === b.option && a.delta === b.delta;

export interface Options {
  onStep?: (step: Step) => void;
  maxDecisions?: number;
  /** Called when the page wants something only a person may give. Resolves once they have done it. */
  person?: (kind: NonNullable<Snapshot["person"]>) => Promise<void>;
}
/** The page wants a password, a captcha or a code, and there is nobody to give it. */
export class PersonNeeded extends Error {}

/** Read, decide, act, until the picker says the goal is reached. Approval errors from the page end the run. */
export async function run(page: Page, plan: Plan, pick: Picker, { onStep = () => {}, maxDecisions = 30, person }: Options = {}): Promise<Outcome> {
  const started = performance.now(), steps: Step[] = [], history: string[] = [];
  let decisions = 0, tokens = 0, modelMs = 0, idle = 0;
  const end = (status: Outcome["status"]): Outcome => ({ status, steps, decisions, tokens, modelMs: Math.round(modelMs) });

  const read = async (): Promise<Snapshot> => {
    let snapshot = await page.observe();
    for (let turns = 0; snapshot.person; turns++) {
      if (!person || turns >= 6) throw new PersonNeeded(`This page needs a person: ${snapshot.person}`);
      await person(snapshot.person);
      snapshot = await page.observe();
    }
    return snapshot;
  };

  /**
   * Does it only if the element chosen earlier is still there unchanged. When something around it moved, such as a live
   * price, it looks again before giving up. That never weakens approval: anything needing it is asked about afresh.
   */
  const act = async (action: Action, snapshot: Snapshot, text?: string): Promise<boolean> => {
    const before = performance.now();
    let current: Action | undefined;
    for (let attempt = 0; ; attempt++) {
      current = snapshot.actions.find((a) => same(a, action));
      if (!current) return false;
      try {
        await page.act(current, snapshot, text);
        break;
      } catch (error) {
        if (!(error instanceof StalePage)) throw error;
        if (attempt >= 2) return false;
        snapshot = await page.observe();
      }
    }
    const what = current.kind === "fill" ? `Typed "${text}" into ${current.label}` :
      current.kind === "select" ? `Chose ${current.optionLabel} in ${current.label}` :
      current.kind === "scroll" ? current.label : current.role === "radio" ? `Chose ${current.optionLabel ?? current.label}` : `Clicked ${current.label}`;
    const step = { at: Math.round(before - started), what, ms: Math.round(performance.now() - before) };
    steps.push(step);
    history.push(`${URL.canParse(snapshot.url) ? new URL(snapshot.url).pathname : ""}: ${what}`);
    onStep(step);
    return true;
  };

  // Values already typed or chosen are not offered again. A suggestion list must be answered before anything else.
  const entered = new Set<string>();
  let suggesting = false;
  let snapshot = await read();
  while (decisions < maxDecisions) {
    const asked = performance.now();
    const suggestions = suggesting ? snapshot.actions.filter((a) => a.role === "option" && a.kind === "click") : [];
    suggesting = false;
    // If the last decision changed nothing, a switched-off button is not about to come on. Look for what is missing.
    if (idle) snapshot = { ...snapshot, disabled: [] };
    const decision = suggestions.length
      ? await pick({ ...snapshot, actions: suggestions }, { ...plan, values: [] }, history)
      : await pick(snapshot, { ...plan, values: plan.values.filter((v) => !entered.has(v.text)) }, history);
    modelMs += performance.now() - asked;
    decisions++;
    tokens += decision.tokens;

    let changed = false, reread = false;
    for (const { action, text } of decision.fills) {
      const worked = await act(action, snapshot, text);
      if (worked) entered.add(text);
      changed ||= worked;
      snapshot = await read();
      // Suggestions have just appeared, so what was decided for the rest of the page is out of date.
      if (action.role === "combobox" && action.kind === "fill") { reread = true; suggesting = worked; break; }
    }
    if (!reread) {
      if (decision.next === "DONE" && !changed) return end("done");
      if (decision.next === "BLOCKED" && !changed && idle) return end("blocked");
      if (typeof decision.next === "object") {
        changed = (await act(decision.next, snapshot)) || changed;
      }
    }
    idle = changed ? 0 : idle + 1;
    if (idle >= 5) return end("stuck");
    if (!changed) await new Promise((r) => setTimeout(r, 100));
    snapshot = await read();
  }
  return end("stuck");
}
