import { readFileSync } from "node:fs";
import type { Connection } from "./cdp.ts";
import { hostAllowed, needsApproval, type Approver, type CommitDetails, type Policy } from "../gate.ts";

const INPAGE = readFileSync(new URL("./inpage.js", import.meta.url), "utf8");

export interface Action {
  kind: "click" | "fill" | "select" | "scroll";
  label: string;
  node?: number;
  role?: string;
  value?: string;
  submits?: boolean;
  checked?: string;
  selected?: string;
  expanded?: string;
  option?: string;
  optionLabel?: string;
  delta?: number;
}

export interface Snapshot {
  url: string;
  title: string;
  text: string;
  actions: Action[];
  /** Buttons that are visible but switched off, often because a form is not filled in yet. */
  disabled: Action[];
  /** Something here is for a person only: signing in, proving they are human, or entering a one-time code. */
  person: "sign-in" | "captcha" | "code" | null;
  guards: Record<string, string>;
  omitted: number;
  pageKey: string;
  marker: string;
}

/** The page is no longer what the decision was based on. Nothing was done; read it again and choose again. */
export class StalePage extends Error {}
/** A person said no, or nobody was there to say yes. */
export class NotApproved extends Error {}
/** The page changed between approval and action, so the approval no longer applies. */
export class ApprovalVoid extends Error {}
export class SiteNotAllowed extends Error {}

/** The only place where the agent touches a page. Every rule about what it may do is enforced here. */
export class Page {
  private world?: number;
  private settling?: { node: number; kind: string; options: string };
  private stopListening: () => void;
  /** Outline each element as it is used. Drawn by Chrome over the page, so the page itself is not changed. */
  highlight = false;

  private constructor(
    private connection: Connection,
    private session: string,
    private frame: string,
    private policy: Policy,
    private approve: Approver,
  ) {
    this.stopListening = connection.on((method, params, sessionId) => {
      if (sessionId === session && method === "Page.frameNavigated" && !params.frame.parentId) this.world = undefined;
    });
  }

