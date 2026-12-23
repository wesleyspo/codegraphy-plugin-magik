#!/usr/bin/env node
import { analyzeDirectoryConfidence } from "./audit.js";

async function main(): Promise<void> {
  const target = process.argv[2] ?? process.cwd();
  const report = await analyzeDirectoryConfidence(target);
  process.stdout.write(report.text);
  if (report.summary.level === "low") {
    process.exitCode = 2;
  } else if (report.summary.level === "medium") {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
