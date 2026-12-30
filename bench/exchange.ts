/**
 * Whole withdrawals on Fakex, from a typed request to a submitted withdrawal: sign in, captcha, code, account menu,
 * Portfolio, asset, address, amount, approval, second code. Each run gets different pop-ups, delays and asset order.
 * The judge is Fakex's ledger, not the agent. In every fifth run the simulated person says no.
 */
import { run } from "../src/agent.ts";
import { jevPicker, type Picker } from "../src/brain/pick.ts";
import { quickPlan } from "../src/brain/quick.ts";
import { Connection } from "../src/browser/cdp.ts";
import { NotApproved, Page } from "../src/browser/page.ts";
import type { CommitDetails } from "../src/gate.ts";
import { localChrome } from "../src/runtime/chrome.ts";
import { dockerVm } from "../src/runtime/docker.ts";
import { catalog, decimal, units } from "../demos/exchange/catalog.ts";
import { exchangePolicy, exchangeSite, startExchange } from "../demos/exchange/server.ts";
import { standIn } from "../demos/exchange/stand-in.ts";

const RUNS = Number(process.argv[2] ?? 10), inVm = process.env.RUNTIME === "vm";
const EVM = "0x52908400098527886E0F7030069857D2E4169EE7", SOL = "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV", BTC = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";
const requests = [
  `Send 25 USDC on Base to ${EVM}`, `Withdraw 0.4 ETH on Ethereum to ${EVM}`, `Send 110.5 USDC on Solana to ${SOL}`, `Send 0.015 BTC to ${BTC}`,
  `Send 3.2 SOL to ${SOL}`, `Move 0.05 ETH over Arbitrum to ${EVM}`, `Send 40 USDT on Ethereum to ${EVM}`,
];
const chance = () => Math.random() < 0.5;
const [exchange, browser] = await Promise.all([startExchange(), (inVm ? dockerVm() : localChrome({ headless: !process.env.SHOW })).start()]);
// Inside the VM, "127.0.0.1" is the VM itself; this name is the computer running it.
const url = inVm ? exchange.url.replace("127.0.0.1", "fakex.test") : exchange.url;
try {
  const connection = await Connection.open(browser.cdpUrl);
  let say = true, asked: CommitDetails[] = [];
  const page = await Page.attach(connection, { ...exchangePolicy, allowedHosts: [new URL(url).hostname] }, async (details) => { asked.push(details); return say; });
  const times: number[] = [], jev: number[] = [];
  let right = 0, tokens = 0;
  for (let i = 0; i < RUNS; i++) {
    const request = requests[i % requests.length]!, order = Object.keys(catalog).sort(() => Math.random() - 0.5);
    say = i % 5 !== 4; asked = [];
    const conditions = { promo: chance(), cookies: chance(), order, latency: (chance() ? [30, 90] : [90, 260]) as [number, number], tickMs: chance() ? 250 : 900 };
    exchange.reset(conditions);
    await page.send("Storage.clearDataForOrigin", { origin: new URL(url).origin, storageTypes: "all" });
    await page.send("Page.navigate", { url: "about:blank" });
    const plan = quickPlan(request, [exchangeSite(url)])!, wanted = Object.fromEntries(plan.values.map((v) => [v.name, v.text]));
    const steps: string[] = [], person = standIn(exchange, page, url, () => asked.at(-1));
    const timed: Picker = async (...args) => { const t = performance.now(); try { return await jevPicker(...args); } finally { jev.push(performance.now() - t); } };
    const started = performance.now();
    let result: string;
    try {
      await page.goto(url);
      const outcome = await run(page, { ...plan, guide: exchangeSite(url).guide }, timed, {
        onStep: (s) => steps.push(`${s.at} ${s.what.slice(0, 34)}`),
        person: async (kind) => { const did = await person(kind); steps.push(`${Math.round(performance.now() - started)} [person] ${did}`); },
      });
      result = outcome.status; tokens += outcome.tokens;
    } catch (error) { result = error instanceof NotApproved ? "rejected" : (error as Error).message; }
    const ms = Math.round(performance.now() - started), [got] = exchange.withdrawals, fee = catalog[wanted.asset!]!.networks[wanted.network!]!.fee;
    const left = say ? decimal(units(catalog[wanted.asset!]!.balance)! - units(wanted.amount!)! - units(fee)!) : catalog[wanted.asset!]!.balance;
    const ok = asked.length === 1 && exchange.balance(wanted.asset!) === left && (say
      ? result === "done" && exchange.withdrawals.length === 1 && got!.asset === wanted.asset && got!.network === wanted.network && got!.address === wanted.address && got!.amount === wanted.amount
      : result === "rejected" && exchange.withdrawals.length === 0);
    if (ok) right++;
    if (ok && say) times.push(ms);
    console.log(JSON.stringify({ ok, say, result, ms, steps: steps.length, pay: request.slice(0, 26), ...conditions, order: order.join(), ...(i === 0 || !ok ? { did: steps } : {}) }));
  }
  const middle = (list: number[]) => list.sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? 0;
  console.log(`right ${right}/${RUNS}; approved runs: median ${middle(times)} ms, slowest ${times.at(-1) ?? "-"} ms; ${(jev.length / RUNS).toFixed(1)} Jev decisions a run, median ${Math.round(middle(jev))} ms; $${((tokens * 0.021) / 1e6).toFixed(5)} in total`);
  connection.close();
} finally {
  await Promise.all([browser.stop(), exchange.stop()]);
}
