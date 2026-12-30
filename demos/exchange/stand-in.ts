import type { Page, Snapshot } from "../../src/browser/page.ts";
import type { CommitDetails } from "../../src/gate.ts";
import type { Exchange, Mail } from "./server.ts";

/** Fakex's email describes a different withdrawal than the one that was approved. */
export class WrongMail extends Error {}

/**
 * What a careful person does before typing a withdrawal code: read the email. The page could lie about where the money
 * goes; the email comes from Fakex itself. Throws if it describes anything other than what was approved.
 */
export function checkMail(mail: Mail | undefined, approved: CommitDetails | undefined): void {
  if (!mail?.withdrawal) return;
  const shown = (label: string) => approved?.fields.find((f) => f.label === label)?.value;
  const { asset, network, address, amount } = mail.withdrawal;
  if (shown("Network") !== network || shown("To") !== address || shown("Amount") !== `${amount} ${asset}`)
    throw new WrongMail(`Fakex's email says ${amount} ${asset} on ${network} to ${address}. That isn't what you approved, so the code was not entered. Nothing was sent.`);
}

/**
 * Plays the person on Fakex: signs in, passes the captcha and types the emailed codes, all with made-up details. It is
 * not part of the agent and works on Fakex only, because Fakex hands it the answers. It cannot solve a real captcha,
 * and it refuses to type anywhere else. On a real exchange this is the person's job.
 */
export function standIn(exchange: Exchange, page: Page, fakexUrl: string, approved: () => CommitDetails | undefined) {
  const evaluate = async (expression: string) => (await page.send("Runtime.evaluate", { expression, returnByValue: true })).result.value;
  const onFakex = async () => {
    if ((await evaluate("location.origin")) !== new URL(fakexUrl).origin) throw new Error("The stand-in only works on Fakex");
  };
  const click = async (selector: string) => {
    const deadline = Date.now() + 3000;
    let at: [number, number] | null = null;
    while (!at && Date.now() < deadline) {
      at = await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}), r = e?.getBoundingClientRect(); return r?.width && !e.disabled ? [r.x + r.width / 2, r.y + r.height / 2] : null; })()`);
      if (!at) await new Promise((r) => setTimeout(r, 15));
    }
    if (!at) throw new Error(`The stand-in could not find ${selector}`);
    page.onSpot({ x: at[0], y: at[1] });
    const mouse = { x: at[0], y: at[1], button: "left", clickCount: 1 };
    await Promise.all([page.send("Input.dispatchMouseEvent", { type: "mousePressed", ...mouse }), page.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...mouse })]);
  };
  const type = async (selector: string, text: string) => { await click(selector); await page.send("Input.insertText", { text }); };

  return async (kind: NonNullable<Snapshot["person"]>): Promise<string> => {
    await onFakex();
    if (kind === "sign-in") {
      const name = "user" + Math.random().toString(36).slice(2, 6);
      await type("#email", `${name}@fakex.test`);
      await type("#password", crypto.randomUUID());
      await click("#sign-in");
      return "Signed in";
    }
    if (kind === "captcha") {
      for (const tile of exchange.captchaAnswer()) await click(`#tile-${tile}`);
      await click("#captcha-done");
      return "Passed the captcha";
    }
    const mail = exchange.outbox.at(-1);
    if (!mail) throw new Error("Fakex has not sent a code");
    checkMail(mail, approved());
    await type("#code", mail.code);
    await click("#code-done");
    return mail.withdrawal ? "Entered the withdrawal code" : "Entered the sign-in code";
  };
}
