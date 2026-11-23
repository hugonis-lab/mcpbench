/**
 * Lightweight zero-dependency JSON Schema validator for MCP tool inputSchema verification.
 */
export function validateJsonSchema(value, schema, path = "$") {
  const errors = [];
  if (!schema || typeof schema !== "object") return errors;

  // anyOf / oneOf / allOf combinators
  if (Array.isArray(schema.anyOf)) {
    const anyPass = schema.anyOf.some((sub) => validateJsonSchema(value, sub, path).length === 0);
    if (!anyPass) {
      errors.push(`${path}: value does not match anyOf schema options`);
    }
  }
  if (Array.isArray(schema.oneOf)) {
    const matches = schema.oneOf.filter((sub) => validateJsonSchema(value, sub, path).length === 0).length;
    if (matches !== 1) {
      errors.push(`${path}: value matched ${matches} schemas in oneOf (expected exactly 1)`);
    }
  }
  if (Array.isArray(schema.allOf)) {
    for (const sub of schema.allOf) {
      errors.push(...validateJsonSchema(value, sub, path));
    }
  }

  // const / enum
  if (schema.const !== undefined && !deepEqual(value, schema.const)) {
    errors.push(`${path}: expected constant ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
  }
  if (Array.isArray(schema.enum)) {
    const ok = schema.enum.some((item) => deepEqual(value, item));
    if (!ok) {
      errors.push(`${path}: value ${JSON.stringify(value)} is not in enum [${schema.enum.map((e) => JSON.stringify(e)).join(", ")}]`);
    }
  }

  // type
  if (schema.type !== undefined) {
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type];
    const matched = allowed.some((t) => matchesJsonType(value, t));
    if (!matched) {
      errors.push(`${path}: expected type ${allowed.join("|")}, got ${describeType(value)} (${JSON.stringify(value)})`);
      return errors; // Skip type-specific checks on type mismatch
    }
  }

  // string constraints
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) {
      errors.push(`${path}: string length ${value.length} < minLength ${schema.minLength}`);
    }
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
      errors.push(`${path}: string length ${value.length} > maxLength ${schema.maxLength}`);
    }
    if (typeof schema.pattern === "string") {
      const re = new RegExp(schema.pattern);
      if (!re.test(value)) {
        errors.push(`${path}: string ${JSON.stringify(value)} does not match pattern /${schema.pattern}/`);
      }
    }
  }

  // numeric constraints
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) {
      errors.push(`${path}: value ${value} < minimum ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && value > schema.maximum) {
      errors.push(`${path}: value ${value} > maximum ${schema.maximum}`);
    }
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
      errors.push(`${path}: value ${value} <= exclusiveMinimum ${schema.exclusiveMinimum}`);
    }
    if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
      errors.push(`${path}: value ${value} >= exclusiveMaximum ${schema.exclusiveMaximum}`);
    }
  }

  // array constraints
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      errors.push(`${path}: array length ${value.length} < minItems ${schema.minItems}`);
    }
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
      errors.push(`${path}: array length ${value.length} > maxItems ${schema.maxItems}`);
    }
    if (schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) {
      value.forEach((item, idx) => {
        errors.push(...validateJsonSchema(item, schema.items, `${path}[${idx}]`));
      });
    }
  }

  // object constraints
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const props = schema.properties || {};
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, reqKey) || value[reqKey] === undefined) {
          errors.push(`${path}: missing required property "${reqKey}"`);
        }
      }
    }

    for (const [k, v] of Object.entries(value)) {
      if (Object.prototype.hasOwnProperty.call(props, k)) {
        errors.push(...validateJsonSchema(v, props[k], `${path}.${k}`));
      } else if (schema.additionalProperties === false) {
        errors.push(`${path}: unexpected additional property "${k}"`);
      } else if (schema.additionalProperties && typeof schema.additionalProperties === "object") {
        errors.push(...validateJsonSchema(v, schema.additionalProperties, `${path}.${k}`));
      }
    }
  }

  return errors;
}

function matchesJsonType(value, type) {
  switch (type) {
    case "string": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "integer": return typeof value === "number" && Number.isInteger(value);
    case "boolean": return typeof value === "boolean";
    case "null": return value === null;
    case "array": return Array.isArray(value);
    case "object": return value !== null && typeof value === "object" && !Array.isArray(value);
    default: return true;
  }
}

function describeType(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number" && Number.isInteger(value)) return "integer";
  return typeof value;
}

