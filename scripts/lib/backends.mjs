import { HARNESSES, builtin } from "./registry.mjs";

export { ollamaContextWindow } from "../backends/ollama.mjs";
export { jobScratchDir } from "./harnesses/shared.mjs";

// The command line of a job: the backend's definition, run by its harness (scripts/lib/harnesses/).
// definition: the backend's definition; without one, the built-in backend of that name.
// harness: the harness a definition without one was given when the job started.
// contextWindow: the context the server gives the model, when something states it.
export function buildInvocation(backend, { definition = builtin(backend), harness = definition?.harness, ...job }) {
  if (!definition || !HARNESSES[harness]) {
    throw new Error(`unknown backend ${backend}`);
  }
  return HARNESSES[harness].build(definition, job);
}
