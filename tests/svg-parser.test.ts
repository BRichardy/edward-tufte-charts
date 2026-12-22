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
