# edward-tufte-charts

[![Tests](https://github.com/BRichardy/edward-tufte-charts/actions/workflows/test.yml/badge.svg)](https://github.com/BRichardy/edward-tufte-charts/actions/workflows/test.yml)

An [Agent Skill](https://agentskills.io/specification) that teaches AI coding agents to design, critique, and refactor SVG charts using Edward Tufte's principles from *The Visual Display of Quantitative Information* and *Envisioning Information*. Every chart is checked with zero-dependency TypeScript scripts that measure Data-Ink Ratio, Lie Factor, chartjunk, typography, and WCAG contrast directly from the SVG.

## Before and after

Same data on both sides. On the left, default agent and spreadsheet output; on the right, what `edward-tufte-charts` produces and verifies before returning.

### 1. Clustered rainbow bars to a slopegraph

<table>
  <tr>
    <th width="50%">Before (default AI / spreadsheet)</th>
    <th width="50%">After (<code>edward-tufte-charts</code> slopegraph)</th>
  </tr>
  <tr>
    <td><img src="./skills/edward-tufte-charts/examples/quarterly-revenue/before.svg" alt="Before: clustered rainbow bar chart with heavy gridlines, box border, drop shadows, rotated labels, and floating legend" width="100%" /></td>
    <td><img src="./skills/edward-tufte-charts/examples/quarterly-revenue/after.svg" alt="After: Tufte slopegraph with direct labels, warm paper ground, neutral ink, and one crimson focal accent" width="100%" /></td>
  </tr>
</table>

| Metric (`compare-svg.ts`) | Before | After | Delta |
| --- | ---: | ---: | ---: |
| Tufte Score | 6/100 (F) | **100/100 (A)** | +94 |
| Data-Ink Ratio | 40.0% | **98.3%** | +58.3 pp |
| Errors / Warnings | 2 / 8 | **0 / 0** | -2 / -8 |
| Saturated Hues | 4 | **1** | -3 |

---

### 2. Neon spaghetti lines to small multiples

<table>
  <tr>
    <th width="50%">Before (4-color spaghetti line chart)</th>
    <th width="50%">After (shared-scale small multiples)</th>
  </tr>
  <tr>
    <td><img src="./skills/edward-tufte-charts/examples/latency-comparison/before.svg" alt="Before: neon spaghetti line chart with crossing series, heavy grid, drop shadow, and floating legend" width="100%" /></td>
    <td><img src="./skills/edward-tufte-charts/examples/latency-comparison/after.svg" alt="After: 2x2 Tufte small multiples on a shared 0-360ms scale with faint peer curves and crimson Search callout" width="100%" /></td>
  </tr>
</table>

Audit result (`compare-svg.ts`): score went from `12/100 (F)` to `100/100 (A)` (+88), Data-Ink Ratio from `39.8%` to `98.7%` (+58.9 pp), saturated hues from `4` to `1`, and errors/warnings from `2/7` to `0/0`.

---

### 3. Truncated axis (Lie Factor 3.51) to zero baseline

<table>
  <tr>
    <th width="50%">Before (truncated 51.5% baseline, Lie Factor 3.51)</th>
    <th width="50%">After (zero-baseline bar, Lie Factor 1.00)</th>
  </tr>
  <tr>
    <td><img src="./skills/edward-tufte-charts/examples/ab-conversion/before.svg" alt="Before: misleading truncated-axis bar chart exaggerating a 2.4 percentage point lift into a 3.7x taller bar" width="100%" /></td>
    <td><img src="./skills/edward-tufte-charts/examples/ab-conversion/after.svg" alt="After: honest zero-baseline horizontal bar chart with direct values and exact +2.4 pp callout" width="100%" /></td>
  </tr>
</table>

Audit result (`compare-svg.ts`): score went from `0/100 (F)` to `100/100 (A)` (+100), Lie Factor dropped from `3.51` to `1.00`, Data-Ink Ratio went from `30.3%` to `92.7%` (+62.4 pp), and errors/warnings from `3/5` to `0/0`.

---

## Install

Paste this prompt into your agent (Claude Code, Codex, Cursor, Gemini CLI, GitHub Copilot, OpenCode, or any agent supporting [Agent Skills](https://agentskills.io)):

```text
Install the edward-tufte-charts skill from https://github.com/BRichardy/edward-tufte-charts, refer to the repo's AGENTS.md for instructions.
```

<details>
<summary>Install with a CLI instead</summary>

| Agent | Command |
| --- | --- |
| Claude Code, Codex, Cursor, Gemini CLI, GitHub Copilot, OpenCode & 70+ more | `npx skills add BRichardy/edward-tufte-charts` |
| Claude Code (plugin) | `/plugin marketplace add BRichardy/edward-tufte-charts`, then `/plugin install edward-tufte-charts@edward-tufte-charts` |
| Gemini CLI | Copy `skills/edward-tufte-charts/` to `~/.gemini/skills/edward-tufte-charts/` |
| Manual copy | Copy `skills/edward-tufte-charts/` into `~/.claude/skills/`, `~/.agents/skills/`, `~/.cursor/skills/`, or `~/.copilot/skills/` |

</details>

## Three modes

| Mode | When to use | What the agent does |
| --- | --- | --- |
| **Design** | You have CSV, JSON, or raw numbers and need a new chart | Picks a suitable Tufte form (slopegraph, small multiples, range-frame scatter, horizontal dot/bar, sparkline), writes self-contained SVG, and checks it with `audit-svg.ts`. |
| **Critique** | You have an existing SVG and want an honest review | Runs `audit-svg.ts`, scores Data-Ink Ratio, Lie Factor, chartjunk, labeling, and contrast, and lists numbered fixes without redrawing unless asked. |
| **Refactor** | You want to clean up a cluttered or misleading chart | Keeps the exact dataset, strips chartjunk, fixes baseline distortion, replaces legends with direct labels, and verifies the gain with `compare-svg.ts`. |

## CLI auditors (zero runtime dependencies)

The audit scripts use erasable TypeScript syntax and run directly on Node 22.18+ or Node 24 with no `npm install` or build step, so they work right after running `npx skills add`.

```bash
# Audit any SVG chart (Data-Ink Ratio, Lie Factor, chartjunk, typography, WCAG contrast)
node skills/edward-tufte-charts/scripts/audit-svg.ts chart.svg

# Machine-readable JSON or strict CI mode (fail on warnings too)
node skills/edward-tufte-charts/scripts/audit-svg.ts chart.svg --json
node skills/edward-tufte-charts/scripts/audit-svg.ts chart.svg --strict

# Audit a directory recursively or pass multiple files (table output, or add --json)
node skills/edward-tufte-charts/scripts/audit-svg.ts skills/edward-tufte-charts/examples/
node skills/edward-tufte-charts/scripts/audit-svg.ts charts/a.svg charts/b.svg --strict

# GitHub Actions: one annotation per error or warning, no summary.
# Use instead of --json. Add --strict to fail on warnings too.
node skills/edward-tufte-charts/scripts/audit-svg.ts charts/ --format github

# Compare before.svg vs after.svg (Markdown delta table or --json)
node skills/edward-tufte-charts/scripts/compare-svg.ts before.svg after.svg
```

### What `audit-svg.ts` checks

- **Data-Ink Ratio** compares data-bearing geometry ink against structural chrome. The paper background is not counted as ink, while box borders, tinted plot areas, heavy grids, legends, and shadows are.
- **Lie Factor and baseline integrity** detect truncated bar-chart baselines automatically from bar heights and axis ticks (or `data-value` / `data-baseline` attributes) and flag a Lie Factor above `1.05`.
- **Chartjunk** catches 4-sided box borders, heavy gridlines, drop shadows or blur filters, gradient data fills, floating legend boxes, pie/donut slices, and rainbow palettes with more than 3 saturated hues.
- **Typography and contrast** flag rotated labels, font sizes under `10px`, missing `tabular-nums` on numeric labels, overlapping text boxes, and WCAG 2.1 contrast failures against the canvas.

### Marking up an SVG for a more accurate audit

`audit-svg.ts` reads `data-role`, `id`, and `class` on each element and its ancestors (case-insensitive, whole-word match) to separate data ink from chart chrome:

| Purpose | Recognized names / attributes | How the audit treats them |
| --- | --- | --- |
| **Data ink** (`explicitData`) | `data`, `series`, `bars`, `lines`, `points`, `slope`, `direct-label`, `callout`, `sparkline`, `annotation` | Counts matching shapes as data ink (takes precedence if a chrome name is also present on an ancestor). |
| **Chrome / non-data ink** (`explicitChrome`) | `legend`, `grid`, `gridline`, `chart-box`, `frame`, `chrome`, `shadow`, `axis`, `ticks`, `decoration`, `background` | Counts matching shapes as non-data ink. Using `legend` also triggers the `floating-legend` warning. |
| **Axis baseline / spine** | `axis-baseline`, `spine`, `range-frame` | Prevents long horizontal or vertical `<line>` elements from being flagged as heavy gridlines. |
| **Bar Lie Factor** (`<rect>`) | `data-value`, `data-baseline` | Compares bar length ratios against value ratios and flags any `data-baseline` above `0` as truncated. |

Long horizontal or vertical `<line>` elements (at least 25% of `min(viewBox width, viewBox height)`) default to non-data ink unless given a data name. On `<text>` elements, `legend`, `watermark`, and `chrome` count as non-data ink, while `axis` and `tick` split weight between chrome (35%) and data ink (65%).

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 420 150" width="420" height="150">
  <rect width="420" height="150" fill="#FCFBF8"/>

  <!-- Minimal baseline (axis chrome, not flagged as a heavy gridline) -->
  <g class="range-frame">
    <line class="axis-baseline" x1="90" y1="30" x2="90" y2="106" stroke="#78716C" stroke-width="1"/>
    <text class="tick" x="90" y="124" text-anchor="middle" font-size="11" fill="#57534E" style="font-variant-numeric: tabular-nums">0%</text>
  </g>

  <!-- Subtle reference line counted as chrome -->
  <g class="grid">
    <line x1="250" y1="30" x2="250" y2="106" stroke="#E7E5E4" stroke-width="0.75"/>
  </g>

  <!-- Data bars with explicit values and zero baseline for Lie Factor checks -->
  <g class="bars" data-role="data">
    <text x="80" y="54" text-anchor="end" font-size="12" fill="#44403C">Control</text>
    <rect x="90" y="38" width="160" height="22" fill="#A8A29E" data-value="50" data-baseline="0"/>
    <text class="direct-label" x="258" y="54" font-size="12" fill="#44403C" style="font-variant-numeric: tabular-nums">50%</text>

    <text x="80" y="92" text-anchor="end" font-size="12" font-weight="700" fill="#1C1917">Variant</text>
    <rect x="90" y="76" width="192" height="22" fill="#B91C1C" data-value="60" data-baseline="0"/>
    <text class="direct-label" x="290" y="92" font-size="12" font-weight="700" fill="#B91C1C" style="font-variant-numeric: tabular-nums">60%</text>
  </g>
</svg>
```

## Development

```bash
npm install
npm test
npm run typecheck
```

## Methodology and credits

Built around the graphical principles of Edward R. Tufte in *The Visual Display of Quantitative Information* (1983, 2nd ed. 2001) and *Envisioning Information* (1990). This is an independent open-source project and is not affiliated with or endorsed by Edward Tufte.

## License

[MIT](./LICENSE) © 2026 BRichardy
