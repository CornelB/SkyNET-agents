import { BUILTIN } from "./registry.mjs";

// The built-in backends that run through OpenCode, by name: prefix (OpenCode's provider id), label
// (the provider's name in `opencode auth list`) and roles. They are described in scripts/backends/.
export const OPENCODE_PROVIDERS = Object.freeze(Object.fromEntries(BUILTIN.filter((def) => def.harness === "opencode")
  .map((def) => [def.name, Object.freeze({ prefix: def.provider, label: def.label, roles: def.roles })])));
