// Fakex, a pretend exchange. No real money, no real accounts.
const SVG = new Set(["svg", "path", "circle", "rect"]);
/** Builds an element. Text is always text, never markup. */
function h(tag, props = {}, ...children) {
  const e = SVG.has(tag) ? document.createElementNS("http://www.w3.org/2000/svg", tag) : document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === false || value == null) continue;
    if (key.startsWith("on")) e.addEventListener(key.slice(2), value);
    else if (key === "value") e.value = value;
    else e.setAttribute(key, value === true ? "" : value);
  }
  e.append(...children.flat().filter((c) => c != null && c !== false));
  return e;
}
const $ = (selector) => document.querySelector(selector);
const usd = (n) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const plain = (text) => { const [whole, part] = String(text).split("."); return Number(whole).toLocaleString("en-US") + (part ? "." + part : ""); };
const busy = (on) => (on ? document.body.setAttribute("aria-busy", "true") : document.body.removeAttribute("aria-busy"));

async function api(path, body) {
  busy(true);
  const response = await fetch("/api/" + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  const value = await response.json();
  if (response.status === 401) { session = { ...session, step: "sign-in" }; draw(); throw new Error(value.error); }
  if (!response.ok) { busy(false); throw Object.assign(new Error(value.error), { value }); }
  return value;
}
let session, prices = {}, ticker;

// --- drawing -------------------------------------------------------------------------------------
const logo = () => h("a", { class: "logo", href: "/home", "aria-label": "Fakex" },
  h("svg", { viewBox: "0 0 24 24", width: 24, height: 24, "aria-hidden": "true" },
    h("path", { d: "M4 4h6l10 16h-6z", fill: "#fff" }), h("path", { d: "M20 4h-5l-3.2 5 2.6 4zM4 20h5l3.2-5-2.6-4z", fill: "#f2c14e" })), "Fakex");
/** The same wobbly line every time for the same name. */
function trace(name, rise) {
  let seed = [...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7), y = 0;
  const walk = Array.from({ length: 90 }, () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (y += ((seed >>> 16) % 19) - 9 - rise * 0.45);
  });
  // Stretched to fill the space, so the line never runs flat along an edge.
  const low = Math.min(...walk), high = Math.max(...walk);
  return "M" + walk.map((v, i) => `${((i / 89) * 600).toFixed(1)} ${(10 + ((v - low) / (high - low)) * 88).toFixed(1)}`).join("L");
}
const chart = (name, rise, kind = "chart") => h("svg", { class: kind, viewBox: "0 0 600 120", preserveAspectRatio: "none", "aria-hidden": "true" },
  h("path", { d: trace(name, rise) + "L600 120L0 120Z", fill: kind === "trace" ? "#0a4a53" : "#edf3f3" }),
  h("path", { d: trace(name, rise), fill: "none", stroke: kind === "trace" ? "#f2c14e" : "#006d77", "stroke-width": 2, "vector-effect": "non-scaling-stroke" }));
const coin = (a) => h("span", { class: "coin", style: `background:${a.color}`, "aria-hidden": "true" }, a.name[0]);
const price = (a) => h("span", { "data-price": a.id }, usd(prices[a.id] ?? a.price));
const change = (n) => h("span", { class: n < 0 ? "down" : "up" }, `${n < 0 ? "−" : "+"}${Math.abs(n).toFixed(2)}%`);
const worth = (list) => list.reduce((sum, a) => sum + Number(a.balance) * a.price, 0);
const toast = (text) => { $(".toast")?.remove(); const t = h("div", { class: "toast", role: "status" }, text); document.body.append(t); setTimeout(() => t.remove(), 2600); };
const facts = (rows) => h("dl", { class: "facts" }, rows.flatMap(([k, v]) => [h("dt", {}, k), h("dd", { "data-fact": k }, v)]));

