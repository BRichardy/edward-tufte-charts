export interface SvgNode {
  tag: string;
  attrs: Record<string, string>;
  style: Record<string, string>;
  text: string;
  children: SvgNode[];
  parent: SvgNode | null;
  depth: number;
}

export interface ViewBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SvgDocument {
  root: SvgNode;
  width: number;
  height: number;
  viewBox: ViewBox;
  cssRules: Record<string, Record<string, string>>;
  allNodes: SvgNode[];
}

/** SVG's matrix(a b c d e f): x' = ax + cy + e, y' = bx + dy + f. */
export interface Matrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export interface TransformInfo {
  matrix: Matrix;
  tx: number;
  ty: number;
  rotateDeg: number;
}

const INHERITABLE_PROPS = new Set([
  "visibility",
  "fill",
  "stroke",
  "stroke-width",
  "opacity",
  "fill-opacity",
  "stroke-opacity",
  "font-size",
  "font-family",
  "font-weight",
  "font-variant-numeric",
  "text-anchor",
  "letter-spacing",
]);

export function decodeEntities(input: string): string {
  return input
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, dec: string) =>
      String.fromCodePoint(parseInt(dec, 10))
    )
    .replace(/&amp;/g, "&");
}

export function parseStyleString(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const decl of raw.split(";")) {
    const idx = decl.indexOf(":");
    if (idx === -1) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim();
    if (prop && val) {
      out[prop] = val;
    }
  }
  return out;
}

export function parseCssBlock(css: string): Record<string, Record<string, string>> {
  const rules: Record<string, Record<string, string>> = {};
  addCssBlock(css, rules, createCascade(rules));
  return rules;
}

function addCssBlock(
  css: string,
  rules: Record<string, Record<string, string>>,
  cascade: CssCascade
): void {
  const cleaned = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = ruleRe.exec(cleaned)) !== null) {
    const selectorList = match[1].trim();
    const body = parseStyleString(match[2]);
    for (const sel of selectorList.split(",")) {
      const s = sel.trim();
      if (!s) continue;
      rules[s] = { ...(rules[s] ?? {}), ...body };
      recordDeclarations(cascade, s, body);
    }
  }
}

export function parseNumber(raw: string | undefined, fallback = 0): number {
  if (raw === undefined || raw === "") return fallback;
  const cleaned = raw.trim().replace(/(px|pt|em|rem|%)$/i, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
}

export function parseRectangularPath(d: string): ViewBox | null {
  // Match numbers before single characters so scientific notation and packed signs work.
  const tokens = d.match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?|[^\s,]/g) ?? [];
  const move = tokens[0];
  if ((move !== "M" && move !== "m") || !/^[Zz]$/.test(tokens.at(-1) ?? "")) {
    return null;
  }

  const points: { x: number; y: number }[] = [];
  let x = 0;
  let y = 0;
  let command = move;
  let i = 1;
  while (i < tokens.length - 1) {
    const upper = command.toUpperCase();
    const relative = command !== upper;
    if (upper !== "V") {
      const nextX = Number(tokens[i++]);
      x = relative ? x + nextX : nextX;
    }
    if (upper !== "H") {
      const nextY = Number(tokens[i++]);
      y = relative ? y + nextY : nextY;
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    points.push({ x, y });
    if (points.length > 5) return null;

    if (i === tokens.length - 1) break;
    if (/^[LlHhVv]$/.test(tokens[i])) command = tokens[i++];
    else if (upper === "M") command = relative ? "l" : "L";
    if (i === tokens.length - 1) return null;
  }

  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return null;
  const same = (a: number, b: number) => Math.abs(a - b) <= 1e-7;
  if (same(first.x, last.x) && same(first.y, last.y)) points.pop();
  if (points.length !== 4) return null;

  // A non-degenerate rectangle has four alternating horizontal and vertical sides.
  const sides = points.map((p, index) => {
    const next = points[(index + 1) % 4];
    const sameX = same(p.x, next.x);
    const sameY = same(p.y, next.y);
    return sameX === sameY ? null : sameX ? "vertical" : "horizontal";
  });
  if (!sides.every((side, index) => side && side !== sides[(index + 1) % 4])) {
    return null;
  }

  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { x: left, y: top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

function parseAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(attrSource)) !== null) {
    const key = m[1].toLowerCase();
    const val = decodeEntities(m[2] ?? m[3] ?? "");
    attrs[key] = val;
  }
  return attrs;
}