  /** Uses the tab that is already open, so a person watching the VM sees the work. */
  static async attach(connection: Connection, policy: Policy, approve: Approver = async () => false): Promise<Page> {
    const { targetInfos } = await connection.send("Target.getTargets");
    const targetId =
      targetInfos.find((t: any) => t.type === "page")?.targetId ??
      (await connection.send("Target.createTarget", { url: "about:blank" })).targetId;
    const { sessionId } = await connection.send("Target.attachToTarget", { targetId, flatten: true });
    const [{ frameTree }] = await Promise.all([
      connection.send("Page.getFrameTree", {}, sessionId),
      connection.send("Page.enable", {}, sessionId),
      connection.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId),
    ]);
    return new Page(connection, sessionId, frameTree.frame.id, policy, approve);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    return this.connection.send(method, params, this.session);
  }

  async goto(url: string): Promise<void> {
    if (!hostAllowed(url, this.policy)) throw new SiteNotAllowed(url);
    this.world = undefined;
    const { errorText } = await this.send("Page.navigate", { url });
    if (errorText) throw new Error(`Could not open ${url}: ${errorText}`);
  }

  /** Read the page: visible text plus every element the agent could use, in one browser call. */
  async observe(suggestionCapMs = 1000): Promise<Snapshot> {
    if (this.settling) {
      const { node, kind, options } = this.settling;
      this.settling = undefined;
      await this.call("settle", node, kind, options, suggestionCapMs).catch(() => undefined);
    }
    // Pages that say they are loading are worth waiting for; asking a model to look at a spinner is not.
    await this.call("idle", 3000).catch(() => undefined);
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const snapshot = await this.call<Snapshot | null>("read").catch((error) => {
        if (error instanceof StalePage) return null;
        throw error;
      });
      if (snapshot) return snapshot;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("Page did not become readable");
  }

  isFresh(snapshot: Snapshot): Promise<boolean> {
    return this.call("isFresh", snapshot.marker);
  }

  async act(action: Action, snapshot: Snapshot, text?: string): Promise<void> {
    if (!hostAllowed(snapshot.url, this.policy)) throw new SiteNotAllowed(snapshot.url);
    if (action.kind === "scroll") {
      await this.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 640, y: 400, deltaX: 0, deltaY: action.delta });
      return;
    }
    const node = action.node!;
    let approved: string | undefined;
    if (needsApproval(action, this.policy, snapshot.url)) {
      const details = await this.call<CommitDetails | null>("details", node);
      if (!details) throw new StalePage("The control disappeared before approval");
      // Point at the exact button that is waiting for a yes.
      if (this.highlight) this.outline(details.rect ?? null);
      if (!(await this.approve(details))) throw new NotApproved(`Not approved: ${action.label}`);
      approved = details.digest;
    }
    const expected = { pageKey: snapshot.pageKey, guard: snapshot.guards[node] };
    const target = await this.call<any>("prepare", action, expected, approved, Boolean(this.policy.money));
    if (target.stale) {
      if (approved) throw new ApprovalVoid(`The page changed after approval (${target.stale})`);
      throw new StalePage(`Target ${target.stale}`);
    }
    if (this.highlight) this.outline(target.rect);
    if (action.kind !== "select") {
      const at = { x: target.x, y: target.y, button: "left", clickCount: 1 };
      await Promise.all([
        this.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x, y: target.y }),
        this.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at }),
        this.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }),
      ]);
      if (action.kind === "fill") {
        await this.type(text ?? "");
        if (!this.policy.money && action.role === "textbox") {
          for (const key of this.policy.keysAfterTyping ?? []) {
            await this.press(key);
            if (key === "Enter") await this.call("accepted", text ?? "", 250);
          }
        }
      }
    }
    this.settling = { node, kind: action.kind, options: target.options };
    // If the click navigated away, the watcher went with the old page and there is nothing left to release.
    const { blocked } = await this.call<{ blocked: boolean }>("release").catch(() => ({ blocked: false }));
    if (blocked) {
      if (approved) throw new ApprovalVoid("The page changed as the approved click reached it, so it was blocked");
      throw new NotApproved("The page tried to submit a form without approval, so it was blocked");
    }
  }

  /** Marks a place on the page for whoever is watching. The page itself can't see it. */
  outline(rect: { x: number; y: number; width: number; height: number } | null): void {
    if (!rect) return void this.send("Overlay.hideHighlight").catch(() => undefined);
    const box = Object.fromEntries(Object.entries(rect).map(([k, v]) => [k, Math.round(v)]));
    void Promise.all([
      this.send("DOM.enable"),
      this.send("Overlay.enable"),
      this.send("Overlay.highlightRect", { ...box, color: { r: 255, g: 214, b: 64, a: 0.3 }, outlineColor: { r: 35, g: 64, b: 201, a: 1 } }),
    ]).catch(() => undefined);
  }

  private async press(key: "Enter" | "Escape"): Promise<void> {
    const event = { key, code: key, windowsVirtualKeyCode: key === "Enter" ? 13 : 27 };
    await Promise.all([
      this.send("Input.dispatchKeyEvent", { type: "keyDown", ...event, ...(key === "Enter" ? { text: "\r" } : {}) }),
      this.send("Input.dispatchKeyEvent", { type: "keyUp", ...event }),
    ]);
  }

  /** Replace the focused field's text, and check it arrived. Retyping is safe because it replaces, never appends. */
  private async type(text: string): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!(await this.call<boolean>("focusSettled", 500))) throw new StalePage("No editable field took focus");
      const selectAll = { key: "a", code: "KeyA", commands: ["selectAll"] };
      await Promise.all([
        this.send("Input.dispatchKeyEvent", { type: "keyDown", ...selectAll }),
        this.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA" }),
        this.send("Input.insertText", { text }),
      ]);
      if (await this.call<boolean>("typed", text)) return;
    }
    throw new StalePage("The field did not keep the typed text");
  }

  async close(): Promise<void> {
    this.stopListening();
    await this.connection.send("Target.detachFromTarget", { sessionId: this.session }).catch(() => undefined);
  }

  private async call<T>(name: string, ...args: unknown[]): Promise<T> {
    const contextId = (this.world ??= await this.createWorld());
    const expression = `__aa.${name}(${args.map((a) => JSON.stringify(a) ?? "undefined").join(",")})`;
    let response;
    try {
      response = await this.send("Runtime.evaluate", { expression, contextId, returnByValue: true, awaitPromise: true });
    } catch (error) {
      // Chrome drops the world when the page navigates.
      if (/context|navigated/i.test((error as Error).message)) {
        if (this.world === contextId) this.world = undefined;
        throw new StalePage("Page navigated");
      }
      throw error;
    }
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? "Page script failed");
    return response.result.value;
  }

  private async createWorld(): Promise<number> {
    const { executionContextId } = await this.send("Page.createIsolatedWorld", { frameId: this.frame, worldName: "any-action" });
    await this.send("Runtime.evaluate", { expression: INPAGE, contextId: executionContextId });
    return executionContextId;
  }
}