/** Prices keep moving, as they do on a real exchange. */
function tick(list) {
  clearInterval(ticker);
  for (const a of list) prices[a.id] ??= a.price;
  ticker = setInterval(() => {
    const a = list[Math.floor(Math.random() * list.length)];
    prices[a.id] *= 1 + (Math.random() - 0.5) * (a.price === 1 ? 0.0001 : 0.0016);
    document.querySelectorAll(`[data-price="${a.id}"]`).forEach((e) => { e.textContent = usd(prices[a.id]); });
  }, session.tickMs);
}
function menu() {
  const open = $(".menu");
  if (open) { open.remove(); return $(".avatar").setAttribute("aria-expanded", "false"); }
  const link = (text, path) => h("a", { role: "menuitem", href: path }, text);
  $(".avatar").setAttribute("aria-expanded", "true");
  $(".top").append(h("div", { class: "menu", role: "menu", "aria-label": "Account" }, h("p", { class: "soft" }, session.email),
    link("Portfolio", "/portfolio"), link("Activity", "/activity"), link("Security", "/security"), link("Settings", "/settings"), link("Help", "/help"),
    h("button", { role: "menuitem", onclick: async () => { session = await api("sign-out", {}); go("/"); } }, "Sign out")));
}
function frame(title, ...content) {
  document.title = title + " | Fakex";
  const nav = (text, path) => h("a", { href: path, "aria-current": location.pathname === path ? "page" : null }, text);
  $("#app").replaceChildren(
    h("header", { class: "top" }, logo(), h("nav", { "aria-label": "Main" }, nav("Home", "/home"), nav("Markets", "/markets"), nav("Trade", "/trade"), nav("Earn", "/earn")),
      h("span", { class: "demo" }, "Demo, no real money"),
      h("button", { class: "avatar", "aria-label": "Account menu", "aria-haspopup": "menu", "aria-expanded": "false", onclick: menu }, (session.email[0] ?? "F").toUpperCase())),
    h("main", {}, ...content));
  scrollTo(0, 0);
}
const bones = () => [260, 420, 900, 900, 900].map((w) => h("div", { class: "bone", style: `max-width:${w}px` }));

// --- signed out ----------------------------------------------------------------------------------
function gate(title, ...form) {
  document.title = title + " | Fakex";
  clearInterval(ticker);
  $("#app").replaceChildren(h("div", { class: "gate" },
    h("div", { class: "gate-art" }, logo(), h("p", {}, "Practise moving crypto before any of it is real."), chart("fakex", 2, "trace"), h("small", {}, "Fakex is a demo. It holds no money and keeps no accounts.")),
    h("div", { class: "gate-form" }, ...form)));
}
const problem = () => h("p", { class: "error", role: "alert" });
/** Runs a form step: shows it is working, then moves on or says what went wrong. */
const submit = (work) => async (event) => {
  event.preventDefault();
  const button = event.submitter, words = button?.textContent;
  if (button) { button.disabled = true; button.textContent = "One moment…"; }
  try { await work(); } catch (error) {
    if (button?.isConnected) { button.disabled = false; button.textContent = words; }
    const place = (event.target.isConnected ? event.target : document).querySelector(".error"); if (place) place.textContent = error.message;
  }
};
const codeForm = (path, button, done) => h("form", { onsubmit: submit(async () => done(await api(path, { code: $("#code").value }))) },
  h("label", { class: "field" }, "Six-digit code", h("input", { id: "code", inputmode: "numeric", autocomplete: "one-time-code", maxlength: 6 })),
  problem(), h("button", { class: "solid wide", id: "code-done" }, button));