export function parseSvg(source: string): SvgDocument {
  // Strip XML declaration, DOCTYPE, comments, and CDATA wrappers
  const cleaned = source
    .replace(/<\?[\s\S]*?\?>/g, "")
    .replace(/<!DOCTYPE[\s\S]*?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");

  const tokenRe = /<\s*(\/)?\s*([a-zA-Z_][a-zA-Z0-9_.:-]*)([^>]*?)(\/)?\s*>|([^<]+)/g;

  let root: SvgNode | null = null;
  const stack: SvgNode[] = [];
  const allNodes: SvgNode[] = [];
  const cssRules: Record<string, Record<string, string>> = {};
  const cascade = createCascade(cssRules);

  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(cleaned)) !== null) {
    const [, isClosing, rawTag, rawAttrs, isSelfClosing, textChunk] = match;

    if (textChunk !== undefined) {
      const current = stack[stack.length - 1];
      if (current) {
        current.text += decodeEntities(textChunk);
      }
      continue;
    }

    const tag = rawTag.toLowerCase();

    if (isClosing) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === tag) {
          const popped = stack[i];
          if (popped.tag === "style" && popped.text.trim()) {
            addCssBlock(popped.text, cssRules, cascade);
          }
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const attrs = parseAttributes(rawAttrs ?? "");
    const style = parseStyleString(attrs["style"]);
    const parent = stack[stack.length - 1] ?? null;

    const node: SvgNode = {
      tag,
      attrs,
      style,
      text: "",
      children: [],
      parent,
      depth: stack.length,
    };

    if (parent) {
      parent.children.push(node);
    } else if (tag === "svg" || !root) {
      root = node;
    }

    allNodes.push(node);

    if (!isSelfClosing) {
      stack.push(node);
    }
  }

  if (!root) {
    throw new Error("Invalid SVG: no root <svg> element found.");
  }

  // Prefer the actual <svg> node if wrapper existed
  const svgRoot =
    root.tag === "svg"
      ? root
      : allNodes.find((n) => n.tag === "svg") ?? root;

  const vbRaw = svgRoot.attrs["viewbox"];
  let viewBox: ViewBox;
  let width = parseNumber(svgRoot.attrs["width"], 0);
  let height = parseNumber(svgRoot.attrs["height"], 0);

  if (vbRaw) {
    const parts = vbRaw
      .trim()
      .split(/[\s,]+/)
      .map(Number)
      .filter((n) => Number.isFinite(n));
    if (parts.length === 4) {
      viewBox = { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
      if (!width) width = viewBox.width;
      if (!height) height = viewBox.height;
    } else {
      width = width || 680;
      height = height || 400;
      viewBox = { x: 0, y: 0, width, height };
    }
  } else {
    width = width || 680;
    height = height || 400;
    viewBox = { x: 0, y: 0, width, height };
  }

  return {
    root: svgRoot,
    width,
    height,
    viewBox,
    cssRules,
    allNodes,
  };
}

function getSimpleStyleSelector(
  node: SvgNode,
  key: string,
  cssRules: Record<string, Record<string, string>>
): string | undefined {
  const id = node.attrs["id"];
  if (id && cssRules[`#${id}`]?.[key] !== undefined) {
    return `#${id}`;
  }

  const classAttr = node.attrs["class"];
  if (classAttr) {
    for (const cls of classAttr.trim().split(/\s+/)) {
      if (cssRules[`.${cls}`]?.[key] !== undefined) {
        return `.${cls}`;
      }
      if (cssRules[`${node.tag}.${cls}`]?.[key] !== undefined) {
        return `${node.tag}.${cls}`;
      }
    }
  }

  return cssRules[node.tag]?.[key] === undefined ? undefined : node.tag;
}

interface SelectorPart {
  tag: string | undefined;
  id: string | undefined;
  className: string | undefined;
  directChild: boolean;
}

type Specificity = [ids: number, classes: number, tags: number];

interface SelectorChain {
  parts: SelectorPart[];
  specificity: Specificity;
  order: number;
}

interface CssCascade {
  nextOrder: number;
  declarationOrder: Map<string, Map<string, number>>;
  chainsByProperty: Map<string, Map<string, SelectorChain>>;
}

// Keep the public selector-to-declaration map while retaining per-property source order.
const cssCascades = new WeakMap<Record<string, Record<string, string>>, CssCascade>();

function createCascade(rules: Record<string, Record<string, string>>): CssCascade {
  const cascade: CssCascade = { nextOrder: 0, declarationOrder: new Map(), chainsByProperty: new Map() };
  cssCascades.set(rules, cascade);
  return cascade;
}

function recordDeclarations(
  cascade: CssCascade,
  selector: string,
  declarations: Record<string, string>
): void {
  const order = cascade.nextOrder++;
  const orders = cascade.declarationOrder.get(selector) ?? new Map<string, number>();
  cascade.declarationOrder.set(selector, orders);
  const parts = parseSelectorChain(selector);
  const specificity: Specificity = [0, 0, 0];
  if (parts) {
    for (const { tag, id, className } of parts) {
      if (id) specificity[0]++;
      if (className) specificity[1]++;
      if (tag) specificity[2]++;
    }
  }
  for (const property of Object.keys(declarations)) {
    orders.set(property, order);
    if (!parts) continue;
    const matching = cascade.chainsByProperty.get(property) ?? new Map<string, SelectorChain>();
    matching.set(selector, { parts, specificity, order });
    cascade.chainsByProperty.set(property, matching);
  }
}

