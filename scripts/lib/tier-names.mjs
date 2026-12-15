export const TIERS = Object.freeze(["haiku", "sonnet", "opus", "fable"]);

export function tierIndex(name) {
  return typeof name === "string" ? TIERS.indexOf(name.trim().toLowerCase()) : -1;
}
