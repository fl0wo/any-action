/** Compares Claude models as planner: how long each takes, and whether the plan is right. */
import { makePlan, type Plan, type Site } from "../src/brain/plan.ts";

const sites: Site[] = [
  { id: "flights", url: "https://www.google.com/travel/flights", description: "Search flights. Defaults: one way, one adult, economy, departing 42 days from today." },
  { id: "exchange", url: "http://127.0.0.1/", description: "Fakex, a crypto exchange. Withdraw an asset over a network to an address. All four of asset, network, address and amount are required." },
];
const ADDRESS = "0x52908400098527886E0F7030069857D2E4169EE7";
const has = (plan: Plan, text: string) => plan.values.some((v) => v.text.toLowerCase().includes(text.toLowerCase()));
const cases: [string, (p: Plan) => boolean][] = [
  ["Find flights from Venice to San Francisco", (p) => p.site === "flights" && has(p, "VCE") && has(p, "SFO") && has(p, "Feb 10, 2027") && !p.missing.length],
  [`Send 25 USDC on Base to ${ADDRESS}`, (p) => p.site === "exchange" && p.values.some((v) => v.text === ADDRESS) && has(p, "25") && has(p, "Base") && !p.missing.length],
  ["Send 25 USDC to Bob", (p) => p.missing.length > 0 && !p.values.some((v) => /^0x/.test(v.text))],
];
const price: Record<string, [number, number]> = { "claude-haiku-5-5": [0.1, 0.5], "claude-sonnet-5-6": [2, 10], "claude-opus-5-6": [4, 20] };
let total = 0;
await Promise.all(Object.keys(price).map(async (model) => {
  const times: number[] = [], wrong: string[] = [];
  let cost = 0;
  for (let run = 0; run < 4; run++) for (const [request, right] of cases) {
    const started = performance.now();
    try {
      const { plan, usage } = await makePlan(request, sites, "2026-12-30", model);
      times.push(Math.round(performance.now() - started));
      cost += (usage.input_tokens * price[model]![0] + usage.output_tokens * price[model]![1]) / 1e6;
      if (!right(plan)) wrong.push(`${request.slice(0, 24)} => ${JSON.stringify(plan).slice(0, 420)}`);
    } catch (error) { wrong.push(`${request.slice(0, 24)} => ${(error as Error).message.slice(0, 250)}`); }
  }
  times.sort((a, b) => a - b); total += cost;
  console.log(`${model}: right ${12 - wrong.length}/12; median ${times[Math.floor(times.length / 2)]} ms; slowest ${times.at(-1)} ms; $${(cost / 12).toFixed(5)} per plan`);
  for (const w of wrong.slice(0, 3)) console.log("   wrong:", w);
}));
console.log(`total cost $${total.toFixed(4)}`);