function parseSelectorChain(selector: string): SelectorPart[] | undefined {
  if (!/[\s>]/.test(selector)) return undefined;
  const tokens = selector.replace(/\s*>\s*/g, " > ").trim().split(/\s+/);
  const parts: SelectorPart[] = [];
  let directChild = false;
  for (const token of tokens) {
    if (token === ">" && parts.length && !directChild) {
      directChild = true;
      continue;
    }
    const compound = /^(?:([a-zA-Z_][\w-]*)|#([\w-]+))?(?:\.([\w-]+))?$/.exec(token);
    if (!compound || !token) return undefined;
    const [, tag, id, className] = compound;
    parts.push({ tag, id, className, directChild });
    directChild = false;
  }
  return parts.length > 1 && !directChild ? parts : undefined;
}

function matchesSelectorChain(node: SvgNode, parts: SelectorPart[]): boolean {
  const lineage: SvgNode[] = [];
  for (let current: SvgNode | null = node; current; current = current.parent) {
    lineage.push(current);
  }
  const matchesParent = parts.map(() => false);
  const matchesAncestor = parts.map(() => false);
  for (const element of lineage.reverse()) {
    const classes = element.attrs["class"]?.trim().split(/\s+/) ?? [];
    // Read earlier positions before overwriting them with this element's matches.
    for (let i = parts.length - 1; i >= 0; i--) {
      const { tag, id, className, directChild } = parts[i];
      const prefixMatches = i === 0 || (directChild ? matchesParent[i - 1] : matchesAncestor[i - 1]);
      matchesParent[i] = prefixMatches &&
        (!tag || element.tag === tag) &&
        (!id || element.attrs["id"] === id) &&
        (!className || classes.includes(className));
      matchesAncestor[i] ||= matchesParent[i];
    }
  }
  return matchesParent[parts.length - 1];
}

function getOwnStyleProp(
  node: SvgNode,
  prop: string,
  cssRules: Record<string, Record<string, string>>
): string | undefined {
  const key = prop.toLowerCase();
  if (node.style[key] !== undefined) return node.style[key];
  if (node.attrs[key] !== undefined) return node.attrs[key];

  const simpleSelector = getSimpleStyleSelector(node, key, cssRules);
  const simpleValue = simpleSelector === undefined ? undefined : cssRules[simpleSelector][key];
  let cascade = cssCascades.get(cssRules);
  if (!cascade) {
    // A caller can provide a plain rule map instead of a parsed stylesheet.
    cascade = { nextOrder: 0, declarationOrder: new Map(), chainsByProperty: new Map() };
    for (const [selector, declarations] of Object.entries(cssRules)) {
      recordDeclarations(cascade, selector, declarations);
    }
  }
  const chains = cascade.chainsByProperty.get(key);
  if (!chains) return simpleValue;

  let winner = simpleSelector;
  let best: Specificity = [-1, -1, -1];
  let bestOrder = -1;
  if (simpleSelector !== undefined) {
    if (simpleSelector.startsWith("#")) best = [1, 0, 0];
    else if (simpleSelector.startsWith(".")) best = [0, 1, 0];
    else if (simpleSelector === node.tag) best = [0, 0, 1];
    else best = [0, 1, 1];
    bestOrder = cascade.declarationOrder.get(simpleSelector)?.get(key) ?? -1;
  }
  for (const [selector, chain] of chains) {
    const { parts, specificity, order } = chain;
    const comparison = specificity[0] - best[0] ||
      specificity[1] - best[1] ||
      specificity[2] - best[2] ||
      order - bestOrder;
    if (comparison > 0 && cssRules[selector]?.[key] !== undefined && matchesSelectorChain(node, parts)) {
      winner = selector;
      best = specificity;
      bestOrder = order;
    }
  }
  return winner === undefined ? undefined : cssRules[winner][key];
}

export function getComputedProp(
  node: SvgNode,
  prop: string,
  cssRules: Record<string, Record<string, string>>
): string | undefined {
  const key = prop.toLowerCase();
  const own = getOwnStyleProp(node, key, cssRules);
  if (own !== undefined && own !== "inherit") return own;
  if (!INHERITABLE_PROPS.has(key)) return undefined;

  let cur = node.parent;
  while (cur) {
    const val = getOwnStyleProp(cur, key, cssRules);
    if (val !== undefined && val !== "inherit") return val;
    cur = cur.parent;
  }
  return undefined;
}

export function getEffectiveOpacity(
  node: SvgNode,
  cssRules: Record<string, Record<string, string>>,
  kind: "fill" | "stroke" | "both" = "both"
): number {
  let op = 1;
  let cur: SvgNode | null = node;
  while (cur) {
    const ownOp = getOwnStyleProp(cur, "opacity", cssRules);
    if (ownOp !== undefined) {
      const n = Number(ownOp);
      if (Number.isFinite(n)) op *= Math.max(0, Math.min(1, n));
    }
    cur = cur.parent;
  }

  if (kind === "fill" || kind === "both") {
    const fo = getComputedProp(node, "fill-opacity", cssRules);
    if (fo !== undefined) {
      const n = Number(fo);
      if (Number.isFinite(n)) op *= Math.max(0, Math.min(1, n));
    }
  }
  if (kind === "stroke" || kind === "both") {
    const so = getComputedProp(node, "stroke-opacity", cssRules);
    if (so !== undefined) {
      const n = Number(so);
      if (Number.isFinite(n)) op *= Math.max(0, Math.min(1, n));
    }
  }

  return op;
}

const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const TRANSFORM_FUNCTION = /(matrix|translate|scale|rotate|skewx|skewy)\s*\(([^)]*)\)/gi;
const SVG_NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;

