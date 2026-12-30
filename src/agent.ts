import { StalePage, type Action, type Page, type Snapshot } from "./browser/page.ts";
import type { Picker } from "./brain/pick.ts";
import type { Plan } from "./brain/plan.ts";

export interface Step { at: number; what: string; ms: number }
export interface Outcome { status: "done" | "blocked" | "stuck"; steps: Step[]; decisions: number; tokens: number; modelMs: number }

const same = (a: Action, b: Action) =>
  a.kind === b.kind && a.node === b.node && a.label === b.label && a.option === b.option && a.delta === b.delta;

/** Read, decide, act, until the picker says the goal is reached. Approval errors from the page end the run. */
export async function run(page: Page, plan: Plan, pick: Picker, onStep: (step: Step) => void = () => {}, maxDecisions = 25): Promise<Outcome> {
  const started = performance.now(), steps: Step[] = [], history: string[] = [];
  let decisions = 0, tokens = 0, modelMs = 0, idle = 0;
  const end = (status: Outcome["status"]): Outcome => ({ status, steps, decisions, tokens, modelMs: Math.round(modelMs) });

  /** Does it only if the element chosen earlier is still there unchanged. */
  const act = async (action: Action, snapshot: Snapshot, text?: string): Promise<boolean> => {
    const current = snapshot.actions.find((a) => same(a, action));
    if (!current) return false;
    const before = performance.now();
    try {
      await page.act(current, snapshot, text);
    } catch (error) {
      if (error instanceof StalePage) return false;
      throw error;
    }
    const what = current.kind === "fill" ? `Typed "${text}" into ${current.label}` :
      current.kind === "select" ? `Chose ${current.optionLabel} in ${current.label}` :
      current.kind === "scroll" ? current.label : `Clicked ${current.label}`;
    const step = { at: Math.round(before - started), what, ms: Math.round(performance.now() - before) };
    steps.push(step);
    history.push(what);
    onStep(step);
    return true;
  };

  // Values already typed or chosen are not offered again. A suggestion list must be answered before anything else.
  const entered = new Set<string>();
  let suggesting = false;
  let snapshot = await page.observe();
  while (decisions < maxDecisions) {
    const asked = performance.now();
    const suggestions = suggesting ? snapshot.actions.filter((a) => a.role === "option" && a.kind === "click") : [];
    suggesting = false;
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
      snapshot = await page.observe();
      // Suggestions have just appeared, so what was decided for the rest of the page is out of date.
      if (action.role === "combobox" && action.kind === "fill") { reread = true; suggesting = worked; break; }
    }
    if (!reread) {
      if (decision.next === "DONE" && !changed) return end("done");
      if (decision.next === "BLOCKED" && !changed) return end("blocked");
      if (typeof decision.next === "object") {
        changed = (await act(decision.next, snapshot)) || changed;
      }
    }
    idle = changed ? 0 : idle + 1;
    if (idle >= 5) return end("stuck");
    if (!changed) await new Promise((r) => setTimeout(r, 100));
    snapshot = await page.observe();
  }
  return end("stuck");
}
