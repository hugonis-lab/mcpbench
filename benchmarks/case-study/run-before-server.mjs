#!/usr/bin/env node
import { spawn } from "node:child_process";
import { setupFixtureWorkspace, DEFAULT_WORKSPACE_DIR } from "./setup-fixture.mjs";

const workspaceDir = process.env.MCPBENCH_FS_WORKSPACE || DEFAULT_WORKSPACE_DIR;
await setupFixtureWorkspace(workspaceDir);

const stockEntry = process.env.MCPBENCH_STOCK_FS_ENTRY || "";
const child = stockEntry
  ? spawn(process.execPath, [stockEntry, workspaceDir], { stdio: "inherit" })
  : spawn("npx", ["-y", "@modelcontextprotocol/server-filesystem@2.4.0", workspaceDir], {
      stdio: "inherit",
    });

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
