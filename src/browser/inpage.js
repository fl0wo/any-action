// Runs in an isolated world: it shares the page's DOM, but page scripts cannot see or alter it.
//
// The element reader is adapted from jev-ultrafast's snapshot.js and browser.py
// (https://github.com/browser-use/jev-ultrafast), MIT License, Copyright (c) 2026 Browser Use.
// See THIRD_PARTY_NOTICES.md.
globalThis.__aa ||= (() => {
  const ids = new WeakMap(), nodes = new Map();
  let next = 1;
  const identity = (e) => {
    if (!ids.has(e)) ids.set(e, next++);
    const id = ids.get(e);
    nodes.set(id, e);
    return id;
  };
  // Only a person may fill these in. Their values are never read, and the agent is never offered them.
  const safe = (e) => !["password", "file", "hidden"].includes(e.type) &&
    !/(^|\s)(one-time-code|username|current-password|new-password)(\s|$)/.test(e.getAttribute("autocomplete") || "");
  // aria-hidden is ignored on purpose: under fast input Google Flights leaves its whole form marked hidden while it is
  // plainly usable. What counts is what a person sees, so controls must be visible and not covered (see `reachable`).
  const visible = (e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !e.closest("[inert]");
  const reachable = (e, x, y) => {
    const hit = document.elementFromPoint(x, y);
    return e.contains(hit) || (hit?.tagName === "LABEL" && hit.control === e);
  };
  const name = (e, seen = new Set()) => {
    if (!e || seen.has(e)) return "";
    seen.add(e);
    const referenced = (e.getAttribute("aria-labelledby") || "").split(/\s+/)
      .map((id) => name(document.getElementById(id), seen)).filter(Boolean).join(" ");
    return referenced || e.getAttribute("aria-label") ||
      [...(e.labels || [])].map((l) => name(l, seen)).filter(Boolean).join(" ") ||
      (["button", "submit", "reset"].includes(e.type) ? e.value : "") || e.getAttribute("alt") ||
      (["INPUT", "SELECT", "TEXTAREA"].includes(e.tagName) ? "" : [...e.childNodes].map((n) =>
        n.nodeType === 3 ? n.textContent :
        n.nodeType === 1 && n.getAttribute("aria-hidden") !== "true" ? name(n, seen) : "").join(" ").replace(/\s+/g, " ").trim()) ||
      e.getAttribute("title") || e.getAttribute("placeholder") || "";
  };
  const roles = ["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemradio",
    "option", "gridcell", "combobox", "textbox", "searchbox", "spinbutton"];
  const selector = 'a[href],button,input,textarea,select,summary,[contenteditable="true"],' +
    roles.map((role) => `[role="${role}"]`).join(",");
  const role = (e) => {
    const explicit = e.getAttribute("role");
    if (roles.includes(explicit)) return explicit;
    if (e.tagName === "BUTTON" || e.tagName === "SUMMARY") return "button";
    if (e.tagName === "A") return "link";
    if (e.tagName === "SELECT") return "combobox";
    if (e.tagName === "TEXTAREA" || e.isContentEditable) return "textbox";
    if (e.tagName === "INPUT") {
      if (["checkbox", "radio"].includes(e.type)) return e.type;
      if (["button", "submit", "reset", "image"].includes(e.type)) return "button";
      if (e.type === "search") return "searchbox";
      if (e.type === "number") return "spinbutton";
      if (["text", "email", "url", "tel"].includes(e.type)) return "textbox";
    }
    return null;
  };
  const pageKey = () => JSON.stringify([performance.timeOrigin, location.href, scrollX, scrollY, innerWidth, innerHeight,
    [...document.querySelectorAll("input,textarea,select")].filter(safe)
      .map((e) => [identity(e), e.value, e.checked, e.selectedIndex, e.disabled, e.readOnly])]);
  const guard = (e) => {
    if (!e?.isConnected || !visible(e)) return null;
    const scope = e.closest('form,dialog,[role="dialog"],article,li,tr,[role="row"]') || e.parentElement;
    return JSON.stringify([identity(e), role(e), name(e), e.value ?? null, e.checked ?? null, e.selectedIndex ?? null,
      e.readOnly ?? null, e.matches(":disabled"), ...["disabled", "expanded", "checked", "selected"].map((k) => e.getAttribute("aria-" + k)),
      e.getAttribute("href"), scope?.innerText?.slice(0, 6000) || ""]);
  };
  const onScreen = (e) => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && visible(e);
  };
  const shows = (selector) => [...document.querySelectorAll(selector)].some((e) => onScreen(e) && !e.closest(".grecaptcha-badge"));
  const person = () =>
    shows('[data-sitekey],[id*="captcha" i],[class*="captcha" i],iframe[src*="captcha" i],iframe[title*="captcha" i]') ? "captcha" :
    shows('input[autocomplete~="one-time-code"]') ? "code" :
    shows('input[type="password"]') ? "sign-in" : null;
  /** Resolves once nothing on screen says it is loading. */
  const idle = (capMs) => new Promise((resolve) => {
    const started = performance.now();
    // The page itself may be loading while it is still empty, so its size says nothing.
    const loading = () => document.body?.getAttribute("aria-busy") === "true" || shows('[aria-busy="true"]');
    const tick = () => !loading() || performance.now() - started > capMs ? resolve() : requestAnimationFrame(tick);
    tick();
  });
  const submits = (e) => Boolean(e.form) && ["submit", "image"].includes(e.type);

  const firstText = (e) => {
    const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) if (node.textContent.trim()) return node.textContent.trim();
    return "";
  };

  const read = () => {
    if (!document.body) return null;
    for (const [id, e] of nodes) if (!e.isConnected) nodes.delete(id);
    const actions = [], disabled = [];
    for (const e of document.querySelectorAll(selector)) {
      const off = e.matches(":disabled") || Boolean(e.closest('[aria-disabled="true"]'));
      if (!safe(e) || !visible(e) || (off && (role(e) !== "button" || disabled.length >= 20))) continue;
      const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, kindOf = role(e);
      if (!kindOf || r.width <= 0 || r.height <= 0 || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      if (!reachable(e, x, y)) continue;
      if (kindOf === "gridcell" && e.querySelector('button,[role="button"]')) continue;
      const base = { node: identity(e), role: kindOf, label: (name(e) || kindOf).slice(0, 300) };
      if (submits(e)) base.submits = true;
      if (off) { disabled.push({ ...base, kind: "click" }); continue; }
      for (const key of ["checked", "selected", "expanded"]) {
        const value = e.getAttribute("aria-" + key);
        if (value !== null) base[key] = value;
      }
      if (["checkbox", "radio"].includes(e.type)) base.checked = String(e.checked);
      // The option's own name, apart from details such as its fee: "Base", not "Base Fee 0.05 USDC".
      if (kindOf === "radio") base.optionLabel = firstText(e.labels?.[0] || e) || base.label;
      if (e.tagName === "SELECT") {
        for (const o of e.options) if (!o.selected && !o.disabled && !o.closest("optgroup[disabled]"))
          actions.push({ ...base, kind: "select", option: o.value, value: [...e.selectedOptions].map((s) => s.label).join(", "),
            optionLabel: o.label });
        continue;
      }
      const editable = !e.readOnly && e.getAttribute("aria-readonly") !== "true" &&
        (["textbox", "searchbox", "spinbutton"].includes(kindOf) ||
          (kindOf === "combobox" && ["INPUT", "TEXTAREA"].includes(e.tagName)));
      const value = "value" in e && kindOf !== "button" ? String(e.value) :
        e.isContentEditable || kindOf === "combobox" ? e.innerText.trim() : "";
      actions.push({ ...base, kind: editable ? "fill" : "click", value });
      if (editable) actions.push({ ...base, kind: "click", value });
    }
    const words = [], walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), range = document.createRange();
    let node, length = 0;
    while ((node = walker.nextNode()) && length < 6000) {
      const value = node.textContent.trim(), parent = node.parentElement;
      if (!value || !parent || parent.closest("script,style,noscript,template") || !visible(parent)) continue;
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) {
        words.push(value);
        length += value.length;
      }
    }
    const omitted = Math.max(0, actions.length - 250);
    actions.splice(250);
    const guards = {};
    for (const a of actions) guards[a.node] ??= guard(nodes.get(a.node));
    const height = document.documentElement.scrollHeight;
    if (scrollY + innerHeight < height - 2) actions.push({ kind: "scroll", label: "Scroll down", delta: 560 });
    if (scrollY > 0) actions.push({ kind: "scroll", label: "Scroll up", delta: -560 });
    const text = words.join("\n").slice(0, 6000), key = pageKey();
    return { url: location.href, title: document.title, text, actions, disabled, person: person(), guards, omitted, pageKey: key,
      marker: JSON.stringify([key, document.title, text, actions]) };
  };

  // --- approval -------------------------------------------------------------------------------
  const commitScope = (e) => e.closest('form,dialog,[role="dialog"]') || document.body;
  const fieldsIn = (scope) => [...inputsIn(scope), ...summaryIn(scope)];
  /** Label and value pairs in a summary, such as "Network: Base". */
  const summaryIn = (scope) => [...scope.querySelectorAll("dt")].filter((e) => e.nextElementSibling?.tagName === "DD")
    .map((e) => ({ label: e.innerText.trim(), value: e.nextElementSibling.innerText.trim() }));
  const inputsIn = (scope) => [...scope.querySelectorAll("input,textarea,select")]
    .filter((e) => safe(e) && !["submit", "button", "reset", "image"].includes(e.type))
    .map((e) => ({
      label: name(e) || e.name || e.id,
      value: e.tagName === "SELECT" ? [...e.selectedOptions].map((o) => o.label).join(", ") :
        ["checkbox", "radio"].includes(e.type) ? String(e.checked) : e.value,
    }));
  /** Everything a person needs to see before saying yes, read from the page itself. */
  const details = (id) => {
    const e = nodes.get(id);
    if (!e?.isConnected || !visible(e)) return null;
    const scope = commitScope(e);
    const found = { url: location.href, control: name(e), fields: fieldsIn(scope), text: scope.innerText.trim().slice(0, 4000) };
    const { x, y, width, height } = e.getBoundingClientRect();
    return { ...found, digest: JSON.stringify([id, found]), rect: { x, y, width, height } };
  };

  // While the agent is acting, re-check at the last moment: as the click or submit reaches the page.
  let watch = null;
  const check = (event) => {
    if (!watch) return;
    let blocked;
    if (event.type === "click") {
      blocked = watch.approved && watch.element.contains(event.target) && details(watch.id)?.digest !== watch.approved;
    } else {
      blocked = watch.approved
        ? JSON.stringify(fieldsIn(watch.scope)) !== watch.fields
        : watch.guardSubmits && !(watch.maySubmit && event.submitter === watch.element);
    }
    if (!blocked) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    watch.blocked = true;
  };
  addEventListener("click", check, true);
  addEventListener("submit", check, true);
  const release = () => {
    const blocked = Boolean(watch?.blocked);
    watch = null;
    return { blocked };
  };

  /** Check the element is still the one that was chosen, then return where to click. One round trip. */
  const prepare = (action, expected, approved, guardSubmits) => {
    const e = nodes.get(action.node);
    if (pageKey() !== expected.pageKey || guard(e) !== expected.guard) return { stale: "changed" };
    if (approved && details(action.node)?.digest !== approved) return { stale: "approval" };
    if (e.matches(":disabled") || e.closest('[aria-disabled="true"],[inert]')) return { stale: "disabled" };
    if (action.kind === "fill" && (e.readOnly || e.getAttribute("aria-readonly") === "true")) return { stale: "read-only" };
    const r = e.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
    if (!r.width || !r.height || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return { stale: "off-screen" };
    if (!reachable(e, x, y)) return { stale: "covered" };
    if (action.kind === "select") {
      const option = [...e.options].find((o) => o.value === action.option && !o.disabled && !o.closest("optgroup[disabled]"));
      if (!option) return { stale: "option gone" };
      e.value = action.option;
      e.dispatchEvent(new Event("input", { bubbles: true }));
      e.dispatchEvent(new Event("change", { bubbles: true }));
    }
    const scope = commitScope(e);
    // Reaching this point unapproved means the site's own list allows this control, so it may submit its form.
    // Any other submit the page starts in response is still blocked.
    watch = { id: action.node, element: e, scope, approved, guardSubmits, maySubmit: submits(e), fields: JSON.stringify(fieldsIn(scope)), blocked: false };
    return { x, y, rect: { x: r.x, y: r.y, width: r.width, height: r.height }, options: optionTexts(e).join("\n") };
  };

  // --- waiting --------------------------------------------------------------------------------
  const optionTexts = (field) => {
    const owned = (field?.getAttribute("aria-controls") || field?.getAttribute("aria-owns") || "").split(/\s+/).filter(Boolean)
      .map((id) => document.getElementById(id)).filter(Boolean);
    return (owned.length ? owned : [document]).flatMap((root) => [...root.querySelectorAll('[role="option"]')])
      .filter((o) => { const r = o.getBoundingClientRect(); return r.width && r.height && r.bottom > 0 && r.top < innerHeight && visible(o); })
      .map((o) => o.innerText);
  };
  /** After typing into an autocomplete, wait for *new* suggestions. Otherwise give the page two frames. */
  const settle = (id, kind, before, capMs) => new Promise((resolve) => {
    // Clicking a field can move focus to a different one (Google Flights swaps in a second input).
    const field = document.activeElement?.getAttribute("role") === "combobox" ? document.activeElement : nodes.get(id);
    const started = performance.now(), autocomplete = kind === "fill" && field?.getAttribute("role") === "combobox";
    // A click inside a pop-up often closes it. Until it has, the form behind still shows old values.
    const popup = kind === "click" && nodes.get(id)?.closest('dialog,[role="dialog"],[role="listbox"],[role="menu"]');
    let frames = 0, last = null, stopped = false;
    const finish = (reason) => { if (!stopped) { stopped = true; resolve({ reason, ms: Math.round(performance.now() - started) }); } };
    setTimeout(() => finish("cap"), autocomplete ? capMs : popup ? 300 : 50);
    const tick = () => {
      if (stopped) return;
      frames++;
      if (popup) return !popup.isConnected || !visible(popup) || !popup.getBoundingClientRect().height ? finish("closed") : requestAnimationFrame(tick);
      if (!autocomplete) return frames >= 2 ? finish("frames") : requestAnimationFrame(tick);
      const now = optionTexts(field).join("\n");
      if (now && now !== before && now === last) return finish("suggestions");
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  const editable = (e) => Boolean(e) && !e.readOnly && !e.matches(":disabled") && safe(e) &&
    (["INPUT", "TEXTAREA"].includes(e.tagName) || e.isContentEditable);
  /** A click can hand focus to another field a moment later. Resolve once the same editable field holds it for two frames. */
  const focusSettled = (capMs) => new Promise((resolve) => {
    let last = null, stopped = false;
    const finish = (ok) => { if (!stopped) { stopped = true; resolve(ok); } };
    setTimeout(() => finish(false), capMs);
    const tick = () => {
      if (stopped) return;
      const now = document.activeElement;
      if (now === last && editable(now)) return finish(true);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  /** After Enter in a plain field, wait for the page to take the value: it reformats it, moves focus, or the cap passes. */
  const accepted = (text, capMs) => new Promise((resolve) => {
    const field = document.activeElement, started = performance.now();
    const tick = () => {
      const took = performance.now() - started;
      if (!field?.isConnected || document.activeElement !== field || field.value !== text) return resolve({ changed: true, ms: took });
      if (took >= capMs) return resolve({ changed: false, ms: took });
      requestAnimationFrame(tick);
    };
    tick();
  });
  const typed = (text) => {
    const e = document.activeElement;
    return editable(e) && (e.isContentEditable ? e.innerText : e.value) === text;
  };

  const isFresh = (marker) => read()?.marker === marker;
  return { read, prepare, release, details, settle, focusSettled, accepted, typed, idle, isFresh };
})();
