import {
  blendOver,
  contrastRatio,
  countDistinctSaturatedHues,
  parseColor,
  relativeLuminance,
  type RgbColor,
} from "./color.ts";
import {
  getAccumulatedTransform,
  getAncestorDescriptor,
  getComputedProp,
  getEffectiveOpacity,
  getTextContent,
  hasAncestorTag,
  parseNumber,
  parseRectangularPath,
  parseSvg,
  type SvgDocument,
  type SvgNode,
  type ViewBox,
} from "./svg-parser.ts";

export type Severity = "error" | "warn" | "info";

export interface AuditFinding {
  code: string;
  severity: Severity;
  category: "data-ink" | "lie-factor" | "chartjunk" | "typography" | "contrast";
  message: string;
  suggestion: string;
}

export interface LieFactorSummary {
  checked: boolean;
  truncatedBaseline: boolean;
  estimatedLieFactor: number | null;
  details: string;
}

export interface AuditReport {
  file: string;
  score: number;
  grade: "A" | "B" | "C" | "D" | "F";
  passed: boolean;
  dataInkRatio: number;
  dataInkUnits: number;
  nonDataInkUnits: number;
  lieFactor: LieFactorSummary;
  counts: {
    errors: number;
    warnings: number;
    info: number;
  };
  stats: {
    elements: number;
    textElements: number;
    saturatedHues: number;
    minTextContrast: number | null;
    viewBox: string;
  };
  findings: AuditFinding[];
}

const NON_RENDERED_ANCESTORS = new Set([
  "defs",
  "clippath",
  "mask",
  "filter",
  "lineargradient",
  "radialgradient",
  "pattern",
  "symbol",
  "title",
  "desc",
  "metadata",
  "style",
]);

const WHITE: RgbColor = { r: 255, g: 255, b: 255, a: 1 };
const BLACK: RgbColor = { r: 0, g: 0, b: 0, a: 1 };

function detectBackground(doc: SvgDocument): RgbColor {
  const svgBg = parseColor(doc.root.style["background"] ?? doc.root.style["background-color"]);
  if (svgBg) return blendOver(svgBg, WHITE);

  const vw = doc.viewBox.width;
  const vh = doc.viewBox.height;

  for (const node of doc.allNodes) {
    if (node.tag !== "rect" || hasAncestorTag(node, NON_RENDERED_ANCESTORS)) continue;
    const w = parseNumber(node.attrs["width"], 0);
    const h = parseNumber(node.attrs["height"], 0);
    const isPercentFull =
      node.attrs["width"] === "100%" && node.attrs["height"] === "100%";
    if (isPercentFull || (w >= vw * 0.9 && h >= vh * 0.9)) {
      const fill = parseColor(getComputedProp(node, "fill", doc.cssRules));
      if (fill) {
        const op = getEffectiveOpacity(node, doc.cssRules, "fill");
        return blendOver({ ...fill, a: fill.a * op }, WHITE);
      }
    }
  }
  return WHITE;
}

function approximatePathLength(d: string): number {
  const nums = d.match(/[-+]?\d*\.?\d+/g)?.map(Number) ?? [];
  if (nums.length < 4) return 20;
  let total = 0;
  for (let i = 2; i + 1 < nums.length; i += 2) {
    const dx = nums[i] - nums[i - 2];
    const dy = nums[i + 1] - nums[i - 1];
    const seg = Math.hypot(dx, dy);
    if (Number.isFinite(seg) && seg < 2000) {
      total += seg;
    }
  }
  return Math.max(10, total);
}

function approximatePolylineLength(pointsRaw: string): number {
  const nums = pointsRaw
    .trim()
    .split(/[\s,]+/)
    .map(Number)
    .filter((n) => Number.isFinite(n));
  if (nums.length < 4) return 10;
  let total = 0;
  for (let i = 2; i + 1 < nums.length; i += 2) {
    total += Math.hypot(nums[i] - nums[i - 2], nums[i + 1] - nums[i - 1]);
  }
  return total;
}

function parseNumericLabel(text: string): number | null {
  const cleaned = text.trim();
  if (!cleaned) return null;
  // Match values like "$1.2M", "54.2%", "120ms", "4,200", "-12.5", "+3.1%"
  const m = cleaned.match(
    /^(?:[+-])?(?:[$€£¥]|R\$)?\s*([-+]?\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:%|k|m|b|ms|s|x)?$/i
  );
  if (!m) return null;
  const num = Number(m[1].replace(/,/g, ""));
  if (!Number.isFinite(num)) return null;
  const suffix = cleaned.slice(-1).toLowerCase();
  if (cleaned.toLowerCase().endsWith("ms")) return num;
  if (suffix === "k") return num * 1_000;
  if (suffix === "m") return num * 1_000_000;
  if (suffix === "b") return num * 1_000_000_000;
  return num;
}

function isNumericLookingText(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 16) return false;
  return /^(?:[+-])?(?:[$€£¥]|R\$)?\s*\d[\d,.]*\s*(?:%|k|m|b|ms|s|x)?$/i.test(t);
}

interface TextBox {
  node: SvgNode;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontSize: number;
  rotated: boolean;
  rotateDeg: number;
}

