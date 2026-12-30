import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { auditSvg } from "../skills/edward-tufte-charts/scripts/audit-svg.ts";
import {
  contrastRatio,
  parseColor,
} from "../skills/edward-tufte-charts/scripts/lib/color.ts";

const code = "low-data-contrast";

function chart(contents: string, background = "#ffffff") {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300">
    <rect width="400" height="300" fill="${background}"/>
    ${contents}
  </svg>`;
}

function line(stroke: string, attributes = "") {
  return `<line class="series" x1="30" y1="230" x2="320" y2="50"
    stroke="${stroke}" stroke-width="2" ${attributes}/>`;
}

function findings(svg: string) {
  return auditSvg(svg).findings.filter((finding) => finding.code === code);
}

function expectWarning(svg: string) {
  const warnings = findings(svg);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].severity, "warn");
  assert.equal(warnings[0].category, "contrast");
}

describe("data geometry contrast", () => {
  it("warns about an almost white line on white, without treating it as a text error", () => {
    const svg = chart(line("#f8f8f8"));
    expectWarning(svg);
    const report = auditSvg(svg);
    assert.equal(report.counts.errors, 0);
    assert.equal(report.counts.warnings, 1);
    assert.equal(report.score, 94);
    assert.equal(report.stats.minTextContrast, null);
  });

  for (const [name, geometry] of [
    ["bar", '<rect class="bars" x="40" y="80" width="50" height="150" fill="#f0f0f0"/>'],
    ["circle", '<circle class="points" cx="100" cy="100" r="8" fill="#f0f0f0"/>'],
    ["ellipse", '<ellipse class="points" cx="100" cy="100" rx="10" ry="8" fill="#f0f0f0"/>'],
    ["polyline", '<polyline class="series" points="40,230 150,150 320,50" fill="none" stroke="#f0f0f0"/>'],
    ["polygon", '<polygon class="data" points="40,230 150,150 320,230" fill="#f0f0f0"/>'],
    ["path", '<path class="series" d="M40 230L150 150L320 50" fill="none" stroke="#f0f0f0"/>'],
    ["stroke-only bar", '<rect class="bars" x="40" y="80" width="50" height="150" fill="none" stroke="#f0f0f0"/>'],
  ]) {
    it(`warns on faint ${name} paint`, () => {
      expectWarning(chart(geometry));
    });
  }

  it("evaluates data against the actual dark canvas", () => {
    expectWarning(chart(line("#222222"), "#111111"));
    assert.equal(findings(chart(line("#ffffff"), "#111111")).length, 0);
  });

  it("uses the raw threshold, not the displayed rounded contrast", () => {
    const bg = parseColor("#ffffff")!;
    const below = contrastRatio(parseColor("#959595")!, bg);
    const above = contrastRatio(parseColor("#949494")!, bg);
    assert.ok(below < 3 && above >= 3);
    assert.equal(below.toFixed(2), "3.00");
    expectWarning(chart(line("#959595")));
    assert.equal(findings(chart(line("#949494"))).length, 0);
  });

  it("allows muted context alongside a strong visible main series", () => {
    assert.equal(findings(chart(line("#f0f0f0") + line("#1d4ed8"))).length, 0);
  });

  it("uses composited color and inherited CSS paint opacity", () => {
    expectWarning(chart(line("rgba(0,0,0,0.15)")));
    expectWarning(chart(`
      <style>.faint { stroke:#000000; stroke-opacity:0.15; }</style>
      <g class="faint"><line data-role="data" x1="40" y1="230" x2="300" y2="60"/></g>
    `));
    expectWarning(chart(`<g opacity="0.15">${line("#000000")}</g>`));
  });

  it("resolves SVG percentage opacity for the data contrast check", () => {
    expectWarning(chart(line("#000000", 'stroke-opacity="15%"')));
    expectWarning(chart(`<g opacity="15%">${line("#000000")}</g>`));
    expectWarning(chart(line("#f0f0f0") + `<g opacity="0%">${line("#000000")}</g>`));
    expectWarning(chart(line("#f0f0f0") + line("#000000", 'stroke-opacity="0%"')));
  });

  it("uses SVG's default black fill on a full-canvas rectangle", () => {
    expectWarning(`<svg viewBox="0 0 400 300">
      <rect width="400" height="300"/>
      ${line("#222222")}
    </svg>`);
  });

  it("ignores a transparent placeholder before the visible canvas", () => {
    expectWarning(`<svg viewBox="0 0 400 300">
      <rect width="400" height="300" fill="#ffffff" fill-opacity="0"/>
      <rect width="400" height="300" fill="#111111"/>
      ${line("#222222")}
    </svg>`);
  });

  it("checks a collinear polyline's stroke rather than its zero-area default fill", () => {
    expectWarning(chart('<polyline class="series" points="40,230 180,140 320,50" stroke="#f0f0f0"/>'));
  });

  it("checks a large rectangle explicitly identified as a data bar", () => {
    expectWarning(chart('<rect class="bars" x="20" y="30" width="220" height="120" fill="#f0f0f0"/>'));
  });

  it("does not count the zero-area fill of an open collinear linear path", () => {
    for (const d of [
      "M40 230 L180 140 L320 50",
      "m40 230 l140 -90 140 -90",
      "M40 100 H180 H320",
      "M100 40 V160 V260",
      "M40 230 180 140 320 50",
    ]) {
      expectWarning(chart(`<path class="series" d="${d}" stroke="#f0f0f0"/>`));
    }
    const triangle = '<path class="data" d="M80 230 L180 50 L280 230"/>';
    assert.equal(findings(chart(triangle + line("#f0f0f0"))).length, 0);
  });

  it("treats explicitly marked bars occupying most of the canvas as data", () => {
    const faintBar = '<rect class="bars" x="15" y="10" width="370" height="280" fill="#f0f0f0"/>';
    const strongBar = '<rect class="bars" x="15" y="10" width="370" height="280" fill="#1d4ed8"/>';
    expectWarning(chart(faintBar));
    assert.equal(findings(chart(strongBar + line("#f0f0f0"))).length, 0);
    // With no separate canvas rectangle, the explicitly identified bar
    // must not be mistaken for the canvas by the new contrast check.
    assert.equal(findings(`<svg viewBox="0 0 400 300">${strongBar}</svg>`).length, 0);
  });

  it("ignores a hidden background for data contrast", () => {
    expectWarning(`<svg viewBox="0 0 400 300">
      <g display="none"><rect width="400" height="300" fill="#111111"/></g>
      ${line("#f0f0f0")}
    </svg>`);
  });

  it("does not guess a contrast against an unresolved canvas paint", () => {
    assert.equal(findings(`<svg viewBox="0 0 400 300">
      <defs><linearGradient id="bg"><stop offset="0" stop-color="#eeeeee"/>
      <stop offset="1" stop-color="#222222"/></linearGradient></defs>
      <rect width="400" height="300" fill="url(#bg)"/>
      ${line("#f0f0f0")}
    </svg>`).length, 0);
  });

  it("does not assume an implicit fill on two-point strokes", () => {
    expectWarning(chart('<polyline class="series" points="40,230 320,50" stroke="#f0f0f0"/>'));
    expectWarning(chart('<path class="series" d="M40 230L320 50" stroke="#f0f0f0"/>'));
  });

  it("does not treat a line's fill as data paint", () => {
    expectWarning(chart(line("#f0f0f0", 'fill="#000000"')));
  });

  it("does not treat hidden or fully transparent strong paint as visible evidence", () => {
    for (const hidden of [
      `<g display="none">${line("#000000")}</g>`,
      `<style>.hidden { display:none; }</style><g class="hidden">${line("#000000")}</g>`,
      `<g visibility="hidden">${line("#000000")}</g>`,
      `<g opacity="0">${line("#000000")}</g>`,
      line("#000000", 'stroke-opacity="0"'),
      line("rgba(0,0,0,0)"),
      '<line data-role="data" x1="30" y1="230" x2="320" y2="50" stroke="#000000" stroke-width="0"/>',
      '<line data-role="data" x1="30" y1="230" x2="30" y2="230" stroke="#000000"/>',
    ]) {
      expectWarning(chart(line("#f0f0f0") + hidden));
      assert.equal(findings(chart(hidden)).length, 0);
    }
  });

  it("excludes chrome, the canvas, definitions and text from data paints", () => {
    const decoration = `
      <defs>${line("#000000")}</defs>
      <g class="grid"><line x1="0" y1="0" x2="400" y2="0" stroke="#000000"/></g>
      <text x="20" y="20" fill="#000000" font-size="14">Sample</text>`;
    expectWarning(chart(decoration + line("#f0f0f0")));
    assert.equal(findings(chart(decoration)).length, 0);
  });

  it("preserves the existing hue count for outlined circles and ellipses", () => {
    const svg = chart(`
      <circle class="points" cx="50" cy="150" r="8" fill="none" stroke="#ef4444"/>
      <ellipse class="points" cx="110" cy="150" rx="10" ry="8" fill="none" stroke="#22c55e"/>
      <circle class="points" cx="170" cy="150" r="8" fill="none" stroke="#2563eb"/>
      <ellipse class="points" cx="230" cy="150" rx="10" ry="8" fill="none" stroke="#7c3aed"/>
    `);
    const report = auditSvg(svg);
    assert.equal(report.stats.saturatedHues, 4);
    assert.equal(report.findings.filter((f) => f.code === code).length, 0);
    assert.ok(report.findings.some((f) => f.code === "rainbow-palette"));
  });

  it("recognizes the specified SVG default solid fill on a real bar", () => {
    const defaultFill = '<rect class="bars" x="40" y="80" width="50" height="150"/>';
    assert.equal(findings(chart(defaultFill + line("#f0f0f0"))).length, 0);
  });

  it("keeps a weak but visible paint when other paints are absent", () => {
    const invisible = '<rect class="bars" x="40" y="80" width="50" height="150" fill="none"/>';
    expectWarning(chart(invisible + line("#f0f0f0")));
    assert.equal(findings(chart(invisible)).length, 0);
  });

  it("does not guess contrast for unresolved gradients or colors", () => {
    const unknown = `<defs><linearGradient id="g">
      <stop offset="0" stop-color="#eeeeee"/><stop offset="1" stop-color="#222222"/>
      </linearGradient></defs><rect class="bars" width="50" height="150" x="40" y="80" fill="url(#g)"/>`;
    assert.equal(findings(chart(unknown)).length, 0);
    assert.equal(findings(chart(unknown + line("#f0f0f0"))).length, 0);
    assert.equal(findings(chart(line("currentColor") + line("#f0f0f0"))).length, 0);
  });
});
