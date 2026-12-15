import os from "node:os";
import path from "node:path";

// A write job's scratch files (helper scripts, test harnesses) go here, never in the work tree:
// the prompt names it and delegate creates it. codex workspace-write includes the temp dir, agy write
// settings allow write_file(*), opencode is allowed this prefix only.
export const SCRATCH_PREFIX = path.join(os.tmpdir(), "skynet-job-");
export function jobScratchDir(jobId) {
  return `${SCRATCH_PREFIX}${jobId}`;
}

// The provider id a harness gives a backend's `endpoint`. Fixed: codex refuses reserved ids and
// ids with a dot, and opencode needs the id in the model name.
export const ENDPOINT_PROVIDER = "skynet";
