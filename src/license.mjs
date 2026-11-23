import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Polar.sh-compatible license key patterns:
 * - Standard Polar format: PREFIX-XXXX-XXXX-XXXX-XXXX (or UUID)
 * - mcpbench format: MCPB-XXXX-XXXX-XXXX-XXXX
 */
const LICENSE_PATTERNS = [
  /^MCPB-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/i,
  /^POLAR_[A-Z0-9_-]{16,}$/i,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
];

export const TIER_LIMITS = {
  free: {
    tier: "free",
    maxModels: 2,
    maxCases: 15,
    maxServers: 1,
    features: {
      htmlReport: true,
      schemaAudit: true,
      diffGate: true,
      stressPack: true,
      unlimitedMatrix: false,
      ciAnnotations: false,
    },
  },
  pro: {
    tier: "pro",
    maxModels: Infinity,
    maxCases: Infinity,
    maxServers: Infinity,
    features: {
      htmlReport: true,
      schemaAudit: true,
      diffGate: true,
      stressPack: true,
      unlimitedMatrix: true,
      ciAnnotations: true,
    },
  },
};

export function isValidLicenseKeyFormat(key) {
  if (typeof key !== "string") return false;
  const trimmed = key.trim();
  return LICENSE_PATTERNS.some((re) => re.test(trimmed));
}

export function getLicenseFilePath(homeDir = os.homedir()) {
  return path.join(homeDir, ".config", "mcpbench", "license.json");
}

/**
 * Resolve current license status without making any paid/network calls.
 * Priority:
 *  1. MCPBENCH_PRO=1|true
 *  2. MCPBENCH_LICENSE env var
 *  3. ~/.config/mcpbench/license.json
 */
export function resolveLicense({ env = process.env, homeDir = os.homedir() } = {}) {
  if (env.MCPBENCH_PRO === "1" || env.MCPBENCH_PRO?.toLowerCase() === "true") {
    return {
      tier: "pro",
      valid: true,
      source: "env:MCPBENCH_PRO",
      keyPreview: "PRO-UNLOCKED",
      limits: TIER_LIMITS.pro,
    };
  }

  const envKey = env.MCPBENCH_LICENSE?.trim();
  if (envKey) {
    const valid = isValidLicenseKeyFormat(envKey);
    return {
      tier: valid ? "pro" : "free",
      valid,
      source: "env:MCPBENCH_LICENSE",
      keyPreview: maskKey(envKey),
      limits: valid ? TIER_LIMITS.pro : TIER_LIMITS.free,
      warning: valid ? null : "MCPBENCH_LICENSE does not match a valid Polar.sh / MCPB key format; falling back to free tier.",
    };
  }

  const filePath = getLicenseFilePath(homeDir);
  if (existsSync(filePath)) {
    try {
      const parsed = JSON.parse(readFileSync(filePath, "utf8"));
      const fileKey = String(parsed.key || parsed.license_key || "").trim();
      const valid = isValidLicenseKeyFormat(fileKey);
      return {
        tier: valid ? "pro" : "free",
        valid,
        source: `file:${filePath}`,
        keyPreview: maskKey(fileKey),
        organizationId: parsed.organization_id || null,
        limits: valid ? TIER_LIMITS.pro : TIER_LIMITS.free,
        warning: valid ? null : "Stored license key is malformed; falling back to free tier.",
      };
    } catch {
      return {
        tier: "free",
        valid: false,
        source: `file:${filePath}`,
        keyPreview: null,
        limits: TIER_LIMITS.free,
        warning: "Could not parse license file; falling back to free tier.",
      };
    }
  }

  return {
    tier: "free",
    valid: true,
    source: "default",
    keyPreview: null,
    limits: TIER_LIMITS.free,
    warning: null,
  };
}

/**
 * Evaluate suite against active tier limits.
 * Returns { ok, warnings } — enforces hard error only when `strict: true`.
 */
export function checkTierLimits(suite, license = resolveLicense(), { strict = false } = {}) {
  const warnings = [];
  const modelCount = Array.isArray(suite.models) ? suite.models.length : 0;
  const caseCount = Array.isArray(suite.cases) ? suite.cases.length : 0;

  if (modelCount > license.limits.maxModels) {
    warnings.push(
      `Suite defines ${modelCount} models (free tier limit: ${license.limits.maxModels}). Set MCPBENCH_LICENSE or MCPBENCH_PRO=1 for unlimited matrix runs.`
    );
  }
  if (caseCount > license.limits.maxCases) {
    warnings.push(
      `Suite defines ${caseCount} test cases (free tier limit: ${license.limits.maxCases}). Set MCPBENCH_LICENSE or MCPBENCH_PRO=1 for unlimited suites.`
    );
  }

  return {
    ok: !strict || warnings.length === 0,
    tier: license.tier,
    warnings,
  };
}

function maskKey(key) {
  if (!key) return null;
  if (key.length <= 8) return "****";
  return `${key.slice(0, 5)}…${key.slice(-4)}`;
}
