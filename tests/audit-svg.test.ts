import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import {
  auditBatch,
  auditSvg,
  collectSvgFiles,
  formatBatchReport,
  formatGitHubAnnotations,
} from "../skills/edward-tufte-charts/scripts/audit-svg.ts";

describe("auditSvg", () => {
  it("passes a clean Tufte-style direct-labeled SVG", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300">
      <style>
        .val { font-size: 12px; fill: #1C1917; font-variant-numeric: tabular-nums; }
      </style>
      <rect width="600" height="300" fill="#FCFBF8"/>
      <text x="32" y="34" font-size="18" font-weight="bold" fill="#1C1917">Clean Slope</text>
      <g class="slope" data-role="data">
        <line x1="150" y1="200" x2="450" y2="110" stroke="#B91C1C" stroke-width="2.4"/>
        <circle cx="150" cy="200" r="3.5" fill="#B91C1C"/>
        <circle cx="450" cy="110" r="3.5" fill="#B91C1C"/>
        <text x="138" y="204" text-anchor="end" class="val">42%</text>
        <text x="462" y="114" text-anchor="start" class="val">78%</text>
      </g>
    </svg>`;

    const report = auditSvg(svg, "clean.svg");
    assert.equal(report.passed, true);
    assert.equal(report.counts.errors, 0);
    assert.ok(report.score >= 90);
    assert.ok(report.dataInkRatio >= 90);
  });

  it("detects truncated baselines (Lie Factor > 1.05) without metadata", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 300">
      <rect width="500" height="300" fill="#FFFFFF"/>
      <text x="50" y="60" text-anchor="end" font-size="11" fill="#111111">60%</text>
      <text x="50" y="260" text-anchor="end" font-size="11" fill="#111111">50%</text>
      <rect x="120" y="220" width="60" height="40" fill="#2563EB"/>
      <rect x="240" y="140" width="60" height="120" fill="#059669"/>
    </svg>`;

    const report = auditSvg(svg, "truncated.svg");
    assert.equal(report.lieFactor.truncatedBaseline, true);
    assert.ok((report.lieFactor.estimatedLieFactor ?? 0) > 2.5);
    assert.ok(report.findings.some((f) => f.code === "truncated-baseline"));
    assert.equal(report.passed, false);
  });

  it("uses the visible bar lengths and text ticks in a clipped Vega-Lite chart", () => {
    const svg = readFileSync(new URL("./fixtures/vega-lite-truncated.svg", import.meta.url), "utf8");
    const report = auditSvg(svg);
    assert.equal(report.lieFactor.checked, true);
    assert.equal(report.lieFactor.truncatedBaseline, true);
    assert.equal(report.lieFactor.estimatedLieFactor, 3.59);
    assert.ok(report.findings.some((f) => f.code === "truncated-baseline"));
  });

  it("reports an unchecked baseline when Matplotlib saves its ticks as glyph outlines", () => {
    const svg = readFileSync(new URL("./fixtures/matplotlib-truncated.svg", import.meta.url), "utf8");
    const report = auditSvg(svg);
    assert.equal(report.stats.textElements, 0);
    assert.equal(report.lieFactor.checked, false);
    assert.equal(report.lieFactor.truncatedBaseline, false);
    assert.equal(report.lieFactor.estimatedLieFactor, null);
    assert.match(report.lieFactor.details, /baseline could not be checked.*readable/i);
    assert.ok(report.findings.some((f) => f.code === "baseline-unchecked" && f.severity === "info"));
  });

  it("checks a zero-based chart with closed paths and readable ticks", () => {
    const svg = `<svg viewBox="0 0 300 200">
      <text x="30" y="170">0</text><text x="30" y="70">10</text>
      <path d="m60 120 40 0 0 50 -40 0z"/>
      <path d="M150 90V170H110V90H150Z"/>
    </svg>`;
    const report = auditSvg(svg);
    assert.equal(report.lieFactor.checked, true);
    assert.equal(report.lieFactor.truncatedBaseline, false);
    assert.equal(report.lieFactor.estimatedLieFactor, 1);
  });

  it("ignores background, hidden and irregular paths even beside one bar-shaped path", () => {
    const svg = `<svg viewBox="0 0 300 200">
      <g class="background"><path d="M40 80H82V170H40Z"/></g>
      <path d="M0 0H300V200H0Z"/>
      <path d="M90 85H130V170H90Z"/>
      <g display="none"><path d="M140 85H180V170H140Z"/></g>
      <g visibility="hidden"><path d="M140 85H180V170H140Z"/></g>
      <path d="M140 85H180V170H140Z" fill="transparent"/>
      <path d="M140 85H180V170H140Z" fill="none"/>
      <path d="M140 85H180V170H140"/>
      <path d="M140 85H180V170L142 170Z"/>
      <path d="M190 85H230V170Q230 172 190 170Z"/>
      <path d="M240 85H280V170H240Z M250 100H270V150H250Z"/>
    </svg>`;
    assert.match(auditSvg(svg).lieFactor.details, /Not a bar chart/);
  });

  function contrastOnBar(textFill: string, bar: string, x = 100) {
    return auditSvg(`<svg viewBox="0 0 400 300">
      <rect width="400" height="300" fill="#FFFFFF"/>
      <g transform="translate(20, 10)">${bar}</g>
      <text x="${x}" y="110" font-size="12" text-anchor="middle" fill="${textFill}">42%</text>
    </svg>`);
  }

  it("measures label contrast against the bar under the label", () => {
    const bar = '<rect x="50" y="50" width="60" height="150" fill="#1E3A8A"/>';

    const readable = contrastOnBar("#FFFFFF", bar);
    assert.ok(!readable.findings.some((f) => f.category === "contrast"));
    assert.equal(readable.stats.minTextContrast, 10.36);

    const unreadable = contrastOnBar("#1C1917", bar);
    assert.ok(unreadable.findings.some((f) => f.code === "low-contrast"));
    assert.equal(unreadable.passed, false);

    const beside = contrastOnBar("#FFFFFF", bar, 250);
    assert.equal(beside.stats.minTextContrast, 1);
  });

  it("uses the topmost visible bar fill, including opacity", () => {
    const dark = '<rect x="50" y="50" width="60" height="150" fill="#1E3A8A"/>';
    const light = '<rect x="50" y="50" width="60" height="150" fill="#FFFFFF"/>';
    assert.equal(contrastOnBar("#FFFFFF", dark + light).stats.minTextContrast, 1);
    assert.equal(contrastOnBar("#FFFFFF", `<g opacity="0">${dark}</g>`).stats.minTextContrast, 1);
    assert.equal(contrastOnBar("#FFFFFF", `<g display="none">${dark}</g>`).stats.minTextContrast, 1);
    assert.equal(contrastOnBar("#FFFFFF", `<g visibility="hidden">${dark}</g>`).stats.minTextContrast, 1);
    const faded = contrastOnBar("#FFFFFF", `<g opacity="0.2">${dark}</g>`).stats.minTextContrast;
    assert.ok(faded !== null && faded > 1 && faded < 3);
  });

  it("ignores bars whose position cannot be resolved", () => {
    const bar = '<rect width="300" height="300" fill="#1E3A8A"/>';
    const unresolved = [
      `<g transform="scale(0.5)">${bar}</g>`,
      `<g transform="matrix(0.5 0 0 0.5 0 0)">${bar}</g>`,
      `<g transform="skewX(-60)">${bar}</g>`,
      `<g style="transform: scale(0.5)">${bar}</g>`,
      '<rect x="10%" y="50" width="200" height="150" fill="#1E3A8A"/>',
      '<rect x="50" y="10%" width="60" height="150" fill="#1E3A8A"/>',
      '<rect x="50" y="50" width="80%" height="150" fill="#1E3A8A"/>',
      '<rect x="50" y="50" width="60" height="80%" fill="#1E3A8A"/>',
    ];
    for (const rect of unresolved) {
      assert.equal(contrastOnBar("#FFFFFF", rect).stats.minTextContrast, 1, rect);
      assert.ok(!contrastOnBar("#1C1917", rect).findings.some((f) => f.category === "contrast"), rect);
    }

    const px = '<rect x="50px" y="50px" width="60px" height="150px" fill="#1E3A8A"/>';
    assert.equal(contrastOnBar("#FFFFFF", px).stats.minTextContrast, 10.36);
  });

  it("does not measure a label against a rect hidden by a shape it cannot resolve", () => {
    const dark = '<rect x="50" y="50" width="60" height="150" fill="#1E3A8A"/>';
    const covers = [
      '<circle cx="80" cy="96" r="20" fill="#FFFFFF"/>',
      '<ellipse cx="80" cy="96" rx="20" ry="10" fill="#FFFFFF"/>',
      '<path d="M60 80H100V120H60Z" fill="#FFFFFF"/>',
      '<path d="M60 80L100 80Q105 100 100 120L60 120Z" fill="#FFFFFF"/>',
      '<path d="M60 80h40a5 5 0 0 1 5 5v35h-45z" fill="#FFFFFF"/>',
      '<polygon points="60,80 100,80 100,120 60,120" fill="#FFFFFF"/>',
      '<rect x="60" y="80" width="40" height="40" fill="url(#light)"/>',
      '<rect x="60" y="80" width="40" height="40" fill="lavender"/>',
      '<rect x="30" y="40" width="20" height="20" transform="scale(2)" fill="#FFFFFF"/>',
      '<g clip-path="url(#clip)"><rect x="60" y="80" width="40" height="40" fill="#FFFFFF"/></g>',
      '<g mask="url(#mask)"><rect x="60" y="80" width="40" height="40" fill="#FFFFFF"/></g>',
      '<svg x="60" y="80"><rect width="40" height="40" fill="#FFFFFF"/></svg>',
      '<svg x="60" y="80" width="40" height="40"><rect width="100%" height="100%" fill="#FFFFFF"/></svg>',
      '<rect x="-20" y="-10" width="400" height="300" fill="#FFFFFF"/>',
    ];
    for (const cover of covers) {
      const report = contrastOnBar("#1C1917", dark + cover);
      assert.ok(!report.findings.some((f) => f.category === "contrast"), cover);
      // An opaque rect on top is known again.
      assert.equal(contrastOnBar("#FFFFFF", cover + dark).stats.minTextContrast, 10.36, cover);
    }

    const clear = [
      '<circle cx="300" cy="96" r="20" fill="#FFFFFF"/>',
      '<polygon points="200,80 240,80 240,120" fill="#FFFFFF"/>',
      '<path d="M200 80L240 80L240 120Z" fill="#FFFFFF"/>',
      '<path d="M0 80h400v40h-400z" fill="none" stroke="#FFFFFF"/>',
      '<circle cx="80" cy="96" r="20" fill="#FFFFFF" fill-opacity="0"/>',
      '<circle cx="80" cy="96" r="20" fill="#FFFFFF" visibility="hidden"/>',
      '<rect width="400" height="300" fill="none"/>',
    ];
    for (const shape of clear) {
      assert.equal(contrastOnBar("#FFFFFF", dark + shape).stats.minTextContrast, 10.36, shape);
    }
  });

  it("uses the canvas for labels whose position cannot be resolved", () => {
    const label = '<text x="80" y="100" text-anchor="middle" fill="#1C1917">42%</text>';
    const labels = [
      `<g transform="scale(3)">${label}</g>`,
      `<svg x="200">${label}</svg>`,
      '<text x="80%" y="100" text-anchor="middle" fill="#1C1917">42%</text>',
    ];
    for (const text of labels) {
      const report = auditSvg(`<svg viewBox="0 0 400 300">
        <rect x="50" y="50" width="60" height="150" fill="#1E3A8A"/>${text}
      </svg>`);
      assert.ok(!report.findings.some((f) => f.category === "contrast"), text);
    }
  });

  it("blends a translucent bar once over a translucent canvas", () => {
    const canvas = (size: string) => auditSvg(`<svg viewBox="0 0 400 300">
      <rect ${size} fill="#000000" fill-opacity="0.5"/>
      <rect x="50" y="50" width="60" height="150" fill="#000000" fill-opacity="0.5"/>
      <text x="80" y="100" text-anchor="middle" fill="#FFFFFF">42%</text>
    </svg>`).stats.minTextContrast;
    assert.equal(canvas('width="400" height="300"'), 10.37);
    assert.equal(canvas('width="100%" height="100%"'), 10.37);
  });

  it("detects chartjunk: drop shadows, pie slices, text overlap, and rotated labels", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 500 300">
      <defs>
        <filter id="sh"><feDropShadow dx="2" dy="2" stdDeviation="2"/></filter>
      </defs>
      <rect width="500" height="300" fill="#FFFFFF"/>
      <g filter="url(#sh)">
        <path d="M250,150 L250,50 A100,100 0 0,1 350,150 Z" fill="#EF4444"/>
        <path d="M250,150 L350,150 A100,100 0 0,1 150,150 Z" fill="#3B82F6"/>
      </g>
      <text x="100" y="280" font-size="11" fill="#111111" transform="rotate(-45 100 280)">Label A</text>
      <text x="180" y="280" font-size="11" fill="#111111" transform="rotate(-45 180 280)">Label B</text>
      <text x="50" y="40" font-size="12" fill="#111111">Overlapping Text One</text>
      <text x="55" y="41" font-size="12" fill="#111111">Overlapping Text Two</text>
    </svg>`;

    const report = auditSvg(svg, "junk.svg");
    const codes = new Set(report.findings.map((f) => f.code));
    assert.ok(codes.has("drop-shadow"));
    assert.ok(codes.has("pie-or-donut"));
    assert.ok(codes.has("rotated-text"));
    assert.ok(codes.has("text-overlap"));
  });
});

const REPO_ROOT = resolve(import.meta.dirname, "..");
const AUDIT_CLI = resolve(
  REPO_ROOT,
  "skills/edward-tufte-charts/scripts/audit-svg.ts"
);
const EXAMPLES_DIR = "skills/edward-tufte-charts/examples";

function runCli(args: string[]) {
  const res = spawnSync(process.execPath, [AUDIT_CLI, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

function makeTempTree(): string {
  const root = mkdtempSync(join(tmpdir(), "tufte-batch-"));
  const examples = resolve(REPO_ROOT, EXAMPLES_DIR);
  mkdirSync(join(root, "charts", "nested"), { recursive: true });
  mkdirSync(join(root, "charts", ".hidden"), { recursive: true });
  mkdirSync(join(root, "charts", "node_modules"), { recursive: true });
  mkdirSync(join(root, "empty"), { recursive: true });
  copyFileSync(join(examples, "quarterly-revenue/after.svg"), join(root, "charts/b-after.svg"));
  copyFileSync(join(examples, "quarterly-revenue/before.svg"), join(root, "charts/nested/a-before.SVG"));
  writeFileSync(join(root, "charts/notes.txt"), "not a chart");
  copyFileSync(join(examples, "ab-conversion/before.svg"), join(root, "charts/.hidden/skip.svg"));
  copyFileSync(join(examples, "ab-conversion/before.svg"), join(root, "charts/node_modules/skip.svg"));
  copyFileSync(join(examples, "ab-conversion/before.svg"), join(root, "charts/.dotfile.svg"));
  return root;
}

describe("collectSvgFiles", () => {
  it("recursively finds all 6 example SVGs in sorted order", () => {
    const { files, hasDirectory } = collectSvgFiles([EXAMPLES_DIR]);
    assert.equal(hasDirectory, true);
    assert.deepEqual(files, [
      join(EXAMPLES_DIR, "ab-conversion", "after.svg"),
      join(EXAMPLES_DIR, "ab-conversion", "before.svg"),
      join(EXAMPLES_DIR, "latency-comparison", "after.svg"),
      join(EXAMPLES_DIR, "latency-comparison", "before.svg"),
      join(EXAMPLES_DIR, "quarterly-revenue", "after.svg"),
      join(EXAMPLES_DIR, "quarterly-revenue", "before.svg"),
    ]);
  });

  it("handles trailing slashes, hidden dirs, hidden files, node_modules and duplicates", () => {
    const root = makeTempTree();
    try {
      const charts = join(root, "charts");
      const expected = [join(charts, "b-after.svg"), join(charts, "nested/a-before.SVG")].sort();
      assert.deepEqual(collectSvgFiles([charts]).files, expected);
      assert.deepEqual(collectSvgFiles([charts + "/"]).files, expected);

      const mixed = collectSvgFiles([
        join(charts, "b-after.svg"),
        charts,
        join(charts, "b-after.svg"),
      ]);
      assert.deepEqual(mixed.files, expected);
      assert.equal(mixed.hasDirectory, true);

      const onlyFiles = collectSvgFiles([join(charts, "b-after.svg")]);
      assert.equal(onlyFiles.hasDirectory, false);
      assert.deepEqual(collectSvgFiles([join(root, "empty")]).files, []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("auditBatch", () => {
  it("summarizes a directory of charts", () => {
    const { files } = collectSvgFiles([EXAMPLES_DIR]);
    const batch = auditBatch(files);
    assert.deepEqual(batch.summary, {
      files: 6,
      passed: 3,
      failed: 3,
      averageScore: 53,
      totalErrors: 7,
      totalWarnings: 20,
    });
    assert.equal(batch.results.length, 6);
    assert.equal(batch.results[0].file, join(EXAMPLES_DIR, "ab-conversion", "after.svg"));
  });

  it("formats an aligned summary table with totals and failing details", () => {
    const batch = auditBatch(collectSvgFiles([EXAMPLES_DIR]).files);
    const text = formatBatchReport(batch);
    const lines = text.split("\n");
    assert.equal(lines[0], "Tufte SVG Batch Audit — 6 file(s)");
    const header = lines[2];
    for (const col of ["File", "Score", "Grade", "Data-Ink", "Errors", "Warnings", "Status"]) {
      assert.ok(header.includes(col), "header should include " + col);
    }
    const row = lines.find((l) => l.startsWith(join(EXAMPLES_DIR, "quarterly-revenue", "before.svg")));
    assert.ok(row);
    assert.match(row, /\s6\s+F\s+40%\s+2\s+8\s+FAIL$/);
    const passRow = lines.find((l) => l.startsWith(join(EXAMPLES_DIR, "ab-conversion", "after.svg")));
    assert.ok(passRow);
    assert.equal(passRow.indexOf("PASS"), row.indexOf("FAIL"));
    assert.ok(
      text.includes(
        "Total: 6 file(s), 3 passed, 3 failed · average score 53/100 · 7 error(s), 20 warning(s)"
      )
    );
    assert.ok(text.includes("Failing files (3):"));
    assert.ok(text.includes("Tufte SVG Audit — " + join(EXAMPLES_DIR, "ab-conversion", "before.svg")));
    assert.ok(!text.includes("Tufte SVG Audit — " + join(EXAMPLES_DIR, "ab-conversion", "after.svg")));
  });
});

describe("GitHub Actions annotations", () => {
  it("escapes file properties and messages, skipping informational findings", () => {
    const report = auditSvg("<svg></svg>", "charts/a,b:50%\r\n.svg");
    const finding = {
      code: "contrast",
      category: "contrast" as const,
      message: "50%: low,\r\ncheck labels",
      suggestion: "Use darker text",
    };
    report.findings = [
      { ...finding, severity: "warn" },
      { ...finding, severity: "info" },
      { ...finding, severity: "error" },
    ];
    assert.deepEqual(formatGitHubAnnotations(report), [
      "::warning file=charts/a%2Cb%3A50%25%0D%0A.svg::contrast: 50%25: low,%0D%0Acheck labels",
      "::error file=charts/a%2Cb%3A50%25%0D%0A.svg::contrast: 50%25: low,%0D%0Acheck labels",
    ]);
  });

  it("prints only annotations for every file in a directory", () => {
    const res = runCli(["--format", "github", EXAMPLES_DIR]);
    assert.equal(res.status, 1);
    const lines = res.stdout.trimEnd().split(/\r?\n/);
    assert.equal(lines.length, 27);
    assert.equal(lines.filter((line) => line.startsWith("::error file=")).length, 7);
    assert.equal(lines.filter((line) => line.startsWith("::warning file=")).length, 20);
  });

  it("rejects missing, unknown or conflicting formats", () => {
    for (const flags of [["--format"], ["--format", "xml"], ["--format", "github", "--json"]]) {
      const res = runCli([EXAMPLES_DIR, ...flags]);
      assert.equal(res.status, 2);
      assert.equal(res.stdout, "");
      assert.match(res.stderr, /--format github/);
    }
  });
});

describe("audit-svg CLI batch mode", () => {
  it("audits a directory and prints the summary table", () => {
    const res = runCli([EXAMPLES_DIR]);
    assert.equal(res.status, 1);
    assert.ok(res.stdout.startsWith("Tufte SVG Batch Audit — 6 file(s)"));
    assert.ok(res.stdout.includes("3 passed, 3 failed"));
  });

  it("audits several explicit files as a batch", () => {
    const res = runCli([
      EXAMPLES_DIR + "/ab-conversion/after.svg",
      EXAMPLES_DIR + "/quarterly-revenue/after.svg",
    ]);
    assert.equal(res.status, 0);
    assert.ok(res.stdout.startsWith("Tufte SVG Batch Audit — 2 file(s)"));
    assert.ok(res.stdout.includes("2 passed, 0 failed"));
    assert.ok(!res.stdout.includes("Failing files"));
  });

  it("outputs structured JSON with --json", () => {
    const res = runCli([EXAMPLES_DIR, "--json"]);
    assert.equal(res.status, 1);
    const parsed = JSON.parse(res.stdout);
    assert.deepEqual(Object.keys(parsed), ["summary", "results"]);
    assert.deepEqual(Object.keys(parsed.summary), [
      "files",
      "passed",
      "failed",
      "averageScore",
      "totalErrors",
      "totalWarnings",
    ]);
    assert.equal(parsed.summary.files, 6);
    assert.equal(parsed.results.length, 6);
    assert.equal(typeof parsed.results[0].score, "number");
  });

  it("keeps single-file output unchanged", () => {
    const file = EXAMPLES_DIR + "/ab-conversion/after.svg";
    const res = runCli([file]);
    assert.equal(res.status, 0);
    assert.ok(res.stdout.startsWith("Tufte SVG Audit — " + file + "\n"));
    const json = runCli([file, "--json"]);
    assert.equal(JSON.parse(json.stdout).file, file);
  });

  it("fails a warnings-only file in batch mode only with --strict", () => {
    const root = mkdtempSync(join(tmpdir(), "tufte-strict-"));
    try {
      const dir = join(root, "charts");
      mkdirSync(dir);
      copyFileSync(
        resolve(REPO_ROOT, EXAMPLES_DIR, "quarterly-revenue/after.svg"),
        join(dir, "clean.svg")
      );
      writeFileSync(
        join(dir, "warn-only.svg"),
        [
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 300">',
          '  <rect width="600" height="300" fill="#FCFBF8"/>',
          '  <text x="32" y="34" font-size="18" font-weight="bold" fill="#1C1917">Slope</text>',
          '  <g data-role="data">',
          '    <line x1="150" y1="200" x2="450" y2="110" stroke="#B91C1C" stroke-width="2.4"/>',
          '    <text transform="rotate(-30 138 204)" x="138" y="204" text-anchor="end" font-size="12" fill="#1C1917">42</text>',
          '    <text transform="rotate(-30 462 114)" x="462" y="114" text-anchor="start" font-size="12" fill="#1C1917">78</text>',
          "  </g>",
          "</svg>",
        ].join("\n")
      );

      const warnReport = auditBatch([join(dir, "warn-only.svg")]).results[0];
      assert.equal(warnReport.counts.errors, 0);
      assert.ok(warnReport.counts.warnings > 0);
      assert.equal(warnReport.passed, true);

      const flags = [join(dir, "warn-only.svg"), "--format", "github"];
      const github = runCli(flags);
      assert.equal(github.status, 0);
      assert.match(github.stdout, /^::warning file=.*warn-only\.svg::/);
      const strictGitHub = runCli([...flags, "--strict"]);
      assert.equal(strictGitHub.status, 1);
      assert.equal(strictGitHub.stdout, github.stdout);

      const lenient = runCli([dir]);
      assert.equal(lenient.status, 0);
      assert.ok(lenient.stdout.includes("2 passed, 0 failed"));

      const strict = runCli([dir, "--strict"]);
      assert.equal(strict.status, 1);
      assert.ok(strict.stdout.includes("[strict]"));
      assert.ok(strict.stdout.includes("1 passed, 1 failed"));

      const strictJson = runCli([dir, "--strict", "--json"]);
      assert.equal(strictJson.status, 1);
      assert.equal(JSON.parse(strictJson.stdout).summary.failed, 1);

      assert.equal(runCli([EXAMPLES_DIR, "--strict"]).status, 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("exits cleanly with an error when a directory has no SVG files", () => {
    const root = mkdtempSync(join(tmpdir(), "tufte-empty-"));
    try {
      const res = runCli([root]);
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /no \.svg files found/);
      assert.equal(res.stdout, "");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
