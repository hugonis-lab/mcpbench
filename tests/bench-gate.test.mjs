import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  DEFAULT_SUITES,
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

test("evaluateBenchmarkGate passes all recorded 2026-11-23/28 baselines offline (including bloat and latency-baseline)", async () => {
  const result = await evaluateBenchmarkGate();

  assert.equal(result.ok, true, `expected gate pass, got failures: ${JSON.stringify(result.failures)}`);
  assert.equal(result.failedChecks, 0);
  assert.equal(result.suites.length, 6);
  assert.deepEqual(
    result.suites.map((s) => s.id),
    [...DEFAULT_SUITES]
  );
  assert.deepEqual(
    result.suites.map((s) => s.id),
    ["core-before", "core-after", "case-study-before", "case-study-after", "bloat", "latency-baseline"]
  );
  for (const s of result.suites) {
    assert.match(s.recordedDate, /^\d{4}-\d{2}-\d{2}$/);
  }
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

  // Verify bloat stress-test suite metrics
  const bloatSchemaTokens = findCheck("bloat", "schemaAudit.estimatedTokens");
  assert.equal(bloatSchemaTokens?.actual, 35440);
  assert.equal(bloatSchemaTokens?.limit, 38984);

  const bloatToolCount = findCheck("bloat", "schemaAudit.toolCount");
  assert.equal(bloatToolCount?.actual, 100);
  assert.equal(bloatToolCount?.limit, 100);

  const bloatSuiteCases = findCheck("bloat", "suiteFile.caseCount");
  assert.equal(bloatSuiteCases?.actual, 10);

  const bloatInklingP95 = findCheck("bloat", "models.inkling-2-mini.p95LatencyMs");
  assert.equal(bloatInklingP95?.actual, 16323);

  const bloatGlmPrompt = findCheck("bloat", "models.glm-5.3-flash.avgPromptTokens");
  assert.equal(bloatGlmPrompt?.actual, 34343);

  // Verify latency-baseline artifact & harness checks
  const lbCoreThroughput = findCheck("latency-baseline", "models.resultsCore/inkling-2-mini.throughputPerSec");
  assert.equal(lbCoreThroughput?.actual, 1.594);
  assert.equal(lbCoreThroughput?.limit, 1.514);

  const lbCaseStudyGlm = findCheck("latency-baseline", "models.caseStudy/glm-5.3-flash.medianLatencyMs");
  assert.equal(lbCaseStudyGlm?.actual, 2089);

  const lbReplayBudget = findCheck("latency-baseline", "harness.replaySuite.budgetWallMs");
  assert.equal(lbReplayBudget?.actual, 1200);
  assert.equal(lbReplayBudget?.limit, 1260);

  const lbSmokeBudget = findCheck("latency-baseline", "harness.smokeBenchmark.maxLoopbackModelMedianMs");
  assert.equal(lbSmokeBudget?.actual, 500);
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

test("evaluateBenchmarkGate rejects bloat stress regressions (pass-rate, latency, token tax, and dropped tools/cases)", async () => {
  const bloat = await loadJson("benchmarks/tool-calling/results-bloat.json");

  // Within-tolerance drift (+4% latency, +8% schema tokens) passes
  const within = structuredClone(bloat);
  within.schemaAudit.estimatedTokens = 38275; // +8% <= +10%
  within.models[0].medianLatencyMs = 767; // +3.9% <= +5%
  const passRes = await evaluateBenchmarkGate({
    suiteIds: ["bloat"],
    reportsOverride: { bloat: within },
  });
  assert.equal(passRes.ok, true, `expected within-budget bloat to pass, got: ${JSON.stringify(passRes.failures)}`);

  // Regressed bloat run: dropped tools (26 vs 100), fewer cases, lower passRate, higher p95 & prompt tokens
  const regressed = structuredClone(bloat);
  regressed.suite.caseCount = 8;
  regressed.schemaAudit.toolCount = 26;
  regressed.schemaAudit.estimatedTokens = 40000; // +12.9% > +10%
  regressed.models[0].passRate = 90; // -10% > -5%
  regressed.models[1].p95LatencyMs = 40000; // +8.7% > +5%
  regressed.models[1].totalPromptTokens = 400000; // +16.5% > +10%

  const failRes = await evaluateBenchmarkGate({
    suiteIds: ["bloat"],
    reportsOverride: { bloat: regressed },
  });
  assert.equal(failRes.ok, false);
  assert.ok(failRes.failures.some((f) => f.metric === "suite.caseCount"));
  assert.ok(failRes.failures.some((f) => f.metric === "schemaAudit.toolCount"));
  assert.ok(failRes.failures.some((f) => f.metric === "schemaAudit.estimatedTokens"));
  assert.ok(failRes.failures.some((f) => f.metric === "models.inkling-2-mini.passRate"));
  assert.ok(failRes.failures.some((f) => f.metric === "models.glm-5.3-flash.p95LatencyMs"));
  assert.ok(failRes.failures.some((f) => f.metric === "models.glm-5.3-flash.avgPromptTokens"));
});

test("evaluateBenchmarkGate rejects latency-baseline latency, throughput, harness budget, and missing-section regressions", async () => {
  const lb = await loadJson("benchmarks/tool-calling/latency-baseline.json");

  // Within-budget adjustments pass
  const within = structuredClone(lb);
  within.artifacts.resultsCore.models["inkling-2-mini"].medianLatencyMs = 485; // +4.5% <= +5%
  within.artifacts.resultsCore.models["inkling-2-mini"].throughputCasesPerSec = 1.52; // -4.6% >= -5%
  within.harness.replaySuite.budgetWallMs = 1250; // +4.2% <= +5%
  const passRes = await evaluateBenchmarkGate({
    suiteIds: ["latency-baseline"],
    reportsOverride: { "latency-baseline": within },
  });
  assert.equal(passRes.ok, true, `expected within-budget latency-baseline to pass, got: ${JSON.stringify(passRes.failures)}`);

  // Regressed latency-baseline: slower artifact latency, lower throughput, loosened harness budget, deleted harness target
  const regressed = structuredClone(lb);
  regressed.artifacts.resultsCore.models["inkling-2-mini"].p95LatencyMs = 2400; // +9.1% > +5%
  regressed.artifacts.resultsCoreInklingAfter.models["inkling-2-mini"].completionTokPerSec = 140; // -13.4% > -5%
  regressed.artifacts.caseStudy.models["glm-5.3-flash"].afterThroughputTrialsPerSec = 0.22; // -16.3% > -5%
  regressed.harness.replaySuite.minThroughputTrialsPerSec = 80; // -20% > -5%
  delete regressed.harness.smokeBenchmark;

  const failRes = await evaluateBenchmarkGate({
    suiteIds: ["latency-baseline"],
    reportsOverride: { "latency-baseline": regressed },
  });
  assert.equal(failRes.ok, false);
  assert.ok(failRes.failures.some((f) => f.metric === "models.resultsCore/inkling-2-mini.p95LatencyMs"));
  assert.ok(failRes.failures.some((f) => f.metric === "models.resultsCoreInklingAfter/inkling-2-mini.completionTokPerSec"));
  assert.ok(failRes.failures.some((f) => f.metric === "models.caseStudy/glm-5.3-flash.throughputPerSec"));
  assert.ok(failRes.failures.some((f) => f.metric === "harness.replaySuite.minThroughputTrialsPerSec"));
  assert.ok(failRes.failures.some((f) => f.metric === "harness.smokeBenchmark"));
});

test("parseGateArgs honors CLI flags, --suite validation, and 12-Factor environment overrides", () => {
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

  // Supports bloat and latency-baseline suites, deduplication, and per-suite overrides
  const extraSuites = parseGateArgs([
    "--suite",
    "bloat,latency-baseline,bloat",
    "--bloat",
    "tmp/bloat.json",
    "--latency-baseline",
    "tmp/latency.json",
  ]);
  assert.deepEqual(extraSuites.suiteIds, ["bloat", "latency-baseline"]);
  assert.equal(extraSuites.overrides.bloat, "tmp/bloat.json");
  assert.equal(extraSuites.overrides["latency-baseline"], "tmp/latency.json");

  // Rejects unknown suite IDs when using default thresholds
  assert.throws(
    () => parseGateArgs(["--suite", "nonexistent-suite"]),
    /Unknown benchmark suite "nonexistent-suite".*bloat.*latency-baseline/
  );
  assert.throws(() => parseGateArgs(["--suite", ","]), /Missing value for --suite/);

  // Allows custom suite IDs when --thresholds points to a custom file (regardless of flag order)
  const custom = parseGateArgs(["--suite", "custom-suite", "--thresholds", "tmp/custom.json"]);
  assert.deepEqual(custom.suiteIds, ["custom-suite"]);

  // CLI flag overrides env var
  const overridden = parseGateArgs(
    ["--max-latency-growth-pct", "2.5"],
    { MCPBENCH_GATE_MAX_LATENCY_GROWTH_PCT: "9" }
  );
  assert.equal(overridden.tolerancesOverride.latencyGrowthPct, 2.5);
  assert.equal(overridden.thresholdsPath, DEFAULT_THRESHOLDS_PATH);
});

test("CLI scripts/bench-gate.mjs exits 0 on pass, supports --json, and exits 1 on regressed candidate", async () => {
  // Default run exits 0 with human-readable PASS output across all 6 suites
  const okRun = await execFileAsync(process.execPath, [GATE_SCRIPT], { cwd: REPO_ROOT });
  assert.match(okRun.stdout, /mcpbench benchmark regression gate PASS/);
  assert.match(okRun.stdout, /\[PASS\] core-after/);
  assert.match(okRun.stdout, /\[PASS\] case-study-after/);
  assert.match(okRun.stdout, /\[PASS\] bloat/);
  assert.match(okRun.stdout, /\[PASS\] latency-baseline/);

  // JSON mode parses cleanly and includes bloat + latency-baseline
  const jsonRun = await execFileAsync(process.execPath, [GATE_SCRIPT, "--json"], { cwd: REPO_ROOT });
  const parsed = JSON.parse(jsonRun.stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.suites.length, 6);
  assert.ok(parsed.totalChecks >= 120);
  assert.match(formatGateReport(parsed), /PASS/);

  // Regressed fresh candidate JSON triggers non-zero exit code 1 (both standard & latency-baseline)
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

    const lb = await loadJson("benchmarks/tool-calling/latency-baseline.json");
    lb.harness.smokeBenchmark.budgetWallMs = 2500; // +25% > +5% ceiling
    const lbCandidatePath = path.join(tmpDir, "regressed-latency-baseline.json");
    await fs.writeFile(lbCandidatePath, JSON.stringify(lb, null, 2), "utf8");

    await assert.rejects(
      () =>
        execFileAsync(
          process.execPath,
          [GATE_SCRIPT, "--suite", "latency-baseline", "--candidate", lbCandidatePath],
          { cwd: REPO_ROOT }
        ),
      (err) => {
        assert.equal(err.code, 1);
        assert.match(err.stdout, /mcpbench benchmark regression gate FAIL/);
        assert.match(err.stdout, /harness\.smokeBenchmark\.budgetWallMs: 2500ms exceeded ceiling 2100ms/);
        return true;
      }
    );

    // Confirm extractSuiteMetrics works cleanly on both standard and latency-baseline candidates
    const extracted = extractSuiteMetrics(coreAfter);
    assert.equal(extracted.models["inkling-2-mini"].medianLatencyMs, 700);
    const extractedLb = extractSuiteMetrics(lb);
    assert.equal(extractedLb.harness.smokeBenchmark.budgetWallMs, 2500);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
