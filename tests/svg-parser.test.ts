import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decodeEntities,
  getAccumulatedTransform,
  getComputedProp,
  getTextContent,
  parseSvg,
} from "../skills/edward-tufte-charts/scripts/lib/svg-parser.ts";

describe("svg-parser", () => {
  it("parses viewBox, elements, attributes, and nested text", () => {
    const doc = parseSvg(`<?xml version="1.0"?>
      <!-- comment -->
      <svg viewBox="0 0 600 300" xmlns="http://www.w3.org/2000/svg">
        <style>.lbl { font-size: 13px; fill: #1C1917; }</style>
        <g transform="translate(40, 20)">
          <text x="10" y="15" class="lbl">Hello &amp; World</text>
        </g>
      </svg>`);

    assert.equal(doc.viewBox.width, 600);
    assert.equal(doc.viewBox.height, 300);

    const textNode = doc.allNodes.find((n) => n.tag === "text");
    assert.ok(textNode);
    assert.equal(getTextContent(textNode), "Hello & World");
    assert.equal(getComputedProp(textNode, "font-size", doc.cssRules), "13px");
    assert.equal(getComputedProp(textNode, "fill", doc.cssRules), "#1C1917");

    const tf = getAccumulatedTransform(textNode);
    assert.equal(tf.tx, 40);
    assert.equal(tf.ty, 20);
    assert.equal(tf.rotateDeg, 0);
  });

  it("inherits properties from parent groups", () => {
    const doc = parseSvg(`
      <svg viewBox="0 0 200 100">
        <g fill="#57534E" font-size="11">
          <text x="5" y="15">Inherited</text>
        </g>
      </svg>`);
    const textNode = doc.allNodes.find((n) => n.tag === "text");
    assert.ok(textNode);
    assert.equal(getComputedProp(textNode, "fill", doc.cssRules), "#57534E");
    assert.equal(getComputedProp(textNode, "font-size", doc.cssRules), "11");
  });

  it("matches descendants across nested groups and children only across one level", () => {
    const doc = parseSvg(`
      <svg>
        <style>
          text { fill: #111; }
          g.axis
            text { fill: #ddd; }
          g.axis>text { font-size: 7px; }
        </style>
        <g class="layer axis">
          <text>Direct</text>
          <g><text>Nested</text></g>
        </g>
        <g><text>Unrelated</text></g>
      </svg>`);
    const textStyles = doc.allNodes.filter((node) => node.tag === "text").map((node) => [
      getComputedProp(node, "fill", doc.cssRules),
      getComputedProp(node, "font-size", doc.cssRules),
    ]);

    assert.deepEqual(textStyles, [["#ddd", "7px"], ["#ddd", undefined], ["#111", undefined]]);
  });

  it("matches mixed selector chains and honors specificity, source order, and inline styles", () => {
    const doc = parseSvg(`
      <svg>
        <style>
          #axis > g text { font-size: 8px; }
          #axis g > text { font-size: 9px; }
          .axis text { font-size: 7px; }
          .axis + text { fill: #ddd; }
        </style>
        <g id="axis" class="axis">
          <g><g><text>Nested</text></g></g>
          <g><text style="font-size: 11px">Inline</text></g>
        </g>
        <text>Unrelated</text>
      </svg>`);
    const textNodes = doc.allNodes.filter((node) => node.tag === "text");

    assert.deepEqual(
      textNodes.map((node) => getComputedProp(node, "font-size", doc.cssRules)),
      ["9px", "11px", undefined],
    );
    assert.equal(getComputedProp(textNodes[2], "fill", doc.cssRules), undefined);
  });

  it("uses the last declaration of each property across repeated selectors", () => {
    const doc = parseSvg(`
      <svg>
        <style>
          .scope .tick { fill: #333; font-size: 15px; }
          .scope .value { fill: #555; font-size: 10px; }
        </style>
        <style>.scope .tick { fill: #ddd; }</style>
        <g class="scope"><text class="tick value">Label</text></g>
      </svg>`);
    const textNode = doc.allNodes.find((node) => node.tag === "text");
    assert.ok(textNode);

    assert.equal(getComputedProp(textNode, "fill", doc.cssRules), "#ddd");
    assert.equal(getComputedProp(textNode, "font-size", doc.cssRules), "10px");
    assert.equal(getComputedProp(textNode, "fill", {
      ".scope > text": { fill: "#abc" },
    }), "#abc");
  });

  it("keeps attributes and self-closing tags intact when a quoted value contains >", () => {
    const doc = parseSvg(`<svg>
      <rect aria-label="p95 > 200ms" fill="#ddd"/>
      <line data-note='a > "b"' stroke="#111" />
      <text aria-label="x > y / z" fill="#fff">Label</text>
      <a href="#/"><title>Link</title></a>
    </svg>`);

    assert.deepEqual(
      doc.root.children.map((node) => [node.tag, node.attrs, getTextContent(node)]),
      [
        ["rect", { "aria-label": "p95 > 200ms", fill: "#ddd" }, ""],
        ["line", { "data-note": 'a > "b"', stroke: "#111" }, ""],
        ["text", { "aria-label": "x > y / z", fill: "#fff" }, "Label"],
        ["a", { href: "#/" }, "Link"],
      ],
    );
  });

  it("strips a DOCTYPE whose internal subset contains quoted markup", () => {
    const doc = parseSvg(`<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "svg11.dtd" [
      <!-- don't pair this apostrophe -->
      <!ENTITY mark "<rect width='9' fill='red'/>">
      <!ENTITY note "]>">
    ]>
    <svg viewBox="0 0 200 100"><text>Label</text></svg>`);

    assert.deepEqual(doc.allNodes.map((node) => node.tag), ["svg", "text"]);
  });

  it("keeps a tag whose unquoted attribute contains a stray quote", () => {
    const doc = parseSvg(`<svg>
      <text data-x=don't fill="#ffffff">One</text>
      <text data-x=can't fill="#eeeeee" aria-label="a > b">Two</text>
      <text data-x="5"" fill="#dddddd">Three</text>
    </svg>`);

    assert.deepEqual(
      doc.root.children.map((node) => [node.tag, node.attrs["fill"], getTextContent(node)]),
      [["text", "#ffffff", "One"], ["text", "#eeeeee", "Two"], ["text", "#dddddd", "Three"]],
    );
  });

  it("ignores comment and instruction openers inside DOCTYPE entity values", () => {
    for (const opener of ["<!--", "<?"]) {
      const doc = parseSvg(
        `<?xml version="1.0"?><!-- it's --><!DOCTYPE svg [<!ENTITY o "${opener}">]>` +
          "<svg><!-- axis --><?note x?><rect/><line/></svg>",
      );
      assert.equal(doc.root.tag, "svg");
      assert.deepEqual(doc.root.children.map((node) => node.tag), ["rect", "line"]);
    }
  });

  it("parses unterminated tags and quotes without catastrophic backtracking", () => {
    const size = 50_000;
    for (const tail of [
      `<text a="${"x".repeat(size)}`,
      `<text ${'a="1" '.repeat(size / 6)}`,
      `<text${" ".repeat(size)}`,
      `<${" ".repeat(size)}`,
      `<${"a".repeat(size)}`,
      '<a b="'.repeat(size / 6),
      `<text ${"a='1' = ".repeat(size / 8)}`,
    ]) {
      const start = performance.now();
      parseSvg(`<svg>${tail}`);
      assert.ok(performance.now() - start < 1000, `slow on ${tail.slice(0, 12)}`);
    }
  });

  it("throws on empty/non-SVG input", () => {
    assert.throws(() => parseSvg("plain text without tags"));
  });

  it("decodes decimal and hex numeric entities in labels and attributes", () => {
    assert.equal(decodeEntities("&#36;42"), "$42");
    assert.equal(decodeEntities("&#x24;42"), "$42");
    assert.equal(decodeEntities("&#8212;"), "—");

    const doc = parseSvg(
      `<svg viewBox="0 0 200 100"><text x="5" y="15" aria-label="Cost &#36;42">&#36;42</text></svg>`,
    );
    const textNode = doc.allNodes.find((n) => n.tag === "text");
    assert.ok(textNode);
    assert.equal(getTextContent(textNode), "$42");
    assert.equal(textNode.attrs["aria-label"], "Cost $42");
  });

  it("decodes &amp; last so escaped entities are not double-decoded", () => {
    assert.equal(decodeEntities("&amp;lt;"), "&lt;");
    assert.equal(decodeEntities("&amp;#36;42"), "&#36;42");
    assert.equal(decodeEntities("&amp;#x24;42"), "&#x24;42");
    assert.equal(decodeEntities("&amp;amp;"), "&amp;");
    assert.equal(decodeEntities("A &amp; B &lt; C"), "A & B < C");
  });
});