function getTextBox(node: SvgNode, doc: SvgDocument): TextBox | null {
  const text = getTextContent(node);
  if (!text) return null;
  const tf = getAccumulatedTransform(node);
  const x = parseNumber(node.attrs["x"], 0) + tf.tx;
  const y = parseNumber(node.attrs["y"], 0) + tf.ty;
  const fontSize = parseNumber(
    getComputedProp(node, "font-size", doc.cssRules),
    12
  );
  const anchor = (
    getComputedProp(node, "text-anchor", doc.cssRules) ?? "start"
  ).toLowerCase();

  const estWidth = Math.max(fontSize * 0.6, text.length * fontSize * 0.54);
  const estHeight = fontSize * 0.95;

  let left = x;
  if (anchor === "middle") left = x - estWidth / 2;
  else if (anchor === "end") left = x - estWidth;

  const top = y - estHeight * 0.8;
  const normRot = ((tf.rotateDeg % 360) + 360) % 360;
  const rotated = normRot > 2 && normRot < 358;

  return {
    node,
    text,
    x: left,
    y: top,
    width: estWidth,
    height: estHeight,
    fontSize,
    rotated,
    rotateDeg: tf.rotateDeg,
  };
}

/** The audit's coordinates only account for translations. */
function hasUnsupportedTransform(node: SvgNode, doc: SvgDocument): boolean {
  const transform = getComputedProp(node, "transform", doc.cssRules);
  return Boolean(transform && (
    transform !== node.attrs["transform"] ||
    transform.replace(/translate\(\s*[-+]?\d*\.?\d+(?:[\s,]+[-+]?\d*\.?\d+)?\s*\)|[\s,]/gi, "")
  ));
}

