#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { setupFixtureWorkspace, DEFAULT_WORKSPACE_DIR } from "./setup-fixture.mjs";

const workspaceDir = process.env.MCPBENCH_FS_WORKSPACE || DEFAULT_WORKSPACE_DIR;
await setupFixtureWorkspace(workspaceDir);

const xdgStateHome =
  process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local", "state");
const optEntry =
  process.env.MCPBENCH_OPT_FS_ENTRY ||
  path.join(xdgStateHome, "mcpbench", "server-filesystem-optimized", "dist", "index.js");

if (!existsSync(optEntry)) {
  console.error(
    `Optimized filesystem MCP server entry not found at ${optEntry}.\n` +
      `Apply benchmarks/case-study/server-filesystem-opt.patch, build it, and set MCPBENCH_OPT_FS_ENTRY.`
  );
  process.exit(1);
}

const child = spawn(process.execPath, [optEntry, workspaceDir], { stdio: "inherit" });

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
