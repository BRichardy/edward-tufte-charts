#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { auditSvg, type AuditReport } from "./lib/metrics.ts";

export { auditSvg, type AuditReport };

export interface BatchSummary {
  files: number;
  passed: number;
  failed: number;
  averageScore: number;
  totalErrors: number;
  totalWarnings: number;
}

export interface BatchResult {
  summary: BatchSummary;
  results: AuditReport[];
}

const SKIPPED_DIRS = new Set(["node_modules"]);

function comparePaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function walkSvgFiles(dir: string, out: string[]): void {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    comparePaths(a.name, b.name)
  );
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIPPED_DIRS.has(entry.name)) continue;
      walkSvgFiles(full, out);
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".svg")) {
      out.push(full);
    }
  }
}

/**
 * Expands positional CLI paths (files and/or directories) into a sorted,
 * de-duplicated list of SVG files. Directories are searched recursively;
 * hidden entries and node_modules are skipped. Files named explicitly are kept
 * even if they do not end in .svg. Returned paths keep the spelling of the
 * input they came from.
 */
export function collectSvgFiles(inputs: string[]): {
  files: string[];
  hasDirectory: boolean;
} {
  const files: string[] = [];
  const seen = new Set<string>();
  let hasDirectory = false;

  const add = (file: string) => {
    const key = resolve(file);
    if (seen.has(key)) return;
    seen.add(key);
    files.push(file);
  };

  for (const input of inputs) {
    const abs = resolve(input);
    const st = statSync(abs);
    if (st.isDirectory()) {
      hasDirectory = true;
      const found: string[] = [];
      walkSvgFiles(abs, found);
      const base = input.replace(/[\\/]+$/, "");
      for (const f of found) {
        const rel = f.slice(abs.length).replace(/^[\\/]+/, "");
        add(base === "" ? "/" + rel : base === "." ? rel : join(base, rel));
      }
    } else {
      add(input);
    }
  }

  files.sort(comparePaths);
  return { files, hasDirectory };
}

export function reportFailed(report: AuditReport, strict: boolean): boolean {
  return strict
    ? report.counts.errors > 0 || report.counts.warnings > 0 || !report.passed
    : !report.passed;
}

export function auditBatch(files: string[], strict = false): BatchResult {
  const results = files.map((file) =>
    auditSvg(readFileSync(resolve(file), "utf8"), file)
  );
  const failed = results.filter((r) => reportFailed(r, strict)).length;
  const totalScore = results.reduce((sum, r) => sum + r.score, 0);
  return {
    summary: {
      files: results.length,
      passed: results.length - failed,
      failed,
      averageScore:
        results.length === 0
          ? 0
          : Math.round((totalScore / results.length) * 10) / 10,
      totalErrors: results.reduce((sum, r) => sum + r.counts.errors, 0),
      totalWarnings: results.reduce((sum, r) => sum + r.counts.warnings, 0),
    },
    results,
  };
}

export function formatBatchReport(batch: BatchResult, strict = false): string {
  const header = ["File", "Score", "Grade", "Data-Ink", "Errors", "Warnings", "Status"];
  const rows = batch.results.map((r) => [
    r.file,
    String(r.score),
    r.grade,
    String(r.dataInkRatio) + "%",
    String(r.counts.errors),
    String(r.counts.warnings),
    reportFailed(r, strict) ? "FAIL" : "PASS",
  ]);
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((row) => row[i].length))
  );
  const render = (cells: string[]) =>
    cells
      .map((c, i) => (i === 0 ? c.padEnd(widths[i]) : c.padStart(widths[i])))
      .join("  ")
      .trimEnd();

  const s = batch.summary;
  const lines: string[] = [];
  lines.push(
    "Tufte SVG Batch Audit — " + s.files + " file(s)" + (strict ? " [strict]" : "")
  );
  lines.push("");
  lines.push(render(header));
  lines.push(widths.map((w) => "-".repeat(w)).join("  "));
  for (const row of rows) lines.push(render(row));
  lines.push("");
  lines.push(
    "Total: " + s.files + " file(s), " + s.passed + " passed, " + s.failed +
      " failed · average score " + s.averageScore + "/100 · " + s.totalErrors +
      " error(s), " + s.totalWarnings + " warning(s)"
  );

  const failing = batch.results.filter((r) => reportFailed(r, strict));
  if (failing.length > 0) {
    lines.push("");
    lines.push("Failing files (" + failing.length + "):");
    for (const r of failing) {
      lines.push("");
      lines.push(formatReportText(r));
    }
  }
  return lines.join("\n");
}