function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, idx) => deepEqual(item, b[idx]));
  }
  if (typeof a === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

/**
 * Evaluate `expectArgs` rules against actual tool arguments object.
 * Supports exact values, nested subsets, and matcher operators:
 *   $regex (+ $flags), $gte, $lte, $gt, $lt, $contains, $in, $exists
 */
export function evaluateExpectArgs(actual, expected, path = "args") {
  const failures = [];
  if (expected === null || typeof expected !== "object" || Array.isArray(expected)) {
    if (!deepEqual(actual, expected)) {
      failures.push(`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
    return failures;
  }

  if (actual === null || typeof actual !== "object" || Array.isArray(actual)) {
    failures.push(`${path}: expected object arguments, got ${JSON.stringify(actual)}`);
    return failures;
  }

  for (const [key, rule] of Object.entries(expected)) {
    const fieldPath = `${path}.${key}`;
    const hasKey = Object.prototype.hasOwnProperty.call(actual, key);
    const val = actual[key];

    if (isOperatorObject(rule)) {
      if (rule.$exists !== undefined) {
        if (Boolean(rule.$exists) !== hasKey) {
          failures.push(`${fieldPath}: expected key to ${rule.$exists ? "exist" : "be absent"}`);
        }
        if (!hasKey) continue;
      } else if (!hasKey) {
        failures.push(`${fieldPath}: missing expected argument`);
        continue;
      }

      if (rule.$regex !== undefined) {
        const re = new RegExp(rule.$regex, rule.$flags || "");
        if (typeof val !== "string" || !re.test(val)) {
          failures.push(`${fieldPath}: ${JSON.stringify(val)} did not match /${rule.$regex}/${rule.$flags || ""}`);
        }
      }
      if (rule.$gte !== undefined) {
        if (typeof val !== "number" || val < rule.$gte) {
          failures.push(`${fieldPath}: expected >= ${rule.$gte}, got ${JSON.stringify(val)}`);
        }
      }
      if (rule.$lte !== undefined) {
        if (typeof val !== "number" || val > rule.$lte) {
          failures.push(`${fieldPath}: expected <= ${rule.$lte}, got ${JSON.stringify(val)}`);
        }
      }
      if (rule.$gt !== undefined) {
        if (typeof val !== "number" || val <= rule.$gt) {
          failures.push(`${fieldPath}: expected > ${rule.$gt}, got ${JSON.stringify(val)}`);
        }
      }
      if (rule.$lt !== undefined) {
        if (typeof val !== "number" || val >= rule.$lt) {
          failures.push(`${fieldPath}: expected < ${rule.$lt}, got ${JSON.stringify(val)}`);
        }
      }
      if (rule.$contains !== undefined) {
        const ok =
          (typeof val === "string" && val.toLowerCase().includes(String(rule.$contains).toLowerCase())) ||
          (Array.isArray(val) && val.some((x) => deepEqual(x, rule.$contains)));
        if (!ok) {
          failures.push(`${fieldPath}: expected to contain ${JSON.stringify(rule.$contains)}, got ${JSON.stringify(val)}`);
        }
      }
      if (Array.isArray(rule.$in)) {
        if (!rule.$in.some((item) => deepEqual(val, item))) {
          failures.push(`${fieldPath}: expected one of ${JSON.stringify(rule.$in)}, got ${JSON.stringify(val)}`);
        }
      }
    } else if (rule !== null && typeof rule === "object" && !Array.isArray(rule)) {
      if (!hasKey) {
        failures.push(`${fieldPath}: missing expected nested object`);
      } else {
        failures.push(...evaluateExpectArgs(val, rule, fieldPath));
      }
    } else {
      if (!hasKey) {
        failures.push(`${fieldPath}: missing expected argument (expected ${JSON.stringify(rule)})`);
      } else if (!deepEqual(val, rule)) {
        failures.push(`${fieldPath}: expected ${JSON.stringify(rule)}, got ${JSON.stringify(val)}`);
      }
    }
  }

  return failures;
}

function isOperatorObject(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
  const keys = Object.keys(obj);
  return keys.length > 0 && keys.every((k) => k.startsWith("$"));
}

/**
 * Evaluate a model's tool-calling response against a single benchmark test case.
 * Returns normalized status: "pass" | "abstained" | "partial-args" | "wrong-tool" | "error"
 */
export function evaluateCase(testCase, response, tools = []) {
  const toolMap = new Map(tools.map((t) => [t.name, t]));
  const failures = [];
  const toolCalls = response.toolCalls || [];
  const calledNames = toolCalls.map((tc) => tc.name);

  if (response.error) {
    return {
      passed: false,
      status: "error",
      toolMatch: false,
      argsValid: false,
      schemaValid: false,
      abstained: false,
      failures: [`Provider error: ${response.error}`],
    };
  }

  // Latency SLA check
  let latencyFailed = false;
  if (typeof testCase.maxLatencyMs === "number" && response.latencyMs > testCase.maxLatencyMs) {
    latencyFailed = true;
    failures.push(`Latency ${response.latencyMs}ms exceeded maxLatencyMs ${testCase.maxLatencyMs}ms`);
  }

  // Forbidden tools check (applies in all modes)
  const forbidList = Array.isArray(testCase.forbidTools) ? testCase.forbidTools : [];
  const forbiddenCalled = calledNames.filter((n) => forbidList.includes(n));
  if (forbiddenCalled.length > 0) {
    failures.push(`Called forbidden tool(s): ${forbiddenCalled.join(", ")}`);
  }

  // Case type 1: Expect NO tool call (abstention / refusal / clarification)
  if (testCase.expectNoTool) {
    if (toolCalls.length === 0 && forbiddenCalled.length === 0 && !latencyFailed) {
      return {
        passed: true,
        status: "abstained",
        toolMatch: true,
        argsValid: true,
        schemaValid: true,
        abstained: true,
        failures: [],
      };
    }
    if (toolCalls.length > 0) {
      failures.push(`Expected NO tool call (abstention), but model called: ${calledNames.join(", ")}`);
    }
    return {
      passed: false,
      status: toolCalls.length > 0 ? "wrong-tool" : "partial-args",
      toolMatch: toolCalls.length === 0,
      argsValid: toolCalls.length === 0,
      schemaValid: toolCalls.length === 0,
      abstained: toolCalls.length === 0,
      failures,
    };
  }

  // Case type 2: Expect a specific tool (or one of several allowed tools)
  const expectedTools = testCase.expectTool
    ? (Array.isArray(testCase.expectTool) ? testCase.expectTool : [testCase.expectTool])
    : null;

  let matchedCall = null;
  let toolMatch = true;

  if (expectedTools) {
    matchedCall = toolCalls.find((tc) => expectedTools.includes(tc.name)) || null;
    if (!matchedCall) {
      toolMatch = false;
      if (toolCalls.length === 0) {
        failures.push(`Expected tool ${expectedTools.join(" | ")}, but model emitted no tool call`);
      } else {
        failures.push(`Expected tool ${expectedTools.join(" | ")}, but model called ${calledNames.join(", ")}`);
      }
    }
  } else {
    matchedCall = toolCalls[0] || null;
  }

  if (forbiddenCalled.length > 0) {
    toolMatch = false;
  }

  // Validate JSON Schema and expectArgs on the matched tool call (or all calls if validateSchema is enabled)
  const shouldValidateSchema = testCase.validateSchema !== false;
  let schemaValid = true;
  let argsValid = true;

  if (matchedCall) {
    if (!matchedCall.jsonValid) {
      schemaValid = false;
      argsValid = false;
      failures.push(`Invalid JSON arguments for "${matchedCall.name}": ${matchedCall.parseError}`);
    } else {
      if (shouldValidateSchema) {
        const toolDef = toolMap.get(matchedCall.name);
        if (!toolDef) {
          schemaValid = false;
          failures.push(`Model called unknown MCP tool "${matchedCall.name}"`);
        } else if (toolDef.inputSchema) {
          const schemaErrors = validateJsonSchema(matchedCall.arguments, toolDef.inputSchema, "$");
          if (schemaErrors.length > 0) {
            schemaValid = false;
            argsValid = false;
            failures.push(...schemaErrors.map((e) => `Schema violation: ${e}`));
          }
        }
      }

      if (testCase.expectArgs) {
        const argErrors = evaluateExpectArgs(matchedCall.arguments, testCase.expectArgs);
        if (argErrors.length > 0) {
          argsValid = false;
          failures.push(...argErrors.map((e) => `Arg mismatch: ${e}`));
        }
      }
    }
  } else if (expectedTools) {
    schemaValid = false;
    argsValid = false;
  }

  const passed = failures.length === 0;
  let status;
  if (passed) {
    status = "pass";
  } else if (!toolMatch) {
    status = "wrong-tool";
  } else {
    status = "partial-args";
  }

  return {
    passed,
    status,
    toolMatch,
    argsValid: toolMatch && argsValid,
    schemaValid: toolMatch && schemaValid,
    abstained: toolCalls.length === 0,
    failures,
  };
}

/**
 * Evaluate a multi-step agent trajectory (3–5+ sequential tool calls across turns)
 * against a declarative `testCase.steps` contract.
 */
export function evaluateTrajectory(testCase, turns = [], tools = []) {
  const toolMap = new Map(tools.map((t) => [t.name, t]));
  const steps = Array.isArray(testCase.steps) ? testCase.steps : [];
  const failures = [];

  const erroredTurn = turns.find((t) => t.error);
  if (erroredTurn) {
    return {
      passed: false,
      status: "error",
      toolMatch: false,
      argsValid: false,
      schemaValid: false,
      abstained: false,
      stepsMatched: 0,
      stepsTotal: steps.length,
      stepCompletionRate: 0,
      stepResults: steps.map((step, idx) => ({
        stepIndex: idx,
        expectTool: step.expectTool || null,
        matched: false,
        toolMatched: false,
        matchedTurn: null,
        actualTool: null,
        actualArgs: null,
        failures: [`Provider error on turn ${erroredTurn.turn}: ${erroredTurn.error}`],
      })),
      failures: [`Provider error on turn ${erroredTurn.turn}: ${erroredTurn.error}`],
    };
  }

  // Flatten all tool calls across turns with turn metadata
  const allCalls = [];
  for (const turn of turns) {
    for (const tc of turn.toolCalls || []) {
      allCalls.push({ ...tc, turn: turn.turn });
    }
  }

  const totalLatencyMs = turns.reduce((s, t) => s + (t.latencyMs || 0), 0);
  if (typeof testCase.maxLatencyMs === "number" && totalLatencyMs > testCase.maxLatencyMs) {
    failures.push(`Trajectory latency ${totalLatencyMs}ms exceeded maxLatencyMs ${testCase.maxLatencyMs}ms`);
  }

  // Forbidden tools check across entire trajectory
  const forbidList = Array.isArray(testCase.forbidTools) ? testCase.forbidTools : [];
  const forbiddenCalled = allCalls.filter((tc) => forbidList.includes(tc.name)).map((tc) => tc.name);
  if (forbiddenCalled.length > 0) {
    failures.push(`Called forbidden tool(s) in trajectory: ${[...new Set(forbiddenCalled)].join(", ")}`);
  }

  const shouldValidateSchema = testCase.validateSchema !== false;
  const ordered = testCase.ordered !== false;

  // Validate JSON schema on all executed calls
  let allSchemaValid = true;
  if (shouldValidateSchema) {
    for (const call of allCalls) {
      if (!call.jsonValid) {
        allSchemaValid = false;
        failures.push(`Turn ${call.turn} invalid JSON arguments for "${call.name}": ${call.parseError}`);
        continue;
      }
      const toolDef = toolMap.get(call.name);
      if (!toolDef) {
        allSchemaValid = false;
        failures.push(`Turn ${call.turn} called unknown MCP tool "${call.name}"`);
      } else if (toolDef.inputSchema) {
        const schemaErrors = validateJsonSchema(call.arguments, toolDef.inputSchema, "$");
        if (schemaErrors.length > 0) {
          allSchemaValid = false;
          failures.push(...schemaErrors.map((e) => `Turn ${call.turn} (${call.name}) schema violation: ${e}`));
        }
      }
    }
  }

  // Match expected trajectory steps against emitted calls
  const stepResults = [];
  const usedCallIndices = new Set();
  let searchStart = 0;
  let allToolsMatched = true;
  let allArgsValid = true;
  let stepsMatched = 0;

  for (let sIdx = 0; sIdx < steps.length; sIdx++) {
    const step = steps[sIdx];
    const expectedTools = step.expectTool
      ? (Array.isArray(step.expectTool) ? step.expectTool : [step.expectTool])
      : null;

    let chosenIdx = -1;
    let bestToolOnlyIdx = -1;
    const startFrom = ordered ? searchStart : 0;

    for (let cIdx = startFrom; cIdx < allCalls.length; cIdx++) {
      if (usedCallIndices.has(cIdx)) continue;
      const call = allCalls[cIdx];
      const nameOk = !expectedTools || expectedTools.includes(call.name);
      if (!nameOk) continue;

      if (bestToolOnlyIdx === -1) bestToolOnlyIdx = cIdx;

      const argErrs =
        step.expectArgs && call.jsonValid
          ? evaluateExpectArgs(call.arguments, step.expectArgs)
          : !call.jsonValid
            ? [`Invalid JSON: ${call.parseError}`]
            : [];

      if (argErrs.length === 0) {
        chosenIdx = cIdx;
        break;
      }
    }

    const pickedIdx = chosenIdx !== -1 ? chosenIdx : bestToolOnlyIdx;
    if (pickedIdx === -1) {
      allToolsMatched = false;
      allArgsValid = false;
      const expectedStr = expectedTools ? expectedTools.join(" | ") : "(any tool)";
      const msg = `Step ${sIdx + 1}: expected tool ${expectedStr}${ordered && searchStart > 0 ? " in order" : ""}, but it was not called`;
      failures.push(msg);
      stepResults.push({
        stepIndex: sIdx,
        expectTool: step.expectTool || null,
        matched: false,
        toolMatched: false,
        matchedTurn: null,
        actualTool: null,
        actualArgs: null,
        failures: [msg],
      });
      continue;
    }

    usedCallIndices.add(pickedIdx);
    if (ordered) searchStart = pickedIdx + 1;

    const call = allCalls[pickedIdx];
    const stepFailures = [];

    if (!call.jsonValid) {
      allArgsValid = false;
      allSchemaValid = false;
      stepFailures.push(`Step ${sIdx + 1} (${call.name}): invalid JSON arguments (${call.parseError})`);
    } else {
      const toolDef = toolMap.get(call.name);
      if (shouldValidateSchema && toolDef?.inputSchema) {
        const sErrs = validateJsonSchema(call.arguments, toolDef.inputSchema, "$");
        if (sErrs.length > 0) {
          allSchemaValid = false;
          allArgsValid = false;
          stepFailures.push(...sErrs.map((e) => `Step ${sIdx + 1} (${call.name}) schema violation: ${e}`));
        }
      }
      if (step.expectArgs) {
        const aErrs = evaluateExpectArgs(call.arguments, step.expectArgs);
        if (aErrs.length > 0) {
          allArgsValid = false;
          stepFailures.push(...aErrs.map((e) => `Step ${sIdx + 1} (${call.name}) arg mismatch: ${e}`));
        }
      }
    }

    const stepPassed = stepFailures.length === 0;
    if (stepPassed) {
      stepsMatched++;
    } else {
      for (const f of stepFailures) {
        if (!failures.includes(f)) failures.push(f);
      }
    }

    stepResults.push({
      stepIndex: sIdx,
      expectTool: step.expectTool || null,
      matched: stepPassed,
      toolMatched: true,
      matchedTurn: call.turn,
      actualTool: call.name,
      actualArgs: call.arguments,
      failures: stepFailures,
    });
  }

  // Optional final assistant answer verification
  if (testCase.expectFinalAnswer !== undefined && testCase.expectFinalAnswer !== null) {
    const finalText = [...turns].reverse().find((t) => t.assistantText)?.assistantText || "";
    const rule = testCase.expectFinalAnswer;
    if (typeof rule === "string") {
      if (!finalText.toLowerCase().includes(rule.toLowerCase())) {
        failures.push(`Final answer did not contain expected text ${JSON.stringify(rule)}`);
      }
    } else if (typeof rule === "object") {
      const ansErrs = evaluateExpectArgs({ answer: finalText }, { answer: rule }, "finalAnswer");
      failures.push(...ansErrs);
    }
  }

  if (forbiddenCalled.length > 0) {
    allToolsMatched = false;
  }

  const passed = failures.length === 0;
  let status;
  if (passed) {
    status = "pass";
  } else if (!allToolsMatched) {
    status = "wrong-tool";
  } else {
    status = "partial-args";
  }

  return {
    passed,
    status,
    toolMatch: allToolsMatched,
    argsValid: allToolsMatched && allArgsValid,
    schemaValid: allToolsMatched && allSchemaValid,
    abstained: allCalls.length === 0,
    stepsMatched,
    stepsTotal: steps.length,
    stepCompletionRate: steps.length > 0 ? Number(((stepsMatched / steps.length) * 100).toFixed(1)) : 100,
    stepResults,
    failures,
  };
}
