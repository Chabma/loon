# loon

A small, framework-agnostic code-marking library shared by DocDoc's file viewer
and Aleph-naught's diff view. It does not render application chrome: it marks
source, maps declarations to call sites, and exports stable color tokens.

## API

- `analyze(source, { path })` — parse JS/TS/TSX (and a simple indentation
  fallback for Python/GDScript) and return declarations plus lexical call sites.
- `markLines(source, map)` / `renderCodeHtml(source, map)` — escaped, marked
  source lines. Declaration blocks get a rail/tint; call sites get the matching
  tone, underline and label.
- `lineMarks(map, line)` / `markLineHtml(text, map, line)` — marks for one line,
  useful inside a host's own line renderer.
- `projectDiffRows(rows, { old, new })` — project old/new function maps onto
  unified-diff rows by old/new line number. Diff hosts keep their add/remove
  backgrounds and use only the rail, underline and label from loon.
- `loonCss` — paper/night CSS custom-property tokens and marking classes.

Colors are a stable hash of the file path (one hue per file) and the declaration
identity (a shade per declaration). They do not depend on line order, so a
function keeps its tone between the base and head sides of a diff.
