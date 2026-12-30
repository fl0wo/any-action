import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { RunningBrowser, Runtime } from "./types.ts";

const exec = promisify(execFile);
const NAME = "any-action-vm";
/** The image's own video settings, minus the VM's pointer. Whoever watches already has one, and two is confusing.
 * It says "no" because the player looks for "show-pointer=false" and turns that back on for the stream people watch. */
const VIDEO = "ximagesrc display-name={display} show-pointer=no use-damage=false ! video/x-raw,framerate=25/1 ! videoconvert ! queue ! vp8enc name=encoder " +
  "target-bitrate=1996800 cpu-used=4 end-usage=cbr threads=4 deadline=1 undershoot=95 buffer-size=12288 buffer-initial-size=6144 buffer-optimal-size=9216 " +
  "keyframe-max-dist=25 min-quantizer=4 max-quantizer=20 ! appsink name=appsink";
const IMAGE = "onkernel/chromium-headful:97a35fa";

/**
 * A Linux desktop with Chrome that you can watch at `liveViewUrl` (Kernel's open-source image). An already running one
 * is reused and left running, so the picture never disappears between runs.
 *
 * AA_DOCKER_ARGS holds extra `docker` options such as "--context desktop-linux", AA_DOCKER_LABELS extra `run` options.
 *
 * `hosts` are names that lead to this computer from inside the VM, so local demo sites can have a proper address.
 * `liveViewCss` restyles the live view of a VM started here, such as the pointer shown over it.
 */
export function dockerVm({ hosts = ["fakex.test"], liveViewCss = "" }: { hosts?: string[]; liveViewCss?: string } = {}): Runtime {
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
        "-e", "NEKO_WEBRTC_EPR=56000-56100", "-e", "NEKO_WEBRTC_NAT1TO1=127.0.0.1", "-e", `NEKO_CAPTURE_VIDEO_PIPELINE=${VIDEO}`, IMAGE);
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        if (await fetch(`${vm.cdpUrl}/json/version`).then((r) => r.ok, () => false)) {
          if (liveViewCss) await docker("exec", "-e", `CSS=${liveViewCss}`, NAME, "python3", "-c",
            "import os; p='/var/www/index.html'; s=open(p).read(); open(p,'w').write(s.replace('</head>', '<style>'+os.environ['CSS']+'</style></head>', 1))");
          return { ...vm, stop: async () => void (await docker("rm", "-f", NAME)) };
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      await docker("rm", "-f", NAME);
      throw new Error("Chrome in the VM did not start within 30 seconds");
    },
  };
}
