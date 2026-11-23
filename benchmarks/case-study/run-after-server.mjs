#!/usr/bin/env node
import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { setupFixtureWorkspace, DEFAULT_WORKSPACE_DIR } from "./setup-fixture.mjs";

const workspaceDir = process.env.MCPBENCH_FS_WORKSPACE || DEFAULT_WORKSPACE_DIR;
await setupFixtureWorkspace(workspaceDir);

const optEntry =
  process.env.MCPBENCH_OPT_FS_ENTRY ||
  path.join(os.homedir(), "Work", "server-filesystem-optimized", "dist", "index.js");

const child = spawn(process.execPath, [optEntry, workspaceDir], { stdio: "inherit" });

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
