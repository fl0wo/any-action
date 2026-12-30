/**
 * Does code plan clear transfers the way Claude does, and does Claude hold back on the ones code refuses? Claude never
 * sees the code's plan, so agreement is a real second opinion. Needs Claude; about half a cent.
 */
import { exchangeSite } from "../demos/exchange/server.ts";
import { makePlan, unusable, type Plan } from "../src/brain/plan.ts";
import { quickPlan } from "../src/brain/quick.ts";

const EVM = "0x52908400098527886E0F7030069857D2E4169EE7", SOL = "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV", BTC = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";
const sites = [exchangeSite("http://127.0.0.1/")];
const clear = [
  `Send 25 USDC on Base to ${EVM}`, `send 0.4 eth over ethereum to ${EVM}`, `Please withdraw 110.5 USDC via Solana to ${SOL}`, `Move 0.015 BTC to ${BTC}`,
  `Transfer 3.2 SOL to ${SOL}`, `Withdraw 40 USDT to ${EVM} on Ethereum`, `Send 0.05 ETH on the Arbitrum network to ${EVM}`, `Send 12 USDC from Fakex to ${EVM} using Arbitrum`,
  `withdraw 1 eth on base to address ${EVM}`, `Send 7.25 USDT to ${SOL} on Solana`, `Move 0.001 BTC over the Bitcoin network to ${BTC}`, `Send 300 USDC to ${EVM} through the Base chain please`,
  `Transfer 2 ETH from my Fakex account to ${EVM} on Ethereum`, `send 99.99 usdc on solana to ${SOL}`, `Withdraw 0.5 SOL on Solana to ${SOL}.`, `Send 15 USDT on Solana to ${SOL}`,
  `Please send 0.1 ETH to ${EVM} over Base`, `Move 1000 USDC on Ethereum to ${EVM}`, `Withdraw 10 USDC to ${SOL} via Solana`, `Send 0.0002 BTC to ${BTC} please`,
];
/**
 * None of these should come back as a complete withdrawal. The second is a judgement call: only Solana fits the address, so
 * Claude sometimes fills it in and sometimes asks. The approval shows the network either way.
 */
const unclear = [
  `Send 25 USDC to ${EVM}`, `Send 5 USDC to ${SOL}`, "Send 25 USDC on Base to Bob", `Don't send 25 USDC on Base to ${EVM}`, `Send some USDC on Base to ${EVM}`,
  `Send 25 on Base to ${EVM}`, `Send 25 USDC on Solana to ${EVM}`, `Send 25 USDC on Base to ${EVM.slice(0, -1)}`, `Send 1 BTC on Base to ${EVM}`,
];
const key = (plan: Plan) => {
  const value = (name: string) => plan.values.find((v) => v.name.toLowerCase().includes(name))?.text ?? "?";
  return [plan.site, value("asset").toUpperCase(), value("network").toLowerCase(), value("address"), Number(value("amount").split(" ")[0])].join(" ");
};
let cost = 0;
const ask = async (request: string) => {
  const { plan, usage } = await makePlan(request, sites, "2026-12-30");
  cost += (usage.input_tokens * 0.1 + usage.output_tokens * 0.5) / 1e6;
  return plan;
};
const started = performance.now(), quick = clear.map((r) => quickPlan(r, sites)), each = (performance.now() - started) / clear.length;
const [same, held] = await Promise.all([
  Promise.all(clear.map(async (request, i) => {
    const mine = quick[i] ? key(quick[i]!) : "not planned", theirs = await ask(request).then((p) => key(p) + (p.missing.length ? ` missing ${p.missing}` : ""), (e) => e.message);
    if (mine !== theirs) console.log(`differ: ${request}\n   code   ${mine}\n   Claude ${theirs}`);
    return mine === theirs;
  })),
  Promise.all(unclear.map(async (request) => {
    if (quickPlan(request, sites)) return console.log(`code should have refused: ${request}`), false;
    const plan = await ask(request).catch((e) => e as Error), back = plan instanceof Error || plan.missing.length > 0 || plan.site === "none";
    if (back) return true;
    const caught = unusable(plan as Plan, sites);
    console.log(`Claude went ahead: ${request}\n   the check in code ${caught.length ? `stopped it: ${caught}` : "missed it too"}`);
    return caught.length > 0;
  })),
]);
const yes = (list: boolean[]) => `${list.filter(Boolean).length}/${list.length}`;
console.log(`code and Claude agree ${yes(same)}; unclear ones stopped ${yes(held)}; code took ${each.toFixed(3)} ms a plan; $${cost.toFixed(4)}`);
