import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

/** A place the agent may be sent. The planner chooses from these; it can never invent an address. */
export interface Site { id: string; url: string; description: string }

const PlanSchema = z.object({
  site: z.string().describe("The id of the one listed site to use, or \"none\" if no listed site fits"),
  goal: z.string().describe("The whole task in one or two plain sentences, with every value spelled out"),
  values: z.array(z.object({
    name: z.string().describe("What the value is, such as origin or amount"),
    text: z.string().describe("The exact text to type or the option to choose"),
    expect: z.string().describe("How the page should show it once accepted, such as Venice, Italy (VCE)"),
  })),
  missing: z.array(z.string()).describe("Required details the person did not give and that have no safe default"),
});
export type Plan = z.infer<typeof PlanSchema>;

const RULES = `You prepare a task for a fast browser agent that can click and type but cannot think up text.
List every value it will need, once. Use only what the person said and the defaults in the site description.
Never guess an address, amount, asset, network or recipient: put it in "missing" instead.
Copy addresses and amounts character for character. Type airports as their three-letter code. Type dates like "Feb 10, 2027".`;

/** Long codes in the plan that the person never wrote. An address must be theirs, never the model's. */
export function invented(plan: Plan, request: string): string[] {
  return plan.values.flatMap((v) => v.text.split(/\s+/)).filter((word) => word.length >= 20 && !request.includes(word));
}

/** Planned values that the page does not show, word for word. Checked before a person is asked to approve. */
export function notShown(plan: Plan, pageText: string): string[] {
  const exact = new Set(pageText.split(/\s+/)), loose = new Set([...exact].map((w) => w.toLowerCase()));
  return plan.values.filter((v) => !v.text.split(/\s+/).every((w) => (w.length >= 20 ? exact.has(w) : loose.has(w.toLowerCase())))).map((v) => v.name);
}

const client = new Anthropic();

export async function makePlan(request: string, sites: Site[], today: string, model = "claude-haiku-5-5"): Promise<{ plan: Plan; usage: Anthropic.Usage }> {
  const response = await client.messages.parse({
    model,
    max_tokens: 2000,
    system: RULES,
    messages: [{ role: "user", content: JSON.stringify({ today, sites, request }) }],
    // Only Haiku can turn thinking off; the others get the lowest effort instead.
    ...(model.startsWith("claude-haiku") ? { thinking: { type: "disabled" as const } } : {}),
    output_config: { effort: "low", format: zodOutputFormat(PlanSchema) },
  });
  if (response.stop_reason !== "end_turn" || !response.parsed_output) throw new Error(`No plan: ${response.stop_reason}`);
  const plan = response.parsed_output, wrong = invented(plan, request);
  if (wrong.length) throw new Error(`The plan contains something you did not write: ${wrong.join(", ")}`);
  return { plan, usage: response.usage };
}