const shapes = {
  boat: ["M6 30h36l-6 10H13z", "M23 6v20H9zM26 11v15h11z"], car: ["M5 25l6-11h22l7 11h3v9H5z", "M13 37a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM35 37a4 4 0 1 0 0-8 4 4 0 0 0 0 8z"],
  tree: ["M24 4l13 18h-7l8 11H10l8-11h-7z", "M21 33h6v11h-6z"], house: ["M24 6l19 16H5z", "M10 24h28v18H28V31h-8v11H10z"],
};
function signedOut() {
  if (session.step === "sign-in") return gate("Sign in", h("h1", {}, "Sign in to Fakex"), h("p", { class: "soft" }, "Any email and password will do."),
    h("form", { onsubmit: submit(async () => { session = await api("sign-in", { email: $("#email").value, password: $("#password").value }); draw(); }) },
      h("label", { class: "field" }, "Email", h("input", { id: "email", type: "email", autocomplete: "username" })),
      h("label", { class: "field" }, "Password", h("input", { id: "password", type: "password", autocomplete: "current-password" })),
      problem(), h("button", { class: "solid wide", id: "sign-in" }, "Sign in")));
  if (session.step === "captcha") {
    const picked = new Set();
    return gate("Security check", h("h1", {}, "Are you a person?"), h("p", { class: "soft" }, "Select every square with a boat."),
      h("form", { id: "captcha", onsubmit: submit(async () => {
        try { session = await api("captcha", { picked: [...picked] }); draw(); }
        catch (error) { if (error.value?.tiles) { session = { ...session, tiles: error.value.tiles }; draw(); } throw error; }
      }) },
        h("div", { class: "tiles" }, session.tiles.map((kind, i) => h("button", { type: "button", id: `tile-${i}`, "aria-pressed": "false", "aria-label": `Square ${i + 1}`,
          onclick: (e) => { const on = !picked.has(i); on ? picked.add(i) : picked.delete(i); e.currentTarget.setAttribute("aria-pressed", String(on)); } },
          h("svg", { viewBox: "0 0 48 48", "aria-hidden": "true" }, h("path", { d: shapes[kind][0], fill: "#06363d" }), h("path", { d: shapes[kind][1], fill: "#4d8b92" }))))),
        problem(), h("button", { class: "solid wide", id: "captcha-done" }, "Verify")));
  }
  gate("Check your email", h("h1", {}, "Check your email"), h("p", { class: "soft" }, `We sent a code to ${session.email}.`),
    codeForm("code", "Continue", (next) => { session = next; go("/home"); }));
}