function pathBarBounds(
  node: SvgNode,
  doc: SvgDocument,
  clipPaths: Map<string, SvgNode>,
): ViewBox | null {
  const bounds = parseRectangularPath(node.attrs["d"] ?? "");
  if (!bounds || getEffectiveOpacity(node, doc.cssRules, "fill") === 0) return null;

  const { tx, ty } = getAccumulatedTransform(node);
  let left = bounds.x + tx;
  let top = bounds.y + ty;
  let right = left + bounds.width;
  let bottom = top + bounds.height;
  for (let cur: SvgNode | null = node; cur; cur = cur.parent) {
    if (getComputedProp(cur, "display", doc.cssRules) === "none") return null;
    if (hasUnsupportedTransform(cur, doc)) return null;

    const clipRef = getComputedProp(cur, "clip-path", doc.cssRules);
    if (!clipRef || clipRef === "none") continue;
    const clipId = clipRef.match(/^url\(\s*#([^\s)]+)\s*\)$/)?.[1];
    const clip = clipId && clipPaths.get(clipId);
    if (!clip || clip.children.length !== 1 || clip.attrs["transform"] ||
        (clip.attrs["clippathunits"] ?? "userSpaceOnUse") !== "userSpaceOnUse") return null;

    const rect = clip.children[0];
    if (rect.tag !== "rect" || rect.attrs["transform"] || rect.attrs["rx"] || rect.attrs["ry"]) return null;
    if (["x", "y", "width", "height"].some((attr) => rect.attrs[attr]?.endsWith("%"))) return null;
    const offset = getAccumulatedTransform(cur);
    const clipX = parseNumber(rect.attrs["x"]) + offset.tx;
    const clipY = parseNumber(rect.attrs["y"]) + offset.ty;
    left = Math.max(left, clipX);
    top = Math.max(top, clipY);
    right = Math.min(right, clipX + parseNumber(rect.attrs["width"]));
    bottom = Math.min(bottom, clipY + parseNumber(rect.attrs["height"]));
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function detectLieFactor(
  doc: SvgDocument,
  textBoxes: TextBox[],
  findings: AuditFinding[],
): LieFactorSummary {
  const bars: {
    node: SvgNode;
    x: number;
    y: number;
    w: number;
    h: number;
    bottom: number;
    dataValue: number | null;
    dataBaseline: number | null;
  }[] = [];

  const vw = doc.viewBox.width;
  const vh = doc.viewBox.height;
  const clipPaths = new Map<string, SvgNode>();
  for (const node of doc.allNodes) {
    if (node.tag === "clippath" && node.attrs["id"]) clipPaths.set(node.attrs["id"], node);
  }

  for (const node of doc.allNodes) {
    if ((node.tag !== "rect" && node.tag !== "path") || hasAncestorTag(node, NON_RENDERED_ANCESTORS)) continue;
    const descriptor = getAncestorDescriptor(node);
    // Vega's role-frame wraps the whole chart, including its data marks.
    const desc = node.tag === "path" ? descriptor.replace(/\brole-frame\b/g, "") : descriptor;
    if (/(legend|background|frame|box|chrome|grid|swatch)/.test(desc)) continue;

    const fillRaw = getComputedProp(node, "fill", doc.cssRules);
    if (fillRaw === "none" || fillRaw === "transparent") continue;
    const visibility = getComputedProp(node, "visibility", doc.cssRules);
    if (visibility === "hidden" || visibility === "collapse") continue;

    const tf = getAccumulatedTransform(node);
    const bounds = node.tag === "rect" ? {
      x: parseNumber(node.attrs["x"]) + tf.tx,
      y: parseNumber(node.attrs["y"]) + tf.ty,
      width: parseNumber(node.attrs["width"]),
      height: parseNumber(node.attrs["height"]),
    } : pathBarBounds(node, doc, clipPaths);
    if (!bounds) continue;
    const { x, y, width: w, height: h } = bounds;
    if (w <= 0 || h <= 0) continue;
    // Skip full background or huge plot-area boxes
    if (w >= vw * 0.45 && h >= vh * 0.35) continue;
    // Skip tiny legend swatches
    if (w <= 14 && h <= 14) continue;

    const dataValue =
      node.attrs["data-value"] !== undefined
        ? Number(node.attrs["data-value"])
        : null;
    const dataBaseline =
      node.attrs["data-baseline"] !== undefined
        ? Number(node.attrs["data-baseline"])
        : null;

    bars.push({
      node,
      x,
      y,
      w,
      h,
      bottom: y + h,
      dataValue: dataValue !== null && Number.isFinite(dataValue) ? dataValue : null,
      dataBaseline:
        dataBaseline !== null && Number.isFinite(dataBaseline) ? dataBaseline : null,
    });
  }

  // Case 1: Explicit data-value / data-baseline attributes on bars
  const taggedBars = bars.filter((b) => b.dataValue !== null && b.dataValue > 0);
  if (taggedBars.length >= 2) {
    // Determine orientation (vertical if bottoms align, horizontal if lefts align)
    const vertical =
      Math.max(...taggedBars.map((b) => b.bottom)) -
        Math.min(...taggedBars.map((b) => b.bottom)) <=
      4;
    const lengths = taggedBars.map((b) => (vertical ? b.h : b.w));
    const values = taggedBars.map((b) => b.dataValue as number);
    const minVal = Math.min(...values);
    const maxVal = Math.max(...values);
    const minLen = Math.min(...lengths);
    const maxLen = Math.max(...lengths);

    if (minVal > 0 && minLen > 0 && maxVal > minVal) {
      const dataRatio = maxVal / minVal;
      const visualRatio = maxLen / minLen;
      const lieFactor = Number((visualRatio / dataRatio).toFixed(2));
      const explicitNonZeroBaseline = taggedBars.some(
        (b) => b.dataBaseline !== null && b.dataBaseline > 0
      );
      if (explicitNonZeroBaseline || lieFactor > 1.05 || lieFactor < 0.95) {
        return {
          checked: true,
          truncatedBaseline: explicitNonZeroBaseline || lieFactor > 1.05,
          estimatedLieFactor: lieFactor,
          details: `Visual bar ratio (${visualRatio.toFixed(2)}x) vs data ratio (${dataRatio.toFixed(2)}x) yields Lie Factor ${lieFactor}.`,
        };
      }
      return {
        checked: true,
        truncatedBaseline: false,
        estimatedLieFactor: lieFactor,
        details: `Bar lengths are proportional to values (Lie Factor ${lieFactor}).`,
      };
    }
  }

  // Case 2: Automatic vertical bar-chart baseline detection using Y-axis ticks
  const baselineGroups = new Map<number, typeof bars>();
  for (const b of bars) {
    if (b.h < 8 || b.w < 6 || b.w > vw * 0.35) continue;
    const bucket = Math.round(b.bottom / 3) * 3;
    const arr = baselineGroups.get(bucket) ?? [];
    arr.push(b);
    baselineGroups.set(bucket, arr);
  }

  let bestGroup: typeof bars = [];
  for (const group of baselineGroups.values()) {
    // Treat an untagged path as a bar only if it has a separate, similarly wide peer.
    const candidates = group.filter((b) => b.node.tag === "rect" || group.some((peer) =>
      Math.abs(b.w - peer.w) <= Math.max(b.w, peer.w) * 0.1 &&
      (b.x + b.w <= peer.x + 1e-7 || peer.x + peer.w <= b.x + 1e-7)
    ));
    if (candidates.length >= 2 && candidates.length > bestGroup.length) {
      bestGroup = candidates;
    }
  }

  if (bestGroup.length >= 2) {
    const hasPathBars = bestGroup.some((b) => b.node.tag === "path");
    const baseLineY =
      bestGroup.reduce((s, b) => s + b.bottom, 0) / bestGroup.length;
    const minBarX = Math.min(...bestGroup.map((b) => b.x));

    // Find numeric tick labels to the left of the bars
    const yTicks: { y: number; value: number }[] = [];
    for (const tb of textBoxes) {
      if (tb.x + tb.width <= minBarX + 20) {
        const val = parseNumericLabel(tb.text);
        if (val !== null) {
          yTicks.push({ y: tb.y + tb.height * 0.6, value: val });
        }
      }
    }

    if (yTicks.length >= 2) {
      // Find tick closest to the bar baseline Y
      yTicks.sort((a, b) => Math.abs(a.y - baseLineY) - Math.abs(b.y - baseLineY));
      const baseTick = yTicks[0];
      const topTick = [...yTicks].sort((a, b) => a.y - b.y)[0];

      if (
        Math.abs(baseTick.y - baseLineY) <= 18 &&
        topTick.value > baseTick.value &&
        baseTick.y > topTick.y
      ) {
        if (baseTick.value === 0 && hasPathBars) {
          return {
            checked: true,
            truncatedBaseline: false,
            estimatedLieFactor: 1,
            details: "The vertical bar baseline starts at 0.",
          };
        }
        const pxPerUnit = (baseTick.y - topTick.y) / (topTick.value - baseTick.value);
        const inferredVals = bestGroup.map(
          (b) => baseTick.value + b.h / pxPerUnit
        );
        const minVal = Math.min(...inferredVals);
        const maxVal = Math.max(...inferredVals);
        const minLen = Math.min(...bestGroup.map((b) => b.h));
        const maxLen = Math.max(...bestGroup.map((b) => b.h));

        if (baseTick.value > 0 && minVal > 0 && minLen > 0 && maxVal > minVal) {
          const dataRatio = maxVal / minVal;
          const visualRatio = maxLen / minLen;
          const lieFactor = Number((visualRatio / dataRatio).toFixed(2));
          if (lieFactor > 1.05 || hasPathBars) {
            return {
              checked: true,
              truncatedBaseline: true,
              estimatedLieFactor: lieFactor,
              details: `Vertical bar baseline starts at ${baseTick.value} instead of 0 (visual ratio ${visualRatio.toFixed(2)}x vs data ratio ${dataRatio.toFixed(2)}x; Lie Factor ${lieFactor}).`,
            };
          }
        }
        if (baseTick.value > 0 && hasPathBars) {
          return {
            checked: true,
            truncatedBaseline: true,
            estimatedLieFactor: null,
            details: `Vertical bar baseline starts at ${baseTick.value} instead of 0.`,
          };
        }
      }
    }

    if (hasPathBars) {
      const details = "The bar baseline could not be checked with the available readable Y-axis tick labels.";
      findings.push({
        code: "baseline-unchecked",
        severity: "info",
        category: "lie-factor",
        message: details,
        suggestion: "Export the Y-axis with numeric tick labels rendered as SVG text.",
      });
      return {
        checked: false,
        truncatedBaseline: false,
        estimatedLieFactor: null,
        details,
      };
    }
  }

  const rectCount = bars.filter((b) => b.node.tag === "rect").length;
  return {
    checked: rectCount >= 2,
    truncatedBaseline: false,
    estimatedLieFactor: rectCount >= 2 ? 1.0 : null,
    details:
      rectCount >= 2
        ? "No baseline truncation detected on bar geometry."
        : "Not a bar chart; no baseline distortion detected.",
  };
}

interface PaintedShape {
  /** Area that contains the shape, or null when it could be anywhere. */
  box: ViewBox | null;
  /** Null when the painted color is not known. */
  fill: RgbColor | null;
}

function getPointBounds(raw: string): ViewBox | null {
  const nums = raw.match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g)?.map(Number) ?? [];
  if (nums.length < 2) return null;
  const xs = nums.filter((_, i) => i % 2 === 0);
  const ys = nums.filter((_, i) => i % 2 === 1);
  const x = xs.reduce((a, b) => Math.min(a, b));
  const y = ys.reduce((a, b) => Math.min(a, b));
  return {
    x,
    y,
    width: xs.reduce((a, b) => Math.max(a, b)) - x,
    height: ys.reduce((a, b) => Math.max(a, b)) - y,
  };
}

/** Bounds before transforms, or null for paths that would need a full path parser. */
function getShapeBounds(node: SvgNode): ViewBox | null {
  const num = (attr: string) => parseNumber(node.attrs[attr], 0);
  if (node.tag === "rect") {
    return { x: num("x"), y: num("y"), width: num("width"), height: num("height") };
  }
  if (node.tag === "circle" || node.tag === "ellipse") {
    const rx = num(node.tag === "circle" ? "r" : "rx");
    const ry = num(node.tag === "circle" ? "r" : "ry");
    return { x: num("cx") - rx, y: num("cy") - ry, width: 2 * rx, height: 2 * ry };
  }
  if (node.tag === "path") {
    const d = node.attrs["d"] ?? "";
    // The points of these commands, control points included, enclose the curve.
    return /^[MLCQZz\d\s.,eE+-]*$/.test(d) ? getPointBounds(d) : parseRectangularPath(d);
  }
  return getPointBounds(node.attrs["points"] ?? "");
}

/** Whether translations alone place the node in the audit's coordinates. */
function hasResolvedPosition(node: SvgNode, doc: SvgDocument): boolean {
  const lengths = ["x", "y", "width", "height", "cx", "cy", "r", "rx", "ry"];
  if (lengths.some((attr) => node.attrs[attr]?.trim().endsWith("%"))) return false;
  for (let cur: SvgNode | null = node; cur; cur = cur.parent) {
    if (hasUnsupportedTransform(cur, doc) || (cur.tag === "svg" && cur !== doc.root)) return false;
  }
  return true;
}

/** Returns null when the shape does not paint a fill. */
function getPaintedShape(node: SvgNode, doc: SvgDocument): PaintedShape | null {
  const fillRaw = getComputedProp(node, "fill", doc.cssRules);
  if (/^\s*(?:none|transparent)\s*$/i.test(fillRaw ?? "")) return null;
  const visibility = getComputedProp(node, "visibility", doc.cssRules);
  if (visibility === "hidden" || visibility === "collapse") return null;
  let clipped = false;
  for (let cur: SvgNode | null = node; cur; cur = cur.parent) {
    if (getComputedProp(cur, "display", doc.cssRules) === "none") return null;
    clipped ||= ["clip-path", "mask"].some(
      (prop) => (getComputedProp(cur, prop, doc.cssRules) ?? "none") !== "none"
    );
  }

  // SVG shapes without a fill property are black.
  const color = fillRaw === undefined ? BLACK : parseColor(fillRaw);
  const alpha = (color?.a ?? 1) * getEffectiveOpacity(node, doc.cssRules, "fill");
  if (alpha === 0) return null;

  const bounds = hasResolvedPosition(node, doc) ? getShapeBounds(node) : null;
  const tf = getAccumulatedTransform(node);
  return {
    box: bounds && { ...bounds, x: bounds.x + tf.tx, y: bounds.y + tf.ty },
    fill: color && node.tag === "rect" && !clipped ? { ...color, a: alpha } : null,
  };
}

/** Color behind the center of a label, given the shapes painted before it. */
function getTextBackground(
  tb: TextBox,
  shapes: PaintedShape[],
  canvas: RgbColor,
  doc: SvgDocument
): RgbColor {
  if (!hasResolvedPosition(tb.node, doc)) return canvas;
  const cx = tb.x + tb.width / 2;
  const cy = tb.y + tb.height / 2;
  let color: RgbColor | null = canvas;
  for (const { box, fill } of shapes) {
    if (box && (cx < box.x || cx > box.x + box.width || cy < box.y || cy > box.y + box.height)) {
      continue;
    }
    // Only an opaque rect hides a shape whose color or position is not known.
    if (!box || !fill) color = null;
    else if (color || fill.a === 1) color = blendOver(fill, color ?? canvas);
  }
  return color ?? canvas;
}

export function auditSvg(svgSource: string, filename = "<inline>"): AuditReport {
  const doc = parseSvg(svgSource);
  const bg = detectBackground(doc);
  const vw = doc.viewBox.width;
  const vh = doc.viewBox.height;

  const findings: AuditFinding[] = [];
  const dataColors: RgbColor[] = [];
  const textBoxes: TextBox[] = [];
  const paintedShapes: PaintedShape[] = [];

  let dataInkUnits = 0;
  let nonDataInkUnits = 0;
  let renderedElements = 0;
  let heavyGridlinesCount = 0;
  let hasBoxBorder = false;
  let hasDropShadow = false;
  let hasGradientDataFill = false;
  let hasFloatingLegend = false;
  let rotatedLabelsCount = 0;
  let pieArcPaths = 0;
  let smallFontCount = 0;
  let numericLabelsCount = 0;
  let tabularNumericLabelsCount = 0;
  let lowContrastErrors = 0;
  let lowContrastWarnings = 0;
  let minTextContrast: number | null = null;

  // Check <defs> for filters / gradients
  const definedGradients = new Map<string, RgbColor[]>();
  const definedShadowFilters = new Set<string>();

  for (const node of doc.allNodes) {
    if (node.tag === "lineargradient" || node.tag === "radialgradient") {
      if (node.attrs["id"]) {
        const stopColors: RgbColor[] = [];
        for (const child of node.children) {
          if (child.tag === "stop") {
            const sc = parseColor(child.attrs["stop-color"] ?? child.style["stop-color"]);
            if (sc) stopColors.push(sc);
          }
        }
        definedGradients.set(node.attrs["id"], stopColors);
      }
    }
    if (node.tag === "filter") {
      const hasShadowChild = node.children.some(
        (c) =>
          c.tag === "fedropshadow" ||
          c.tag === "fegaussianblur" ||
          c.tag === "feoffset"
      );
      if (hasShadowChild && node.attrs["id"]) {
        definedShadowFilters.add(node.attrs["id"]);
      }
    }
  }

  // Detect legend groups explicitly or structurally
  const legendNodes = new Set<SvgNode>();
  for (const node of doc.allNodes) {
    if (hasAncestorTag(node, NON_RENDERED_ANCESTORS)) continue;
    const desc = `${node.attrs["data-role"] ?? ""} ${node.attrs["id"] ?? ""} ${node.attrs["class"] ?? ""}`.toLowerCase();
    if (/\blegend\b/.test(desc)) {
      hasFloatingLegend = true;
      legendNodes.add(node);
    }
  }

  for (const node of doc.allNodes) {
    if (hasAncestorTag(node, NON_RENDERED_ANCESTORS)) continue;
    if (
      ![
        "rect",
        "line",
        "polyline",
        "polygon",
        "path",
        "circle",
        "ellipse",
        "text",
      ].includes(node.tag)
    ) {
      continue;
    }

    renderedElements++;
    const desc = getAncestorDescriptor(node);
    const fillRaw = getComputedProp(node, "fill", doc.cssRules);
    const strokeRaw = getComputedProp(node, "stroke", doc.cssRules);
    const strokeWidth = parseNumber(
      getComputedProp(node, "stroke-width", doc.cssRules),
      strokeRaw && strokeRaw !== "none" ? 1 : 0
    );
    const fillOp = getEffectiveOpacity(node, doc.cssRules, "fill");
    const strokeOp = getEffectiveOpacity(node, doc.cssRules, "stroke");

    const fillColor = parseColor(fillRaw);
    const strokeColor = parseColor(strokeRaw);
    const filterAttr = getComputedProp(node, "filter", doc.cssRules);

    if (filterAttr && filterAttr.startsWith("url(")) {
      hasDropShadow = true;
    }

    if (
      fillRaw &&
      fillRaw.startsWith("url(#") &&
      !/\b(background|canvas|paper)\b/.test(desc)
    ) {
      const refId = fillRaw.slice(5, -1);
      const gradColors = definedGradients.get(refId);
      if (gradColors !== undefined) {
        hasGradientDataFill = true;
        if (!/\b(legend|chrome|frame|box)\b/.test(desc)) {
          for (const gc of gradColors) dataColors.push(gc);
        }
      }
    }

    // Determine explicit role
    const explicitData = /\b(data|series|bars|lines|points|slope|direct-label|callout|sparkline|annotation)\b/.test(
      desc
    );
    const explicitChrome = /\b(legend|grid|gridline|chart-box|frame|chrome|shadow|axis|ticks|decoration|background)\b/.test(
      desc
    );

    const painted = node.tag === "text" || node.tag === "line" ? null : getPaintedShape(node, doc);
    if (painted) paintedShapes.push(painted);

    if (node.tag === "rect") {
      const w = parseNumber(node.attrs["width"], 0);
      const h = parseNumber(node.attrs["height"], 0);
      const isFullCanvas =
        (node.attrs["width"] === "100%" && node.attrs["height"] === "100%") ||
        (w >= vw * 0.9 && h >= vh * 0.9);

      if (isFullCanvas) {
        // The first one is the canvas itself.
        if (paintedShapes[0] === painted) paintedShapes.length = 0;
        // Paper canvas is not ink unless stroked or heavily tinted
        if (strokeColor && strokeWidth > 0 && strokeOp > 0.1) {
          nonDataInkUnits += (2 * (w + h) * strokeWidth * strokeOp) / 20;
        }
        if (fillColor) {
          const lum = relativeLuminance(blendOver({ ...fillColor, a: fillColor.a * fillOp }, WHITE));
          if (lum < 0.88) {
            nonDataInkUnits += 40;
          }
        }
        continue;
      }

      const isPlotFrame = w >= vw * 0.45 && h >= vh * 0.35;
      if (isPlotFrame) {
        if (strokeColor && strokeWidth > 0 && strokeOp > 0.15) {
          const c = contrastRatio({ ...strokeColor, a: strokeColor.a * strokeOp }, bg);
          if (c >= 1.2) {
            hasBoxBorder = true;
          }
          nonDataInkUnits += (2 * (w + h) * strokeWidth * strokeOp) / 14;
        }
        if (fillColor) {
          const c = contrastRatio({ ...fillColor, a: fillColor.a * fillOp }, bg);
          if (c >= 1.06) {
            nonDataInkUnits += Math.sqrt(w * h) * 0.6;
          }
        }
        continue;
      }

      const inkWeight =
        Math.sqrt(Math.max(1, w * h)) * Math.max(0.2, fillOp) +
        (strokeColor && strokeWidth > 0
          ? (2 * (w + h) * strokeWidth * strokeOp) / 25
          : 0);

      if (explicitChrome && !explicitData) {
        nonDataInkUnits += inkWeight;
      } else {
        dataInkUnits += inkWeight;
        if (fillColor) dataColors.push(fillColor);
      }
      continue;
    }

    if (node.tag === "line") {
      const x1 = parseNumber(node.attrs["x1"], 0);
      const y1 = parseNumber(node.attrs["y1"], 0);
      const x2 = parseNumber(node.attrs["x2"], 0);
      const y2 = parseNumber(node.attrs["y2"], 0);
      const len = Math.hypot(x2 - x1, y2 - y1);
      const isHorizontal = Math.abs(y2 - y1) < 1.5;
      const isVertical = Math.abs(x2 - x1) < 1.5;
      const isAxisOrGrid =
        explicitChrome ||
        ((isHorizontal || isVertical) && !explicitData && len >= Math.min(vw, vh) * 0.25);

      const contrastFactor = strokeColor
        ? Math.min(2.5, Math.max(0.25, contrastRatio({ ...strokeColor, a: strokeColor.a * strokeOp }, bg) - 1))
        : 0.5;
      const inkWeight = (len * Math.max(0.5, strokeWidth) * strokeOp * contrastFactor) / 12;

      if (isAxisOrGrid && !explicitData) {
        nonDataInkUnits += inkWeight;
        if (
          (isHorizontal || isVertical) &&
          len >= Math.min(vw, vh) * 0.25 &&
          strokeColor
        ) {
          const lineContrast = contrastRatio(
            { ...strokeColor, a: strokeColor.a * strokeOp },
            bg
          );
          // Distinguish heavy gridlines from subtle Tufte hairlines / thin axis baselines
          const isGridLike =
            /grid/.test(desc) ||
            (strokeWidth >= 1 && lineContrast >= 1.28);
          if (isGridLike && !/axis-baseline|spine|range-frame/.test(desc)) {
            heavyGridlinesCount++;
          }
        }
      } else {
        dataInkUnits += Math.max(4, inkWeight * 1.4);
        if (strokeColor) dataColors.push(strokeColor);
      }
      continue;
    }

    if (node.tag === "polyline" || node.tag === "polygon") {
      const len = approximatePolylineLength(node.attrs["points"] ?? "");
      const inkWeight = (len * Math.max(1, strokeWidth) * Math.max(fillOp, strokeOp)) / 8;
      if (explicitChrome && !explicitData) {
        nonDataInkUnits += inkWeight;
      } else {
        dataInkUnits += Math.max(8, inkWeight);
        if (strokeColor) dataColors.push(strokeColor);
        if (fillColor) dataColors.push(fillColor);
      }
      continue;
    }

    if (node.tag === "path") {
      const d = node.attrs["d"] ?? "";
      const len = approximatePathLength(d);
      // Detect pie/donut slice paths: arc command A/a combined with M and Z/L
      if (/[Aa]\s*\d/.test(d) && /[Zz]/.test(d) && /[Ll]/.test(d)) {
        pieArcPaths++;
      }
      const inkWeight = (len * Math.max(1, strokeWidth) * Math.max(fillOp, strokeOp)) / 8;
      if (explicitChrome && !explicitData) {
        nonDataInkUnits += inkWeight;
      } else {
        dataInkUnits += Math.max(8, inkWeight);
        if (strokeColor) dataColors.push(strokeColor);
        if (fillColor) dataColors.push(fillColor);
      }
      continue;
    }

    if (node.tag === "circle" || node.tag === "ellipse") {
      const r = parseNumber(node.attrs["r"] ?? node.attrs["rx"], 3);
      const inkWeight = Math.max(3, r * 2.5);
      if (explicitChrome && !explicitData) {
        nonDataInkUnits += inkWeight;
      } else {
        dataInkUnits += inkWeight;
        if (fillColor) dataColors.push(fillColor);
        if (strokeColor) dataColors.push(strokeColor);
      }
      continue;
    }

    if (node.tag === "text") {
      const tb = getTextBox(node, doc);
      if (!tb) continue;
      textBoxes.push(tb);

      const inkWeight = Math.max(3, (tb.text.length * tb.fontSize) / 16);
      if (/\b(legend|watermark|chrome)\b/.test(desc)) {
        nonDataInkUnits += inkWeight * 1.3;
      } else if (/\b(axis|tick)\b/.test(desc)) {
        nonDataInkUnits += inkWeight * 0.35;
        dataInkUnits += inkWeight * 0.65;
      } else {
        dataInkUnits += inkWeight;
      }

      if (tb.rotated) {
        rotatedLabelsCount++;
      }

      if (tb.fontSize < 10) {
        smallFontCount++;
      }

      if (isNumericLookingText(tb.text)) {
        numericLabelsCount++;
        const fvn = (
          getComputedProp(node, "font-variant-numeric", doc.cssRules) ?? ""
        ).toLowerCase();
        const ff = (
          getComputedProp(node, "font-family", doc.cssRules) ?? ""
        ).toLowerCase();
        if (fvn.includes("tabular-nums") || /mono|consolas|menlo|courier/.test(ff)) {
          tabularNumericLabelsCount++;
        }
      }

      // Contrast check for text against the bar or canvas behind it
      const effectiveFill = fillColor ?? { r: 0, g: 0, b: 0, a: 1 };
      const textBg = getTextBackground(tb, paintedShapes, bg, doc);
      const cr = contrastRatio({ ...effectiveFill, a: effectiveFill.a * fillOp }, textBg);
      if (minTextContrast === null || cr < minTextContrast) {
        minTextContrast = Number(cr.toFixed(2));
      }
      const isLarge = tb.fontSize >= 18;
      if (cr < 3.0) {
        lowContrastErrors++;
      } else if (!isLarge && cr < 4.5) {
        lowContrastWarnings++;
      }
    }
  }

  // Also flag shadow filters if defined even if applied via style
  if (definedShadowFilters.size > 0 && !hasDropShadow) {
    hasDropShadow = true;
  }

  // Text overlap check
  let textOverlapPairs = 0;
  for (let i = 0; i < textBoxes.length; i++) {
    for (let j = i + 1; j < textBoxes.length; j++) {
      const a = textBoxes[i];
      const b = textBoxes[j];
      if (a.rotated || b.rotated) continue;
      const ox = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      if (ox > 4 && oy > 3) {
        const overlapArea = ox * oy;
        const minArea = Math.min(a.width * a.height, b.width * b.height);
        if (overlapArea / Math.max(1, minArea) > 0.2) {
          textOverlapPairs++;
        }
      }
    }
  }

  // Lie Factor check
  const lieFactor = detectLieFactor(doc, textBoxes, findings);
  if (lieFactor.truncatedBaseline) {
    findings.push({
      code: "truncated-baseline",
      severity: "error",
      category: "lie-factor",
      message: lieFactor.details,
      suggestion:
        "Start bar charts at zero so bar length is proportional to value, or switch to a slopegraph/dot plot when showing small changes.",
    });
  }

  // Chartjunk findings
  if (hasBoxBorder) {
    findings.push({
      code: "box-border",
      severity: "warn",
      category: "chartjunk",
      message: "Plot area is enclosed in a 4-sided box border.",
      suggestion:
        "Remove the enclosing box; use open whitespace or a minimal range-frame axis instead.",
    });
  }

  if (heavyGridlinesCount >= 3) {
    findings.push({
      code: "heavy-gridlines",
      severity: "warn",
      category: "chartjunk",
      message: `Detected ${heavyGridlinesCount} heavy gridlines competing with data ink.`,
      suggestion:
        "Remove unnecessary gridlines or mute them to hairline rules (<= 0.75px, low-contrast warm gray).",
    });
  }

  if (hasDropShadow) {
    findings.push({
      code: "drop-shadow",
      severity: "error",
      category: "chartjunk",
      message: "Drop shadow or blur filter detected on chart elements.",
      suggestion: "Remove SVG drop-shadow/blur filters; they add non-data ink and fake depth.",
    });
  }

  if (hasGradientDataFill) {
    findings.push({
      code: "gradient-fill",
      severity: "warn",
      category: "chartjunk",
      message: "Gradient fill detected on data geometry.",
      suggestion: "Replace glossy/3D gradients with flat, muted fills and one semantic accent.",
    });
  }

  if (hasFloatingLegend) {
    findings.push({
      code: "floating-legend",
      severity: "warn",
      category: "chartjunk",
      message: "Floating legend box forces eye-ping-pong between key and data.",
      suggestion:
        "Replace the legend box with direct labels positioned at the end of lines, bars, or panels.",
    });
  }

  if (rotatedLabelsCount >= 2) {
    findings.push({
      code: "rotated-text",
      severity: "warn",
      category: "typography",
      message: `Found ${rotatedLabelsCount} rotated text labels.`,
      suggestion:
        "Keep labels horizontal; use horizontal bars, concise labels, or small multiples instead of tilted text.",
    });
  }

  const saturatedHues = countDistinctSaturatedHues(dataColors);
  if (saturatedHues > 3) {
    findings.push({
      code: "rainbow-palette",
      severity: "warn",
      category: "chartjunk",
      message: `Detected ${saturatedHues} distinct saturated hues (> 3). Rainbow palettes obscure hierarchy.`,
      suggestion:
        "Use muted neutral ink for context series and reserve 1–2 restrained semantic accents for the focal story.",
    });
  }

  if (pieArcPaths >= 2) {
    findings.push({
      code: "pie-or-donut",
      severity: "warn",
      category: "chartjunk",
      message: `Detected ${pieArcPaths} circular arc slices (pie/donut chart).`,
      suggestion:
        "Replace pie/donut slices with a sorted horizontal dot plot, direct-labeled bar chart, or small multiples.",
    });
  }

  // Typography findings
  if (smallFontCount > 0) {
    findings.push({
      code: "small-font",
      severity: "warn",
      category: "typography",
      message: `Found ${smallFontCount} text element(s) smaller than 10px.`,
      suggestion: "Keep chart labels at >= 10px (ideally 11–13px) for comfortable legibility.",
    });
  }

  if (numericLabelsCount >= 4 && tabularNumericLabelsCount === 0) {
    findings.push({
      code: "missing-tabular-nums",
      severity: "info",
      category: "typography",
      message: `Found ${numericLabelsCount} numeric labels without tabular-nums alignment.`,
      suggestion:
        "Set font-variant-numeric: tabular-nums on numeric axes and data values so digits align vertically.",
    });
  }

  if (textOverlapPairs > 0) {
    findings.push({
      code: "text-overlap",
      severity: "error",
      category: "typography",
      message: `Detected ${textOverlapPairs} overlapping text label pair(s).`,
      suggestion:
        "Increase vertical spacing, stagger direct end-labels, or split crowded series into small multiples.",
    });
  }

  // Contrast findings
  if (lowContrastErrors > 0) {
    findings.push({
      code: "low-contrast",
      severity: "error",
      category: "contrast",
      message: `Found ${lowContrastErrors} text element(s) below 3.0:1 contrast (min ${minTextContrast}:1).`,
      suggestion:
        "Increase the contrast between text and the bar or canvas behind it so body/label text achieves at least 4.5:1 WCAG contrast.",
    });
  } else if (lowContrastWarnings > 0) {
    findings.push({
      code: "low-contrast",
      severity: "warn",
      category: "contrast",
      message: `Found ${lowContrastWarnings} small text element(s) below 4.5:1 WCAG AA contrast (min ${minTextContrast}:1).`,
      suggestion:
        "Use darker neutral ink (e.g. #57534E or #1C1917 on #FCFBF8) for small labels.",
    });
  }

  // Data-Ink Ratio
  const totalInk = dataInkUnits + nonDataInkUnits;
  const dataInkRatio =
    totalInk > 0 ? Number(((dataInkUnits / totalInk) * 100).toFixed(1)) : 0;

  if (dataInkRatio < 60) {
    findings.push({
      code: "low-data-ink-ratio",
      severity: "warn",
      category: "data-ink",
      message: `Estimated Data-Ink Ratio is ${dataInkRatio}% (below 60% target).`,
      suggestion:
        "Erase non-data ink: remove borders, heavy grids, legends, and redundant tick chrome.",
    });
  }

  // Compute score (0-100)
  const errors = findings.filter((f) => f.severity === "error").length;
  const warnings = findings.filter((f) => f.severity === "warn").length;
  const info = findings.filter((f) => f.severity === "info").length;

  let score = 100;
  if (dataInkRatio < 75) {
    score -= Math.min(35, Math.round((75 - dataInkRatio) * 0.6));
  }
  for (const f of findings) {
    if (f.code === "truncated-baseline") score -= 22;
    else if (f.severity === "error") score -= 12;
    else if (f.severity === "warn") score -= 6;
    else score -= 1;
  }
  score = Math.max(0, Math.min(100, score));

  const grade: AuditReport["grade"] =
    score >= 90
      ? "A"
      : score >= 80
        ? "B"
        : score >= 65
          ? "C"
          : score >= 50
            ? "D"
            : "F";

  return {
    file: filename,
    score,
    grade,
    passed: errors === 0 && score >= 75,
    dataInkRatio,
    dataInkUnits: Number(dataInkUnits.toFixed(1)),
    nonDataInkUnits: Number(nonDataInkUnits.toFixed(1)),
    lieFactor,
    counts: { errors, warnings, info },
    stats: {
      elements: renderedElements,
      textElements: textBoxes.length,
      saturatedHues,
      minTextContrast,
      viewBox: `${doc.viewBox.x} ${doc.viewBox.y} ${doc.viewBox.width} ${doc.viewBox.height}`,
    },
    findings,
  };
}
