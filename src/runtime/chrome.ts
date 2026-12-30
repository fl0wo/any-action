import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Runtime, RunningBrowser } from "./types.ts";

const MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/** Chrome on this machine, in its own profile. Used for tests and as the speed baseline for the VM. */
export function localChrome(options: { headless?: boolean; profileDir?: string; binary?: string } = {}): Runtime {
  return {
    name: "chrome",
    async start(): Promise<RunningBrowser> {
      const temporary = !options.profileDir;
      const profile = options.profileDir ?? (await mkdtemp(join(tmpdir(), "any-action-")));
      if (!temporary) await mkdir(profile, { recursive: true });
      const portFile = join(profile, "DevToolsActivePort");
      await rm(portFile, { force: true });
      const child = spawn(
        options.binary ?? process.env.CHROME_BIN ?? MAC_CHROME,
        [
          `--user-data-dir=${profile}`,
          "--remote-debugging-port=0",
          "--no-first-run",
          "--no-default-browser-check",
          "--window-size=1280,800",
          ...(options.headless ? ["--headless=new"] : []),
          "about:blank",
        ],
        { stdio: "ignore" },
      );
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      const stop = async () => {
        if (child.exitCode === null) child.kill();
        await exited;
        if (temporary) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      };
      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline && child.exitCode === null) {
        const port = (await readFile(portFile, "utf8").catch(() => "")).split("\n")[0];
        if (port) return { cdpUrl: `http://127.0.0.1:${port}`, stop };
        await new Promise((r) => setTimeout(r, 20));
      }
      await stop();
      throw new Error("Chrome did not open its control port");
    },
  };
}
