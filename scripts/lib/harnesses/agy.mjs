import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export function readAgySlugs({ spawn = spawnSync } = {}) {
  try {
    const result = spawn("agy", ["models"], { encoding: "utf8", timeout: 10000, killSignal: "SIGKILL" });
    if (result.error || result.status !== 0 || result.signal) return null;
    return (result.stdout ?? "").split(/\r?\n/).filter((line) => line.includes("\t")).map((line) => line.split("\t")[0]);
  } catch {
    return null;
  }
}

// agy takes the prompt as -p=<text> (it does not read stdin; the = keeps a leading "-" from reading as a flag).
// agy runs with --sandbox (read-only shell, no network) and this plugin's own permissions file per mode
// (--settings replaces the user's agy permissions for that run; the project, and the model when no tier map names one,
// still come from the user's file).
// Read jobs: read files only, the rest denied. Write jobs: read, write and shell; URL reads and MCP denied.
// A tool with no rule ends a headless run with no output, so leaving the sandbox (no rule) ends a write job.
// Never deny unsandboxed(*) in the write file: that rule also denies every sandboxed shell command.
// No --mode plan: it waits for a Proceed click and never does the task.
const SETTINGS = {
  read: fileURLToPath(new URL("../../agy-settings-read.json", import.meta.url)),
  write: fileURLToPath(new URL("../../agy-settings-write.json", import.meta.url))
};

export const agy = {
  name: "agy",
  // The sandbox shell cannot write, so builds and tests that write files fail.
  shellReadOnly: true,
  // The effort is the last part of an agy slug, so a tier entry must name it.
  effortInSlug: true,
  listModels: () => readAgySlugs(),
  build(_def, { mode, outFile, prompt, model }) {
    const write = mode === "write";
    const args = ["--output-format", "text", ...(write ? ["--mode", "accept-edits"] : []), "--print-timeout", "0s", "--sandbox", "--settings", SETTINGS[write ? "write" : "read"]];
    // Without a model the user's agy settings file decides.
    if (model) args.push("--model", model);
    return { cmd: "agy", args: [...args, `-p=${prompt}`], stdoutFile: outFile };
  }
};
