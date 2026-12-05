/**
 * Local dev: the price relay and the worker runner together, output prefixed, both
 * stopped on Ctrl-C. `pnpm dev` at the root runs this alongside the API and the frontend.
 * The test trader (dev-only positions) is opt-in: DEV_TEST_TRADER=1.
 */
import { spawn, type ChildProcess } from "node:child_process";

const procs: [string, string][] = [
  ["relay", "src/price-relay.ts"],
  ["runner", "src/runner.ts"],
  ...(process.env.DEV_TEST_TRADER === "1" ? ([["trader", "src/hours/test-trader.ts"]] as [string, string][]) : []),
];

const children: ChildProcess[] = [];
let stopping = false;

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const c of children) c.kill("SIGTERM");
  setTimeout(() => process.exit(code), 3000).unref();
}

for (const [name, file] of procs) {
  const c = spawn("tsx", [file], { stdio: ["ignore", "pipe", "pipe"], env: process.env });
  const tag = `[${name}] `;
  const pipe = (src: NodeJS.ReadableStream, dst: NodeJS.WritableStream) => {
    let buf = "";
    src.on("data", (d: Buffer) => {
      buf += d.toString();
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const l of lines) dst.write(tag + l + "\n");
    });
  };
  pipe(c.stdout!, process.stdout);
  pipe(c.stderr!, process.stderr);
  c.on("exit", (code) => {
    if (stopping) return;
    console.error(`${tag}exited with ${code}; stopping workers`);
    stop(code ?? 1);
  });
  children.push(c);
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