function multiply(outer: Matrix, inner: Matrix): Matrix {
  return {
    a: outer.a * inner.a + outer.c * inner.b,
    b: outer.b * inner.a + outer.d * inner.b,
    c: outer.a * inner.c + outer.c * inner.d,
    d: outer.b * inner.c + outer.d * inner.d,
    e: outer.a * inner.e + outer.c * inner.f + outer.e,
    f: outer.b * inner.e + outer.d * inner.f + outer.f,
  };
}

export function applyMatrix(m: Matrix, x: number, y: number): { x: number; y: number } {
  return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f };
}

const radians = (degrees: number): number => (degrees * Math.PI) / 180;

function translation(x: number, y: number): Matrix {
  return { ...IDENTITY, e: x, f: y };
}

function functionMatrix(name: string, args: number[]): Matrix {
  const [first, second, third] = args;
  if (name === "matrix" && args.length === 6) {
    const [a, b, c, d, e, f] = args;
    return { a, b, c, d, e, f };
  }
  if (first === undefined) return IDENTITY;
  if (name === "translate") return translation(first, second ?? 0);
  if (name === "scale") return { ...IDENTITY, a: first, d: second ?? first };
  if (name === "skewx") return { ...IDENTITY, c: Math.tan(radians(first)) };
  if (name === "skewy") return { ...IDENTITY, b: Math.tan(radians(first)) };
  if (name !== "rotate") return IDENTITY;
  const cos = Math.cos(radians(first));
  const sin = Math.sin(radians(first));
  const turn = { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 };
  if (third === undefined) return turn;
  return multiply(multiply(translation(second, third), turn), translation(-second, -third));
}

function describeMatrix(matrix: Matrix): TransformInfo {
  const rotateDeg = (Math.atan2(matrix.b, matrix.a) * 180) / Math.PI;
  return { matrix, tx: matrix.e, ty: matrix.f, rotateDeg };
}

export function parseTransform(raw: string | undefined): TransformInfo {
  let matrix = IDENTITY;
  for (const [, name, list] of (raw ?? "").matchAll(TRANSFORM_FUNCTION)) {
    const args = (list.match(SVG_NUMBER) ?? []).map(Number);
    matrix = multiply(matrix, functionMatrix(name.toLowerCase(), args));
  }
  return describeMatrix(matrix);
}

export function getAccumulatedTransform(node: SvgNode): TransformInfo {
  let matrix = IDENTITY;
  for (let cur: SvgNode | null = node; cur; cur = cur.parent) {
    matrix = multiply(parseTransform(cur.attrs["transform"]).matrix, matrix);
  }
  return describeMatrix(matrix);
}

export function getTextContent(node: SvgNode): string {
  let out = node.text;
  for (const child of node.children) {
    out += getTextContent(child);
  }
  return out.replace(/\s+/g, " ").trim();
}

export function hasAncestorTag(node: SvgNode, tags: Set<string>): boolean {
  let cur = node.parent;
  while (cur) {
    if (tags.has(cur.tag)) return true;
    cur = cur.parent;
  }
  return false;
}

export function getAncestorDescriptor(node: SvgNode): string {
  const parts: string[] = [];
  let cur: SvgNode | null = node;
  while (cur) {
    if (cur.attrs["data-role"]) parts.push(cur.attrs["data-role"]);
    if (cur.attrs["id"]) parts.push(cur.attrs["id"]);
    if (cur.attrs["class"]) parts.push(cur.attrs["class"]);
    cur = cur.parent;
  }
  return parts.join(" ").toLowerCase();
}
