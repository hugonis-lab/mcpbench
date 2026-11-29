import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  DEFAULT_THRESHOLDS_PATH,
  REPO_ROOT,
  evaluateBenchmarkGate,
  extractSuiteMetrics,
  formatGateReport,
  parseGateArgs,
} from "../scripts/bench-gate.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GATE_SCRIPT = path.resolve(__dirname, "../scripts/bench-gate.mjs");

async function loadJson(relPath) {
  return JSON.parse(await fs.readFile(path.resolve(REPO_ROOT, relPath), "utf8"));
}

test("evaluateBenchmarkGate passes all recorded 2026-11-23/24 before/after baselines offline", async () => {
  const result = await evaluateBenchmarkGate();

  assert.equal(result.ok, true, `expected gate pass, got failures: ${JSON.stringify(result.failures)}`);
  assert.equal(result.failedChecks, 0);
  assert.equal(result.suites.length, 4);
  assert.deepEqual(
    result.suites.map((s) => s.id),
    ["core-before", "core-after", "case-study-before", "case-study-after"]
  );
  assert.deepEqual(result.tolerances, {
    passRateDropPct: 5,
    latencyGrowthPct: 5,
    tokenTaxGrowthPct: 10,
  });

  // Verify key recorded baseline metrics from benchmarks/README.md are actively checked
  const findCheck = (suite, metric) =>
    result.checks.find((c) => c.suite === suite && c.metric === metric);

  const corePassAt1 = findCheck("core-after", "models.inkling-2-mini.passAt1");
  assert.equal(corePassAt1?.actual, 100);
  assert.equal(corePassAt1?.limit, 95);

  const coreMedian = findCheck("core-after", "models.inkling-2-mini.medianLatencyMs");
  assert.equal(coreMedian?.actual, 565);
  assert.equal(coreMedian?.limit, 593.3);

  const coreP95 = findCheck("core-after", "models.inkling-2-mini.p95LatencyMs");
  assert.equal(coreP95?.actual, 1553);
  assert.equal(coreP95?.limit, 1630.7);

  const coreAvgLat = findCheck("core-after", "models.inkling-2-mini.avgLatencyMs");
  assert.equal(coreAvgLat?.actual, 671.3);

  const corePromptTok = findCheck("core-after", "models.inkling-2-mini.avgPromptTokens");
  assert.equal(corePromptTok?.actual, 7536.8);

  const respReduction = findCheck("case-study-after", "reduction.responseAvgTokensPct");
  assert.equal(respReduction?.actual, 79);
  assert.equal(respReduction?.baseline, 79);

  const combinedReduction = findCheck("case-study-after", "reduction.combinedTokenTaxPct");
  assert.equal(combinedReduction?.actual, 66.5);

  const combinedAfter = findCheck("case-study-after", "responseTokenTax.combinedContextTokensPerRun");
  assert.equal(combinedAfter?.actual, 2045.5);
  assert.equal(combinedAfter?.limit, 2250.1);
});

test("evaluateBenchmarkGate rejects >5% pass-rate degradation and accepts <=5%", async () => {
  const coreBefore = await loadJson("benchmarks/tool-calling/results-core.json");
  const coreAfter = await loadJson("benchmarks/tool-calling/results-core-inkling-after.json");

  // Exactly 5% drop (100 -> 95.0) stays within tolerance when pass-rate delta also allows 5%
  const borderline = structuredClone(coreAfter);
  borderline.models[0].passRate = 95.0;
  borderline.models[0].passAt1 = 95.0;
  borderline.models[0].passPowK = 95.0;
  // Pass-rate gain drops from 12.5pp to 7.5pp -> delta check catches it unless only absolute passRate is considered;
  // check passAt1/passPowK checks themselves pass while delta check flags gain drop.
  const borderlineRes = await evaluateBenchmarkGate({
    suiteIds: ["core-after"],
    reportsOverride: { "core-before": coreBefore, "core-after": borderline },
  });
  const passAt1Check = borderlineRes.checks.find((c) => c.metric === "models.inkling-2-mini.passAt1");
  assert.equal(passAt1Check?.passed, true);

  // >5% drop (100 -> 94.9) MUST fail passRate, passAt1, and passPowK checks
  const regressed = structuredClone(coreAfter);
  regressed.models[0].passRate = 94.9;
  regressed.models[0].passAt1 = 94.9;
  regressed.models[0].passPowK = 94.9;
  const failRes = await evaluateBenchmarkGate({
    suiteIds: ["core-after"],
    reportsOverride: { "core-before": coreBefore, "core-after": regressed },
  });
  assert.equal(failRes.ok, false);
  assert.ok(
    failRes.failures.some((f) => f.metric === "models.inkling-2-mini.passAt1" && /94\.9%.*floor 95%/.test(f.reason))
  );
  assert.ok(
    failRes.failures.some((f) => f.metric === "models.inkling-2-mini.passPowK")
  );
});

