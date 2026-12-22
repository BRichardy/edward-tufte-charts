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

export interface TransformInfo {
  tx: number;
  ty: number;
  rotateDeg: number;
}

const INHERITABLE_PROPS = new Set([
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
    }
  }
  return rules;
}

export function parseNumber(raw: string | undefined, fallback = 0): number {
  if (raw === undefined || raw === "") return fallback;
  const cleaned = raw.trim().replace(/(px|pt|em|rem|%)$/i, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : fallback;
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
            const parsed = parseCssBlock(popped.text);
            for (const [sel, props] of Object.entries(parsed)) {
              cssRules[sel] = { ...(cssRules[sel] ?? {}), ...props };
            }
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

function getOwnStyleProp(
  node: SvgNode,
  prop: string,
  cssRules: Record<string, Record<string, string>>
): string | undefined {
  const key = prop.toLowerCase();
  if (node.style[key] !== undefined) return node.style[key];
  if (node.attrs[key] !== undefined) return node.attrs[key];

  // Check #id, .class, and tag CSS rules
  const id = node.attrs["id"];
  if (id && cssRules[`#${id}`]?.[key] !== undefined) {
    return cssRules[`#${id}`][key];
  }

  const classAttr = node.attrs["class"];
  if (classAttr) {
    for (const cls of classAttr.trim().split(/\s+/)) {
      if (cssRules[`.${cls}`]?.[key] !== undefined) {
        return cssRules[`.${cls}`][key];
      }
      if (cssRules[`${node.tag}.${cls}`]?.[key] !== undefined) {
        return cssRules[`${node.tag}.${cls}`][key];
      }
    }
  }

  if (cssRules[node.tag]?.[key] !== undefined) {
    return cssRules[node.tag][key];
  }

  return undefined;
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

export function parseTransform(raw: string | undefined): TransformInfo {
  const info: TransformInfo = { tx: 0, ty: 0, rotateDeg: 0 };
  if (!raw) return info;

  const translateRe = /translate\(\s*([-+]?\d*\.?\d+)(?:[\s,]+([-+]?\d*\.?\d+))?\s*\)/gi;
  let m: RegExpExecArray | null;
  while ((m = translateRe.exec(raw)) !== null) {
    info.tx += Number(m[1]) || 0;
    info.ty += Number(m[2]) || 0;
  }

  const rotateRe = /rotate\(\s*([-+]?\d*\.?\d+)/gi;
  while ((m = rotateRe.exec(raw)) !== null) {
    info.rotateDeg += Number(m[1]) || 0;
  }

  return info;
}

export function getAccumulatedTransform(node: SvgNode): TransformInfo {
  let tx = 0;
  let ty = 0;
  let rotateDeg = 0;
  let cur: SvgNode | null = node;
  while (cur) {
    const t = parseTransform(cur.attrs["transform"]);
    tx += t.tx;
    ty += t.ty;
    rotateDeg += t.rotateDeg;
    cur = cur.parent;
  }
  return { tx, ty, rotateDeg };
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
