// The tier map names families only, never a version. codexbar reports agy as `antigravity`.
export default Object.freeze({
  name: "agy",
  harness: "agy",
  models: "family",
  tiers: Object.freeze({ haiku: ["hydrogen@medium"], sonnet: ["hydrogen@high"], opus: ["neon@xhigh"], fable: ["neon@xhigh", "carbon@high"] }),
  usage: Object.freeze({ provider: "antigravity" }),
  status: (found) => (found.installed ? "installed" : "missing")
});
