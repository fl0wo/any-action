/**
 * Single decisions with known right answers, taken from live Fakex pages. A whole journey tells you that something went
 * wrong; this tells you which decision. Run it after changing a prompt in pick.ts.
 */
import { jevPicker, type Decision } from "../src/brain/pick.ts";
import type { Plan } from "../src/brain/plan.ts";
import { quickPlan } from "../src/brain/quick.ts";
import { Connection } from "../src/browser/cdp.ts";
import { Page, type Snapshot } from "../src/browser/page.ts";
import { localChrome } from "../src/runtime/chrome.ts";
import { exchangePolicy, exchangeSite, startExchange } from "../demos/exchange/server.ts";
import { standIn } from "../demos/exchange/stand-in.ts";

const REPEATS = Number(process.argv[2] ?? 3);
const EVM = "0x52908400098527886E0F7030069857D2E4169EE7", SOL = "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV";
interface State { name: string; snapshot: Snapshot; plan: Plan; history: string[]; right: (d: Decision, label: string) => boolean }
const states: State[] = [];
const [exchange, browser] = await Promise.all([startExchange(), localChrome({ headless: true }).start()]);
try {
  const connection = await Connection.open(browser.cdpUrl), page = await Page.attach(connection, exchangePolicy);
  const js = (expression: string) => page.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  const open = (path: string) => js(`history.pushState(null,"","/${path}");dispatchEvent(new PopStateEvent("popstate"))`);
  const set = (selector: string, value: string) =>
    js(`{const e=document.querySelector('${selector}');e.value=${JSON.stringify(value)};e.dispatchEvent(new Event("input",{bubbles:true}))}`);
  const press = (selector: string) => js(`document.querySelector('${selector}').click()`);
  const requests = [`Send 25 USDC on Base to ${EVM}`, `Withdraw 0.4 ETH on Ethereum to ${EVM}`, `Send 110.5 USDC on Solana to ${SOL}`, `Send 40 USDT on Ethereum to ${EVM}`];
  for (const request of requests) {
    exchange.reset({ promo: false, cookies: false, latency: [0, 5] });
    await page.goto(exchange.url);
    const person = standIn(exchange, page, exchange.url, () => undefined);
    for (let s = await page.observe(); s.person; s = await page.observe()) await person(s.person);
    const plan = { ...quickPlan(request, [exchangeSite(exchange.url)])!, guide: exchangeSite(exchange.url).guide };
    const value = (name: string) => plan.values.find((v) => v.name === name)!.text;
    const asset = value("asset"), history: string[] = [];
    const add = async (name: string, right: State["right"], entered: string[] = [], past = history) =>
      states.push({ name, right, snapshot: await page.observe(), plan: { ...plan, values: plan.values.filter((v) => !entered.includes(v.name)) }, history: [...past] });

    await add("home", (_, l) => l === "Account menu");
    await add("home, menu closed again", (_, l) => l === "Account menu", [], ["/home: Clicked Account menu", "/home: Clicked Not now"]);
    await press(".avatar");
    history.push("/home: Clicked Account menu");
    await add("menu open", (_, l) => l === "Portfolio");
    await open(`trade/${asset}`);
    await add("wrong page", (_, l) => ["Account menu", "Back to Home", "Home"].includes(l), [], ["/home: Clicked Account menu", `/home: Clicked ${asset}`]);
    await open("portfolio");
    history.push("/home: Clicked Portfolio");
    await add("portfolio", (_, l) => l.endsWith(` ${asset}`));
    await open(`portfolio/${asset}`);
    history.push(`/portfolio: Clicked ${asset}`);
    await add("asset", (_, l) => l === "Withdraw");
    await open(`withdraw/${asset}`);
    history.push(`/portfolio/${asset}: Clicked Withdraw`);
    await add("address and network", (d, l) => l === "Continue" && d.fills.length === 2 &&
      d.fills.some((f) => f.text === value("address") && f.action.label === "Recipient address") &&
      d.fills.some((f) => f.text === value("network") && f.action.label.startsWith(value("network"))));
    await set("#address", value("address"));
    await press(`input[value="${value("network")}"]`);
    await press("form .solid");
    history.push(`/withdraw/${asset}: Typed "${value("address")}" into Recipient address`, `/withdraw/${asset}: Chose ${value("network")}`, `/withdraw/${asset}: Clicked Continue`);
    await add("amount", (d, l) => l === "Review withdrawal" && d.fills.length === 1 && d.fills[0]!.action.label === "Amount", ["address", "network"]);
    await set("#amount", value("amount"));
    await press("form .solid");
    history.push(`/withdraw/${asset}: Typed "${value("amount")}" into Amount`, `/withdraw/${asset}: Clicked Review withdrawal`);
    await add("review", (_, l) => l === "Confirm withdrawal", ["address", "network", "amount"]);
    await press("#confirm");
    await page.observe();
    await set("#code", "123456");
    await press("#code-done");
    history.push(`/withdraw/${asset}: Clicked Confirm withdrawal`);
    await add("receipt", (d) => d.next === "DONE", ["address", "network", "amount"]);
  }
  connection.close();
} finally {
  await Promise.all([browser.stop(), exchange.stop()]);
}

const wrong = new Map<string, number>(), notes: string[] = [];
let right = 0, tokens = 0;
const all = states.flatMap((s) => Array<State>(REPEATS).fill(s));
for (let i = 0; i < all.length; i += 10) {
  await Promise.all(all.slice(i, i + 10).map(async ({ name, snapshot, plan, history, right: check }) => {
    const d = await jevPicker(snapshot, plan, history), label = typeof d.next === "object" ? d.next.label : d.next;
    tokens += d.tokens;
    if (check(d, label)) return void right++;
    wrong.set(name, (wrong.get(name) ?? 0) + 1);
    const fills = d.fills.map((f) => `${f.text.slice(0, 8)} > ${f.action.label.slice(0, 24)}`).join(", ");
    notes.push(`  ${name} (${plan.goal.slice(9, 38)}): next "${label}" ${d.confidence.toFixed(2)}, fills [${fills}]`);
  }));
}
console.log(`right ${right}/${all.length}; $${((tokens * 0.021) / 1e6).toFixed(5)}`);
for (const [name, count] of wrong) console.log(`${name}: ${count} of ${requests()} wrong`);
console.log([...new Set(notes)].sort().slice(0, 24).join("\n"));
function requests(): number { return 4 * REPEATS; }
