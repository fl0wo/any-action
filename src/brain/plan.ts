import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { addressFits } from "../addresses.ts";
import { quickPlan } from "./quick.ts";

/** A place the agent may be sent. The planner chooses from these; it can never invent an address. */
export interface Site {
  id: string;
  url: string;
  description: string;
  /** What a person would call it. */
  name?: string;
  /** Assets it can send and the networks for each. With this, clearly worded transfers need no model to plan. */
  transfers?: Record<string, string[]>;
  /** How to find things on this site, for the model that picks the clicks. */
  guide?: string;
}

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
export type Plan = z.infer<typeof PlanSchema> & { guide?: string };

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

/**
 * What a planned transfer still needs before anything is opened. Claude can miss that an address is one character short,
 * so whoever wrote the plan, code checks that the site can send this asset over this network to this address.
 */
export function unusable(plan: Plan, sites: Site[]): string[] {
  const transfers = sites.find((s) => s.id === plan.site)?.transfers;
  if (!transfers || plan.missing.length) return [];
  const value = (name: string) => plan.values.find((v) => v.name.toLowerCase().includes(name))?.text.trim() ?? "";
  const among = (list: string[], text: string) => list.find((item) => item.toLowerCase() === text.toLowerCase());
  const asset = among(Object.keys(transfers), value("asset"));
  if (!asset) return [`an asset it can send (${Object.keys(transfers).join(", ")})`];
  const network = among(transfers[asset]!, value("network"));
  if (!network) return [`a network for ${asset} (${transfers[asset]!.join(", ")})`];
  return [
    ...(addressFits(network, value("address")) ? [] : [`a valid ${network} address`]),
    ...(/^\d+(\.\d+)?$/.test(value("amount")) && Number(value("amount")) > 0 ? [] : ["an amount, such as 25 or 0.5"]),
  ];
}

const client = new Anthropic();

export async function makePlan(request: string, sites: Site[], today: string, model = "claude-haiku-5-5"): Promise<{ plan: Plan; usage: Anthropic.Usage }> {
  const response = await client.messages.parse({
    model,
    max_tokens: 2000,
    system: RULES,
    messages: [{ role: "user", content: JSON.stringify({ today, sites: sites.map(({ guide, ...site }) => site), request }) }],
    // Only Haiku can turn thinking off; the others get the lowest effort instead.
    ...(model.startsWith("claude-haiku") ? { thinking: { type: "disabled" as const } } : {}),
    output_config: { effort: "low", format: zodOutputFormat(PlanSchema) },
  });
  if (response.stop_reason !== "end_turn" || !response.parsed_output) throw new Error(`No plan: ${response.stop_reason}`);
  const plan = response.parsed_output, wrong = invented(plan, request);
  if (wrong.length) throw new Error(`The plan contains something you did not write: ${wrong.join(", ")}`);
  return { plan, usage: response.usage };
}

/** Plans in code when the request is clear, and asks Claude when it is not. */
export async function planTask(request: string, sites: Site[], today: string): Promise<{ plan: Plan; by: "code" | "Claude" }> {
  const quick = quickPlan(request, sites);
  const plan = quick ?? (await makePlan(request, sites, today)).plan;
  const missing = [...plan.missing, ...unusable(plan, sites)];
  return { plan: { ...plan, missing, guide: sites.find((s) => s.id === plan.site)?.guide }, by: quick ? "code" : "Claude" };
}
