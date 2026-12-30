import { expect, test } from "vitest";
import { invented, notShown, type Plan } from "../src/brain/plan.ts";

const address = "0x52908400098527886E0F7030069857D2E4169EE7";
const plan = (texts: string[]): Plan => ({ site: "exchange", goal: "", missing: [], values: texts.map((text) => ({ name: text, text, expect: text })) });

test("an address the person did not write is caught, even one character off", () => {
  expect(invented(plan([address, "25"]), `Send 25 USDC to ${address}`)).toEqual([]);
  expect(invented(plan([address.replace("7", "8")]), `Send 25 USDC to ${address}`)).toHaveLength(1);
});

test("the page must show every planned value as a whole word", () => {
  const page = `Asset\nUSDC\nNetwork\nBase\nTo\n${address}\nAmount\n25 USDC`;
  expect(notShown(plan(["usdc", "Base", address, "25"]), page)).toEqual([]);
  expect(notShown(plan(["25"]), page.replace("25 USDC", "125 USDC"))).toEqual(["25"]);
  expect(notShown(plan([address]), page.toLowerCase())).toEqual([address]);
});
