// Placeholder for steps whose API specs are not available yet.
// Do not add endpoints or fields here until the spec is confirmed.
import type { Step } from "./types.js";

export function pendingStep(name: "token" | "market" | "translation"): Step {
  return {
    name,
    implemented: false,
    async run() {
      throw new Error(`step "${name}" is not implemented yet (API spec pending)`);
    },
  };
}