test("evaluateBenchmarkGate rejects >5% median, p95, and average latency regressions", async () => {
  const coreBefore = await loadJson("benchmarks/tool-calling/results-core.json");
  const coreAfter = await loadJson("benchmarks/tool-calling/results-core-inkling-after.json");

  // +4.9% latency stays within budget (565 -> 593, 1553 -> 1630, trial latencies * 1.04)
  const withinBudget = structuredClone(coreAfter);
  withinBudget.models[0].medianLatencyMs = 593;
  withinBudget.models[0].p95LatencyMs = 1630;
  for (const r of withinBudget.results) {
    r.latencyMs = Math.round(r.latencyMs * 1.04);
    for (const tr of r.trials || []) {
      tr.latencyMs = Math.round(tr.latencyMs * 1.04);
    }
  }
  const passRes = await evaluateBenchmarkGate({
    suiteIds: ["core-after"],
    reportsOverride: { "core-before": coreBefore, "core-after": withinBudget },
  });
  assert.equal(passRes.ok, true, `expected +4.9% latency to pass, got: ${JSON.stringify(passRes.failures)}`);

  // +6% latency breaches median, p95, and avgLatencyMs budgets
  const slow = structuredClone(coreAfter);
  slow.models[0].medianLatencyMs = 599;
  slow.models[0].p95LatencyMs = 1647;
  for (const r of slow.results) {
    r.latencyMs = Math.round(r.latencyMs * 1.08);
    for (const tr of r.trials || []) {
      tr.latencyMs = Math.round(tr.latencyMs * 1.08);
    }
  }
  const failRes = await evaluateBenchmarkGate({
    suiteIds: ["core-after"],
    reportsOverride: { "core-before": coreBefore, "core-after": slow },
  });
  assert.equal(failRes.ok, false);
  assert.ok(failRes.failures.some((f) => f.metric === "models.inkling-2-mini.medianLatencyMs"));
  assert.ok(failRes.failures.some((f) => f.metric === "models.inkling-2-mini.p95LatencyMs"));
  assert.ok(failRes.failures.some((f) => f.metric === "models.inkling-2-mini.avgLatencyMs"));
});

test("evaluateBenchmarkGate rejects >10% combined token tax and response-tax regressions", async () => {
  const csBefore = await loadJson("benchmarks/case-study/results-before.json");
  const csAfter = await loadJson("benchmarks/case-study/results-after.json");

  // +9.5% token tax stays inside 10% tolerance
  const within = structuredClone(csAfter);
  within.responseTokenTax.avgTokensPerCall = 73.2;
  within.responseTokenTax.combinedContextTokensPerRun = 2240;
  const passRes = await evaluateBenchmarkGate({
    suiteIds: ["case-study-after"],
    reportsOverride: { "case-study-before": csBefore, "case-study-after": within },
  });
  assert.equal(passRes.ok, true, `expected +9.5% token tax to pass, got: ${JSON.stringify(passRes.failures)}`);

  // +15% combined token tax and response tax collapse (-79% -> -65%) MUST fail
  const bloated = structuredClone(csAfter);
  bloated.responseTokenTax.avgTokensPerCall = 111.3; // -65.0% reduction vs 318.1 (floor 71.1%)
  bloated.responseTokenTax.combinedContextTokensPerRun = 2352.3; // +15% vs 2045.5
  const failRes = await evaluateBenchmarkGate({
    suiteIds: ["case-study-after"],
    reportsOverride: { "case-study-before": csBefore, "case-study-after": bloated },
  });
  assert.equal(failRes.ok, false);
  assert.ok(failRes.failures.some((f) => f.metric === "responseTokenTax.avgTokensPerCall"));
  assert.ok(failRes.failures.some((f) => f.metric === "responseTokenTax.combinedContextTokensPerRun"));
  assert.ok(failRes.failures.some((f) => f.metric === "reduction.responseAvgTokensPct"));
});

