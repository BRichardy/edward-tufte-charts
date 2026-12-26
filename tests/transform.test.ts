import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { auditSvg } from "../skills/edward-tufte-charts/scripts/audit-svg.ts";
import { parseTransform } from "../skills/edward-tufte-charts/scripts/lib/svg-parser.ts";

function codes(body: string): string[] {
  const svg = `<svg viewBox="0 0 600 400">${body}</svg>`;
  return auditSvg(svg, "transform.svg").findings.map((finding) => finding.code);
}

function assertMaps(raw: string, [x, y]: [number, number], expected: [number, number]): void {
  const { a, b, c, d, e, f } = parseTransform(raw).matrix;
  const actual = [a * x + c * y + e, b * x + d * y + f];
  actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-9, `${raw}: ${actual}`));
}

describe("SVG transform lists", () => {
  it("applies functions left to right, with one or two arguments", () => {
    assertMaps("translate(10,20) scale(2)", [1, 1], [12, 22]);
    assertMaps("scale(2) translate(10 20)", [1, 1], [22, 42]);
    assertMaps("scale(2, 3)", [1, 1], [2, 3]);
    assertMaps("rotate(90 10 10)", [20, 10], [10, 20]);
    assertMaps("matrix(1 0 0 1 5e1 -2.5E1)", [0, 0], [50, -25]);
    assertMaps("skewX(45)", [0, 10], [10, 10]);
    assertMaps("skewY(45)", [10, 0], [10, 10]);
  });
});

describe("auditSvg with transforms", () => {
  it("reports text shrunk below the minimum by a scaled ancestor", () => {
    const body = `<g transform="scale(0.5)"><g><text x="40" y="40" font-size="12">Shrunk</text></g></g>`;
    assert.ok(codes(body).includes("small-font"));
  });

  it("sizes text by its height under a non-uniform scale", () => {
    const tall = `<text transform="scale(0.5 1)" x="40" y="40" font-size="12">Narrow</text>`;
    const short = `<text transform="scale(1 0.5)" x="40" y="80" font-size="12">Squat</text>`;
    assert.ok(!codes(tall).includes("small-font"));
    assert.ok(codes(short).includes("small-font"));
  });

  it("keeps 10px text at 10px when rotated", () => {
    const body = `<text transform="rotate(30)" x="100" y="40" font-size="10">Edge</text>`;
    assert.ok(!codes(body).includes("small-font"));
  });

  it("reports labels tilted with matrix() as rotated, not overlapping", () => {
    const tilted = (x: number) =>
      `<text transform="matrix(0.7071 -0.7071 0.7071 0.7071 ${x} 280)" font-size="12">Category name</text>`;
    const found = codes(tilted(100) + tilted(130));
    assert.ok(found.includes("rotated-text"));
    assert.ok(!found.includes("text-overlap"));
  });

  it("places scaled labels where they are drawn", () => {
    const body = `<g transform="scale(10)"><text x="2" y="4" font-size="1.2">First label</text></g>
      <text x="20" y="40" font-size="12">Second label</text>`;
    assert.ok(codes(body).includes("text-overlap"));
  });

  it("scales bars with their labels when checking the baseline", () => {
    const chart = `<text x="50" y="60" text-anchor="end" font-size="11">60%</text>
      <text x="50" y="260" text-anchor="end" font-size="11">50%</text>
      <rect x="120" y="220" width="60" height="40"/><rect x="240" y="140" width="60" height="120"/>`;
    const scaled = `<g transform="scale(0.9)">${chart}</g>`;
    assert.ok(codes(chart).includes("truncated-baseline"));
    assert.ok(codes(scaled).includes("truncated-baseline"));
  });
});
