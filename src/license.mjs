import os from "node:os";
import path from "node:path";

/**
 * mcpbench is 100% MIT open-source with zero artificial caps on models, cases,
 * trials, or MCP servers.
 */
const UNLIMITED_FEATURES = Object.freeze({
  htmlReport: true,
  schemaAudit: true,
  diffGate: true,
  compareReport: true,
  stressPack: true,
  toolSearchEval: true,
  responseTokenTax: true,
  multiStepTrajectories: true,
  unlimitedMatrix: true,
  ciAnnotations: true,
});

const UNLIMITED_LIMITS = Object.freeze({
  tier: "mit",
  maxModels: Infinity,
  maxCases: Infinity,
  maxServers: Infinity,
  features: UNLIMITED_FEATURES,
});

/**
 * Retained for backwards compatibility with callers importing TIER_LIMITS.
 * All tiers have identical, uncrippled, unlimited capabilities.
 */
export const TIER_LIMITS = Object.freeze({
  mit: UNLIMITED_LIMITS,
  open: UNLIMITED_LIMITS,
  free: UNLIMITED_LIMITS,
  pro: UNLIMITED_LIMITS,
});

export function isValidLicenseKeyFormat(key) {
  return typeof key === "string" && key.trim().length > 0;
}

export function getLicenseFilePath(homeDir = null, env = process.env) {
  if (!homeDir && env?.XDG_CONFIG_HOME) {
    return path.join(env.XDG_CONFIG_HOME, "mcpbench", "license.json");
  }
  const baseHome = homeDir || os.homedir();
  return path.join(baseHome, ".config", "mcpbench", "license.json");
}

/**
 * Resolve runtime license metadata. Always returns uncrippled MIT access.
 */
export function resolveLicense() {
  return {
    tier: "mit",
    license: "MIT",
    valid: true,
    source: "mit-open-source",
    keyPreview: null,
    limits: UNLIMITED_LIMITS,
    warning: null,
  };
}

/**
 * Retained for API compatibility; never imposes caps or warnings.
 */
export function checkTierLimits(_suite = {}, license = resolveLicense()) {
  return {
    ok: true,
    tier: license?.tier || "mit",
    warnings: [],
  };
}
