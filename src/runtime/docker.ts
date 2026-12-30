import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { RunningBrowser, Runtime } from "./types.ts";

const exec = promisify(execFile);
const NAME = "any-action-vm";
const IMAGE = "onkernel/chromium-headful:97a35fa";

/**
 * A Linux desktop with Chrome that you can watch at `liveViewUrl` (Kernel's open-source image). An already running one
 * is reused and left running, so the picture never disappears between runs.
 *
 * AA_DOCKER_ARGS holds extra `docker` options such as "--context desktop-linux", AA_DOCKER_LABELS extra `run` options.
 *
 * `hosts` are names that lead to this computer from inside the VM, so local demo sites can have a proper address.
 */
export function dockerVm({ hosts = ["fakex.test"] }: { hosts?: string[] } = {}): Runtime {
  const words = (name: string) => (process.env[name] ?? "").split(/\s+/).filter(Boolean);
  const docker = async (...args: string[]) => (await exec("docker", [...words("AA_DOCKER_ARGS"), ...args])).stdout.trim();
  const vm = { cdpUrl: "http://127.0.0.1:9222", liveViewUrl: "http://127.0.0.1:8080/" };
  return {
    name: "vm",
    async start(): Promise<RunningBrowser> {
      if (await docker("ps", "-q", "--filter", `name=^${NAME}$`)) return { ...vm, stop: async () => {} };
      await docker("run", "-d", "--rm", "--name", NAME, ...words("AA_DOCKER_LABELS"), ...hosts.flatMap((name) => ["--add-host", `${name}:host-gateway`]),
        // Chrome's own sandbox needs user namespaces, which Docker's default filter blocks. Narrower than --privileged.
        "--security-opt", "seccomp=unconfined", "--memory", "4096m", "--tmpfs", "/dev/shm:size=1g",
        // Only this computer may reach it: whoever can open these ports controls the browser.
        "-p", "127.0.0.1:9222:9222", "-p", "127.0.0.1:8080:8080", "-p", "127.0.0.1:56000-56100:56000-56100/udp",
        "-e", "DISPLAY_NUM=1", "-e", "WIDTH=1280", "-e", "HEIGHT=720", "-e", "NEKO_DESKTOP_SCREEN=1280x720@30", "-e", "RUN_AS_ROOT=false",
        // Only hides the "Chrome for Testing" bar, which takes a tenth of the picture.
        "-e", "CHROMIUM_FLAGS=--test-type=gpu", "-e", "ENABLE_WEBRTC=true",
        "-e", "NEKO_WEBRTC_EPR=56000-56100", "-e", "NEKO_WEBRTC_NAT1TO1=127.0.0.1", IMAGE);
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        if (await fetch(`${vm.cdpUrl}/json/version`).then((r) => r.ok, () => false)) return { ...vm, stop: async () => void (await docker("rm", "-f", NAME)) };
        await new Promise((r) => setTimeout(r, 200));
      }
      await docker("rm", "-f", NAME);
      throw new Error("Chrome in the VM did not start within 30 seconds");
    },
  };
}