test("evaluateBenchmarkGate fails closed when required models or metrics are missing", async () => {
  const coreBefore = await loadJson("benchmarks/tool-calling/results-core.json");
  const broken = structuredClone(await loadJson("benchmarks/tool-calling/results-core-inkling-after.json"));
  broken.models = [];
  broken.responseTokenTax = null;

  const res = await evaluateBenchmarkGate({
    suiteIds: ["core-after"],
    reportsOverride: { "core-before": coreBefore, "core-after": broken },
  });
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.metric === "models.inkling-2-mini"));
  assert.ok(res.failures.some((f) => f.metric === "responseTokenTax.combinedContextTokensPerRun"));
});

test("parseGateArgs honors CLI flags and 12-Factor environment overrides", () => {
  const opts = parseGateArgs(
    ["--suite", "core-after", "--candidate", "tmp/fresh.json", "--json"],
    {
      MCPBENCH_GATE_MAX_PASS_DROP_PCT: "3",
      MCPBENCH_GATE_MAX_LATENCY_GROWTH_PCT: "7.5",
      MCPBENCH_GATE_MAX_TOKEN_GROWTH_PCT: "12",
    }
  );
  assert.deepEqual(opts.suiteIds, ["core-after"]);
  assert.equal(opts.overrides["core-after"], "tmp/fresh.json");
  assert.equal(opts.json, true);
  assert.deepEqual(opts.tolerancesOverride, {
    passRateDropPct: 3,
    latencyGrowthPct: 7.5,
    tokenTaxGrowthPct: 12,
  });

  // CLI flag overrides env var
  const overridden = parseGateArgs(
    ["--max-latency-growth-pct", "2.5"],
    { MCPBENCH_GATE_MAX_LATENCY_GROWTH_PCT: "9" }
  );
  assert.equal(overridden.tolerancesOverride.latencyGrowthPct, 2.5);
  assert.equal(overridden.thresholdsPath, DEFAULT_THRESHOLDS_PATH);
});

test("CLI scripts/bench-gate.mjs exits 0 on pass, supports --json, and exits 1 on regressed candidate", async () => {
  // Default run exits 0 with human-readable PASS output
  const okRun = await execFileAsync(process.execPath, [GATE_SCRIPT], { cwd: REPO_ROOT });
  assert.match(okRun.stdout, /mcpbench benchmark regression gate PASS/);
  assert.match(okRun.stdout, /\[PASS\] core-after/);
  assert.match(okRun.stdout, /\[PASS\] case-study-after/);

  // JSON mode parses cleanly
  const jsonRun = await execFileAsync(process.execPath, [GATE_SCRIPT, "--json"], { cwd: REPO_ROOT });
  const parsed = JSON.parse(jsonRun.stdout);
  assert.equal(parsed.ok, true);
  assert.ok(parsed.totalChecks >= 40);
  assert.match(formatGateReport(parsed), /PASS/);

  // Regressed fresh candidate JSON triggers non-zero exit code 1
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "mcpbench-gate-test-"));
  try {
    const coreAfter = await loadJson("benchmarks/tool-calling/results-core-inkling-after.json");
    coreAfter.models[0].medianLatencyMs = 700; // +23.9% > 5% ceiling
    const candidatePath = path.join(tmpDir, "regressed-core-after.json");
    await fs.writeFile(candidatePath, JSON.stringify(coreAfter, null, 2), "utf8");

    await assert.rejects(
      () =>
        execFileAsync(
          process.execPath,
          [GATE_SCRIPT, "--suite", "core-after", "--candidate", candidatePath],
          { cwd: REPO_ROOT }
        ),
      (err) => {
        assert.equal(err.code, 1);
        assert.match(err.stdout, /mcpbench benchmark regression gate FAIL/);
        assert.match(err.stdout, /medianLatencyMs: 700ms exceeded ceiling 593\.3ms/);
        return true;
      }
    );

    // Confirm extractSuiteMetrics works cleanly on candidate
    const extracted = extractSuiteMetrics(coreAfter);
    assert.equal(extracted.models["inkling-2-mini"].medianLatencyMs, 700);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