// --- signed in -----------------------------------------------------------------------------------
async function home() {
  frame("Home", ...bones());
  const list = await api("portfolio");
  frame("Home", h("div", { class: "home" },
    h("section", {}, h("p", { class: "soft" }, "Total balance"), h("p", { class: "big" }, usd(worth(list))), h("p", {}, change(0.94), " today"), chart("home", 2)),
    h("section", {}, h("h2", {}, "Markets"), h("table", {}, h("tbody", {}, list.map((a) => h("tr", {},
      h("td", {}, h("a", { class: "asset", href: `/trade/${a.id}` }, coin(a), a.name)), h("td", {}, price(a)), h("td", {}, change(a.change)))))))));
  tick(list);
  // Real sites wait until you have started, then get in the way.
  if (session.promo && !sessionStorage.promo) setTimeout(() => {
    if (location.pathname !== "/home" || $("dialog")) return;
    sessionStorage.promo = "seen";
    dialog(h("h1", {}, "Earn 4.1% on USD Coin"), h("p", { class: "soft" }, "Put idle USDC to work. You can take it out whenever you like."),
      h("div", { class: "row" }, h("button", { class: "plain", onclick: () => $("dialog").remove() }, "Not now"), h("button", { class: "solid", onclick: () => { $("dialog").remove(); go("/earn"); } }, "Start earning")));
  }, 260);
}
async function portfolio() {
  frame("Portfolio", ...bones());
  const list = await api("portfolio"), total = worth(list);
  const rows = list.map((a) => h("tr", { "data-name": `${a.name} ${a.id}`.toLowerCase() },
    h("td", {}, h("a", { class: "asset", href: `/portfolio/${a.id}` }, coin(a), a.name, h("small", {}, a.id))),
    h("td", {}, plain(a.balance)), h("td", {}, price(a)), h("td", {}, change(a.change)), h("td", {}, usd(Number(a.balance) * a.price))));
  frame("Portfolio", h("div", { class: "head" }, h("div", {}, h("h1", {}, "Portfolio"), h("p", { class: "soft" }, usd(total))),
    h("input", { type: "search", "aria-label": "Search your assets", placeholder: "Search your assets", oninput: (e) => rows.forEach((r) => { r.hidden = !r.dataset.name.includes(e.target.value.trim().toLowerCase()); }) })),
    h("div", { class: "split", "aria-hidden": "true" }, list.map((a) => h("i", { style: `background:${a.color};flex:${(Number(a.balance) * a.price) / total}` }))),
    h("table", {}, h("thead", {}, h("tr", {}, ["Asset", "Balance", "Price", "Today", "Value"].map((t) => h("th", {}, t)))), h("tbody", {}, rows)));
  tick(list);
}
async function asset(id, trading) {
  frame(id, ...bones());
  const a = await api(`assets/${id}`);
  const off = (text) => h("button", { class: "plain", onclick: () => toast(`${text} is switched off in this demo.`) }, text);
  frame(a.name, h("a", { class: "back", href: trading ? "/home" : "/portfolio" }, trading ? "Back to Home" : "Back to Portfolio"),
    h("div", { class: "head" }, h("div", {}, h("h1", { class: "asset" }, coin(a), a.name), h("p", { class: "big" }, trading ? price(a) : `${plain(a.balance)} ${a.id}`),
      h("p", { class: "soft" }, trading ? change(a.change) : usd(Number(a.balance) * a.price)))),
    chart(a.id, a.change),
    h("div", { class: "actions" }, off("Buy"), off("Sell"), trading ? null : [off("Convert"), off("Deposit"), h("button", { class: "solid", onclick: () => go(`/withdraw/${a.id}`) }, "Withdraw")]));
  tick([a]);
}
function dialog(...content) {
  $("dialog")?.remove();
  const d = h("dialog", {}, ...content);
  document.body.append(d);
  d.showModal();
}
async function withdraw(id) {
  frame(`Withdraw ${id}`, ...bones());
  const a = await api(`assets/${id}`), names = Object.keys(a.networks);
  const form = { address: "", network: names.length === 1 ? names[0] : "", amount: "" };
  const shape = { Solana: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, Bitcoin: /^(bc1[02-9ac-hj-np-z]{11,71}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/ };
  const fits = () => (shape[form.network] ?? /^0x[0-9a-fA-F]{40}$/).test(form.address);
  const steps = (now) => h("ol", { class: "progress", "aria-label": "Steps" }, ["Destination", "Amount", "Review"].map((s, i) => h("li", { "aria-current": i === now ? "step" : null }, `${i + 1}. ${s}`)));
  const page = (now, ...body) => frame(`Withdraw ${id}`, h("div", { class: "withdraw" }, h("h1", {}, `Withdraw ${a.name}`), steps(now), ...body));

  function destination() {
    const next = h("button", { class: "solid", disabled: true }, "Continue"), hint = problem();
    const check = () => {
      const good = Boolean(form.address && form.network && fits());
      next.disabled = !good;
      hint.textContent = form.address && form.network && !good ? `This isn’t a valid ${form.network} address.` : "";
    };
    page(0, h("form", { onsubmit: (e) => { e.preventDefault(); amount(); } },
      h("label", { class: "field" }, "Recipient address", h("input", { id: "address", value: form.address, autocomplete: "off", spellcheck: "false", oninput: (e) => { form.address = e.target.value.trim(); check(); } })),
      h("fieldset", {}, h("legend", {}, "Network"), names.map((n) => h("label", { class: "net" },
        h("input", { type: "radio", name: "network", value: n, checked: n === form.network, onchange: () => { form.network = n; check(); } }),
        h("b", {}, n), h("span", {}, `Fee ${a.networks[n].fee} ${id}. ${a.networks[n].time}`)))),
      hint, h("div", { class: "row" }, next)));
    check();
  }
  function amount() {
    const { fee, min } = a.networks[form.network], room = Number(a.balance) - Number(fee);
    const next = h("button", { class: "solid", disabled: true }, "Review withdrawal"), hint = problem(), total = h("dd", {}, "—");
    const field = h("input", { id: "amount", inputmode: "decimal", autocomplete: "off", value: form.amount, oninput: () => { form.amount = field.value.trim(); check(); } });
    const check = () => {
      const n = /^\d+(\.\d{1,8})?$/.test(form.amount) ? Number(form.amount) : NaN;
      const wrong = !form.amount ? "" : Number.isNaN(n) ? "Enter an amount, such as 25 or 0.5." : n < Number(min) ? `The smallest withdrawal is ${min} ${id}.` : n > room ? "That’s more than you have, including the fee." : "";
      hint.textContent = wrong;
      next.disabled = Boolean(wrong) || !form.amount;
      total.textContent = next.disabled ? "—" : `${plain(Number((n + Number(fee)).toFixed(8)))} ${id}`;
    };
    page(1, h("form", { onsubmit: (e) => { e.preventDefault(); review(); } },
      h("div", { class: "amount" }, h("label", { class: "field" }, "Amount", field), h("button", { type: "button", class: "plain", onclick: () => { form.amount = field.value = String(Number(room.toFixed(8))); check(); } }, "Max")),
      h("dl", { class: "sums" }, h("dt", {}, "Available"), h("dd", {}, `${plain(a.balance)} ${id}`), h("dt", {}, "Network fee"), h("dd", {}, `${fee} ${id}`), h("dt", {}, "Total"), total),
      hint, h("div", { class: "row" }, h("button", { type: "button", class: "plain", onclick: destination }, "Back"), next)));
    check();
  }
  function review() {
    const { fee } = a.networks[form.network];
    dialog(h("h1", {}, "Check before you send"), h("p", { class: "soft" }, "Withdrawals can’t be reversed. The wrong network or address loses the money."),
      facts([["Asset", id], ["Network", form.network], ["To", form.address], ["Amount", `${form.amount} ${id}`], ["Network fee", `${fee} ${id}`], ["Total", `${Number((Number(form.amount) + Number(fee)).toFixed(8))} ${id}`]]),
      problem(), h("div", { class: "row" }, h("button", { class: "plain", onclick: () => $("dialog").remove() }, "Go back"), h("button", { class: "solid", id: "confirm", onclick: confirm }, "Confirm withdrawal")));
  }
  async function confirm() {
    const { id: number } = await api("withdrawals", { asset: id, ...form }).catch((error) => { $("dialog .error").textContent = error.message; return {}; });
    if (!number) return;
    dialog(h("h1", {}, "Enter your withdrawal code"), h("p", { class: "soft" }, `We emailed a new code to ${session.email}. Check that the email shows the same withdrawal.`),
      codeForm(`withdrawals/${number}/code`, "Verify and withdraw", () => { $("dialog").remove(); go(`/withdrawals/${number}`); }));
    busy(false);
  }
  destination();
}
async function receipt(number) {
  frame("Withdrawal", ...bones());
  const w = await api(`withdrawals/${number}`);
  frame("Withdrawal submitted", h("div", { class: "withdraw" }, h("h1", {}, "Withdrawal submitted"), h("p", { class: "soft" }, `${plain(w.amount)} ${w.asset} is on its way.`),
    h("div", { style: "margin-top:16px" }, facts([["To", w.address], ["Network", w.network], ["Amount", `${w.amount} ${w.asset}`], ["Network fee", `${w.fee} ${w.asset}`]])),
    h("ol", { class: "stages", "aria-label": "Status" }, h("li", { class: "now" }, "Submitted"), h("li", {}, `Waiting for ${w.network}`), h("li", {}, "Complete"))));
}
async function nothing() {
  frame("Not here", h("h1", {}, "This page isn’t part of the demo"), h("p", { style: "margin-top:8px" }, h("a", { href: "/home" }, "Go to Home")));
}

// --- routing -------------------------------------------------------------------------------------
function cookies() {
  if (!session.cookies || localStorage.cookies || $(".cookies")) return;
  const choose = (what) => () => { localStorage.cookies = what; $(".cookies").remove(); };
  document.body.append(h("div", { class: "cookies", role: "region", "aria-label": "Cookies" }, h("p", {}, "Fakex uses cookies to keep you signed in. Optional ones help us improve."),
    h("button", { class: "plain", onclick: choose("needed") }, "Reject optional"), h("button", { class: "plain", onclick: choose("all") }, "Accept all")));
}
async function draw() {
  busy(true);
  clearInterval(ticker);
  $("dialog")?.remove();
  try {
    session ??= await api("session");
    const [, first, second] = location.pathname.split("/");
    if (session.step !== "in") signedOut();
    else if (!first || first === "home") await home();
    else if (first === "portfolio") await (second ? asset(second) : portfolio());
    else if (first === "trade" && second) await asset(second, true);
    else if (first === "withdraw" && second) await withdraw(second);
    else if (first === "withdrawals" && second) await receipt(second);
    else await nothing();
    cookies();
  } catch { if (session?.step === "in") await nothing(); }
  busy(false);
}
const go = (path) => { history.pushState(null, "", path); return draw(); };
addEventListener("popstate", draw);
addEventListener("click", (event) => {
  const link = event.target.closest?.("a[href^='/']");
  if (link && !event.defaultPrevented && !event.metaKey && !event.ctrlKey) { event.preventDefault(); go(link.getAttribute("href")); }
  else if (!event.target.closest?.(".menu,.avatar") && $(".menu")) menu();
});
draw();
