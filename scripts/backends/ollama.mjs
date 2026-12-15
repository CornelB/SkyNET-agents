import { readGpu } from "../lib/gpu.mjs";
import { runCommand } from "../lib/process.mjs";
import { ollamaHostEnv, selectOllamaServer } from "../lib/selector.mjs";
import { TIERS, tierIndex } from "../lib/tier-names.mjs";

// The context ollama serves a model with, as stated: its num_ctx parameter, else OLLAMA_CONTEXT_LENGTH;
// never above the trained context length. undefined when nothing states it or ollama cannot show the
// model: ollama's own default depends on VRAM, and a guess passed to codex is worse than none.
// host: the server the selector picked (null or undefined = the default server).
export function ollamaContextWindow(model, { run = runCommand, env = process.env, host } = {}) {
  const result = host ? run("ollama", ["show", model], { env: { ...process.env, ...ollamaHostEnv(host) } }) : run("ollama", ["show", model]);
  if (result.error || result.status !== 0) {
    return undefined;
  }
  const field = (re) => Number((result.stdout ?? "").match(re)?.[1]) || undefined;
  const ctx = field(/^\s*num_ctx\s+(\d+)\s*$/m) ?? (Number(env.OLLAMA_CONTEXT_LENGTH) || undefined);
  const max = field(/^\s*context length\s+(\d+)\s*$/m);
  return ctx && max ? Math.min(ctx, max) : ctx;
}

const MODEL_ENV = "OLLAMA_CODING_MODEL";
const TIER_ENV = "OLLAMA_CODING_MODEL_TIER";

// Ollama runs through codex --oss, so it gets codex's harness and sandbox. Its model and tier come
// from the environment (Claude Code settings env); skynet saves neither, so `--map` is refused.
// Its server is the one OLLAMA_SELECTOR names, else the default server.
export default Object.freeze({
  name: "ollama",
  harness: "codex",
  oss: true,
  billing: "local",
  modelEnv: MODEL_ENV,
  tierEnv: TIER_ENV,
  serverEnv: ollamaHostEnv,
  // What routing may ask. The selector and the GPU are read only when a walk gets that far.
  // A selector answer replaces the GPU read: the selector judges whether its server is free.
  facts(env = process.env) {
    const model = env[MODEL_ENV] || undefined;
    return {
      model,
      tier: TIERS[tierIndex(env[TIER_ENV])] ?? null,
      select: () => (model ? selectOllamaServer("coding", model) : undefined),
      readGpu: () => readGpu({ model })
    };
  },
  contextWindow: (model, host) => ollamaContextWindow(model, { host }),
  status: (found) => (found.installed ? `models: ${found.models.join(", ") || "none"}` : "missing")
});