export function formatReportText(report: AuditReport): string {
  const lines: string[] = [];
  const status = report.passed ? "PASS" : "FAIL";
  lines.push("Tufte SVG Audit — " + report.file);
  lines.push(
    "Score: " + report.score + "/100 (Grade " + report.grade + ") [" + status + "]"
  );
  lines.push(
    "Data-Ink Ratio: " + report.dataInkRatio + "% (data=" + report.dataInkUnits + ", non-data=" + report.nonDataInkUnits + ")"
  );
  lines.push(
    "Lie Factor: " + (report.lieFactor.estimatedLieFactor ?? "n/a") + " — " + report.lieFactor.details
  );
  lines.push(
    "Stats: " + report.stats.elements + " elements, " + report.stats.textElements + " text, " + report.stats.saturatedHues + " saturated hues, min contrast " + (report.stats.minTextContrast ?? "n/a") + ":1"
  );

  if (report.findings.length === 0) {
    lines.push("Findings: none (clean Tufte-compliant chart)");
  } else {
    lines.push(
      "Findings: " + report.counts.errors + " error(s), " + report.counts.warnings + " warning(s), " + report.counts.info + " info"
    );
    for (const f of report.findings) {
      const tag = f.severity.toUpperCase().padEnd(5);
      lines.push("  [" + tag + "] " + f.code + ": " + f.message);
      lines.push("          -> " + f.suggestion);
    }
  }
  return lines.join("\n");
}

function escapeCommandData(value: string): string {
  return value.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

export function formatGitHubAnnotations(report: AuditReport): string[] {
  // Colons and commas delimit command properties, but not the message.
  const file = escapeCommandData(report.file).replaceAll(":", "%3A").replaceAll(",", "%2C");
  const lines: string[] = [];
  for (const finding of report.findings) {
    if (finding.severity === "info") continue;
    const level = finding.severity === "warn" ? "warning" : "error";
    const message = escapeCommandData(finding.code + ": " + finding.message);
    lines.push(`::${level} file=${file}::${message}`);
  }
  return lines;
}

const USAGE =
  "Usage: node audit-svg.ts <file.svg | directory> [more paths...] [--json | --format github] [--strict]";

function isDirectory(path: string): boolean {
  return statSync(resolve(path), { throwIfNoEntry: false })?.isDirectory() === true;
}

function runSingle(file: string, jsonMode: boolean, strictMode: boolean): void {
  const report = auditSvg(readFileSync(resolve(file), "utf8"), file);
  console.log(jsonMode ? JSON.stringify(report, null, 2) : formatReportText(report));
  if (reportFailed(report, strictMode)) process.exit(1);
}

function main(): void {
  const args = process.argv.slice(2);
  let jsonMode = false;
  let githubMode = false;
  let strictMode = false;
  const inputs: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") jsonMode = true;
    else if (arg === "--strict") strictMode = true;
    else if (arg === "--format") {
      if (args[++i] !== "github") {
        console.error(USAGE);
        process.exit(2);
      }
      githubMode = true;
    } else if (arg === "-h" || arg === "--help") {
      console.log(USAGE);
      process.exit(0);
    } else {
      inputs.push(arg);
    }
  }

  if (inputs.length === 0 || (githubMode && jsonMode)) {
    console.error(USAGE);
    process.exit(2);
  }

  // Single explicit file: keep the original single-file behavior unchanged.
  if (!githubMode && inputs.length === 1 && !isDirectory(inputs[0])) {
    runSingle(inputs[0], jsonMode, strictMode);
    return;
  }

  let collected: { files: string[]; hasDirectory: boolean };
  try {
    collected = collectSvgFiles(inputs);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("audit-svg: " + message);
    process.exit(2);
  }

  if (collected.files.length === 0) {
    console.error("audit-svg: no .svg files found in " + inputs.join(", "));
    process.exit(2);
  }

  // Several paths that point at the same single file still use single-file output.
  if (!githubMode && !collected.hasDirectory && collected.files.length === 1) {
    runSingle(collected.files[0], jsonMode, strictMode);
    return;
  }

  let batch: BatchResult;
  try {
    batch = auditBatch(collected.files, strictMode);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("audit-svg: " + message);
    process.exit(2);
  }

  if (githubMode) {
    for (const report of batch.results) {
      for (const line of formatGitHubAnnotations(report)) console.log(line);
    }
  } else {
    console.log(jsonMode ? JSON.stringify(batch, null, 2) : formatBatchReport(batch, strictMode));
  }

  if (batch.summary.failed > 0) {
    process.exitCode = 1;
  }
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main();
}
