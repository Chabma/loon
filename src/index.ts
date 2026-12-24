/* eslint-disable @typescript-eslint/no-explicit-any -- Babel AST nodes are dynamically shaped here. */
import * as babelParser from "@babel/parser";
import * as traverseNamespace from "@babel/traverse";

// Works under both Node's native ESM/CJS interop and Next's bundler.
const traverse = ((traverseNamespace as unknown as { default?: unknown })
  .default as { default?: unknown } | undefined)?.default ??
  ((traverseNamespace as unknown as { default?: unknown }).default as
    | unknown
    | undefined) ??
  traverseNamespace;

export const LOON_HUES = 12;
export const LOON_SHADES = 6;
export const LOON_TONES = LOON_HUES * LOON_SHADES;

export type DeclarationKind = "function" | "component" | "class";
export type LoonLanguage = "ts" | "tsx" | "js" | "jsx" | "py" | "gd" | "other";

export interface Declaration {
  id: string;
  name: string;
  kind: DeclarationKind;
  startLine: number;
  endLine: number;
  startCol: number;
  endCol: number;
  nameLine?: number;
  nameStart?: number;
  nameEnd?: number;
  tone: number;
  label: string;
  hue: number;
  shade: number;
}

export interface CallSite {
  id: string;
  name: string;
  line: number;
  start: number;
  end: number;
}

export interface FunctionMap {
  path: string;
  language: LoonLanguage;
  analysis: "babel" | "blocks" | "none";
  hue: number;
  declarations: Declaration[];
  calls: CallSite[];
}

export interface MarkedLine {
  number: number;
  text: string;
  html: string;
  active?: Declaration;
  declarations: Declaration[];
  definitions: Declaration[];
  calls: CallSite[];
}

export interface LineMarks {
  active?: Declaration;
  declarations: Declaration[];
  definitions: Declaration[];
  calls: CallSite[];
}

export interface DiffRowLike {
  type?: string;
  text: string;
  oldNo?: number;
  newNo?: number;
}

export interface ProjectedDiffRow<T extends DiffRowLike> extends DiffRowLike {
  source: T;
  side?: "old" | "new";
  lineNo?: number;
  map?: FunctionMap;
  marks?: LineMarks;
  html?: string;
  railTone?: number;
}

export function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeAttr(value: string) {
  return escapeHtml(value).replaceAll('"', "&quot;");
}

function languageFromPath(path: string): LoonLanguage {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (["ts", "mts", "cts"].includes(ext)) return "ts";
  if (ext === "tsx") return "tsx";
  if (["js", "mjs", "cjs"].includes(ext)) return "js";
  if (ext === "jsx") return "jsx";
  if (ext === "py") return "py";
  if (ext === "gd") return "gd";
  return "other";
}

function pluginsFor(language: LoonLanguage) {
  const plugins: string[] = ["decorators-legacy"];
  if (language === "ts" || language === "tsx") plugins.push("typescript");
  if (language === "tsx" || language === "jsx" || language === "js")
    plugins.push("jsx");
  return plugins;
}

type Loc = { line: number; column: number };

function position(loc: Loc | null | undefined) {
  return {
    line: loc ? loc.line : 1,
    col: loc ? loc.column : 0,
  };
}

function range(node: any) {
  const start = position(node?.loc?.start);
  const end = position(node?.loc?.end);
  return {
    startLine: start.line,
    endLine: end.line,
    startCol: start.col,
    endCol: end.col,
  };
}

function unwrapExpression(node: any): any {
  let current = node;
  while (
    current &&
    [
      "TSAsExpression",
      "TSSatisfiesExpression",
      "TSNonNullExpression",
      "ParenthesizedExpression",
      "TSInstantiationExpression",
    ].includes(current.type)
  ) {
    current = current.expression;
  }
  return current;
}

function isFunctionExpression(node: any) {
  const unwrapped = unwrapExpression(node);
  return (
    unwrapped &&
    (unwrapped.type === "ArrowFunctionExpression" ||
      unwrapped.type === "FunctionExpression")
  );
}

function looksLikeComponent(name: string, node: any) {
  if (!/^[A-Z]/.test(name)) return false;
  let found = false;
  const visit = (value: unknown) => {
    if (found || !value || typeof value !== "object") return;
    const record = value as Record<string, unknown>;
    if (
      record.type === "JSXElement" ||
      record.type === "JSXFragment" ||
      record.type === "JSXOpeningElement"
    ) {
      found = true;
      return;
    }
    for (const [key, child] of Object.entries(record)) {
      if (key === "loc" || key === "start" || key === "end") continue;
      if (Array.isArray(child)) child.forEach(visit);
      else if (child && typeof child === "object") visit(child);
    }
  };
  if (node?.body) visit(node.body);
  return found;
}

const LABEL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

function assignIdentity(
  path: string,
  declarations: Omit<Declaration, "hue" | "shade" | "tone" | "label">[],
): Declaration[] {
  const hue = hashString(path.replaceAll("\\", "/")) % LOON_HUES;
  return declarations.map((declaration) => {
    // Identity is purely a function of the declaration's name and kind, never
    // the line number or the set of sibling declarations. That keeps a
    // function's tone stable between the base and head sides of a diff.
    const identity = `${declaration.kind}:${declaration.name}`;
    const shade = hashString(identity) % LOON_SHADES;
    const label = LABEL_ALPHABET[hashString(identity) % LABEL_ALPHABET.length];
    return {
      ...declaration,
      hue,
      shade,
      tone: hue * LOON_SHADES + shade,
      label,
    };
  });
}

interface RawDeclaration
  extends Omit<Declaration, "hue" | "shade" | "tone" | "label"> {
  bindingNode?: any;
  outerNode?: any;
}

function collectBabelDeclarations(ast: any): RawDeclaration[] {
  const declarations: RawDeclaration[] = [];
  const nameCounts = new Map<string, number>();

  const add = (options: {
    name: string;
    kind: DeclarationKind;
    node: any;
    bindingNode?: any;
    nameNode?: any;
    outerNode?: any;
  }) => {
    const { name, kind, node, bindingNode, nameNode, outerNode } = options;
    if (!name || !node?.loc) return;
    const baseId = `${kind}:${name}`;
    const count = (nameCounts.get(baseId) ?? 0) + 1;
    nameCounts.set(baseId, count);
    const id = count === 1 ? baseId : `${baseId}#${count}`;
    const blockRange = range(node);
    const nameRange = nameNode?.loc ? range(nameNode) : blockRange;
    declarations.push({
      id,
      name,
      kind,
      ...blockRange,
      nameLine: nameNode?.loc ? nameRange.startLine : undefined,
      nameStart: nameNode?.loc ? nameRange.startCol : undefined,
      nameEnd: nameNode?.loc ? nameRange.endCol : undefined,
      bindingNode,
      outerNode,
    });
  };

  for (const statement of ast.program?.body ?? []) {
    let declaration = statement;
    if (
      statement.type === "ExportNamedDeclaration" ||
      statement.type === "ExportDefaultDeclaration"
    ) {
      declaration = statement.declaration;
      if (!declaration) {
        // `export default () => {}` / `export default function () {}`
        const expression = unwrapExpression(statement.declaration);
        if (expression && isFunctionExpression(expression)) {
          const name = expression.id?.name || "default";
          add({
            name,
            kind: looksLikeComponent(name, expression)
              ? "component"
              : "function",
            node: statement,
            nameNode: expression.id,
            bindingNode: expression.id,
            outerNode: statement,
          });
        }
        continue;
      }
      if (declaration.type === "Identifier") {
        continue;
      }
    }
    if (!declaration) continue;
    if (declaration.type === "FunctionDeclaration") {
      const name =
        declaration.id?.name ||
        (statement.type === "ExportDefaultDeclaration" ? "default" : undefined);
      if (!name) continue;
      add({
        name,
        kind: looksLikeComponent(name, declaration)
          ? "component"
          : "function",
        node: statement.type.startsWith("Export") ? statement : declaration,
        bindingNode: declaration.id,
        nameNode: declaration.id,
        outerNode: statement,
      });
    } else if (declaration.type === "ClassDeclaration") {
      const name =
        declaration.id?.name ||
        (statement.type === "ExportDefaultDeclaration" ? "default" : undefined);
      if (!name) continue;
      add({
        name,
        kind: "class",
        node: statement.type.startsWith("Export") ? statement : declaration,
        bindingNode: declaration.id,
        nameNode: declaration.id,
        outerNode: statement,
      });
    } else if (declaration.type === "VariableDeclaration") {
      for (const declarator of declaration.declarations ?? []) {
        if (declarator.id?.type !== "Identifier") continue;
        if (!isFunctionExpression(declarator.init)) continue;
        const name = declarator.id.name;
        const init = unwrapExpression(declarator.init);
        add({
          name,
          kind: looksLikeComponent(name, init) ? "component" : "function",
          node:
            statement.type.startsWith("Export") &&
            declaration.declarations.length === 1
              ? statement
              : declarator,
          bindingNode: declarator.id,
          nameNode: declarator.id,
          outerNode: statement,
        });
      }
    } else if (
      statement.type === "ExportDefaultDeclaration" &&
      (declaration.type === "FunctionExpression" ||
        declaration.type === "ArrowFunctionExpression")
    ) {
      const name = declaration.id?.name || "default";
      add({
        name,
        kind: looksLikeComponent(name, declaration) ? "component" : "function",
        node: statement,
        bindingNode: declaration.id,
        nameNode: declaration.id,
        outerNode: statement,
      });
    }
  }
  declarations.sort((a, b) => a.startLine - b.startLine || a.startCol - b.startCol);
  return declarations;
}

function analyzeWithBabel(path: string, source: string): FunctionMap | null {
  const language = languageFromPath(path);
  const plugins = pluginsFor(language);
  let ast: any;
  try {
    ast = babelParser.parse(source, {
      sourceType: "unambiguous",
      plugins: plugins as any,
      errorRecovery: true,
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
    });
  } catch {
    try {
      ast = babelParser.parse(source, {
        sourceType: "unambiguous",
        plugins: ["typescript", "jsx"] as any,
        errorRecovery: true,
      });
    } catch {
      return null;
    }
  }
  const raw = collectBabelDeclarations(ast);
  const declarations = assignIdentity(path, raw);
  const bindingToDeclaration = new Map<any, Declaration>();
  for (let i = 0; i < raw.length; i++) {
    if (raw[i].bindingNode) bindingToDeclaration.set(raw[i].bindingNode, declarations[i]);
  }

  const calls: CallSite[] = [];
  const seenCalls = new Set<string>();
  const addCall = (declaration: Declaration, node: any) => {
    if (!node?.loc) return;
    const r = range(node);
    if (r.startLine !== r.endLine) return;
    const key = `${declaration.id}:${r.startLine}:${r.startCol}:${r.endCol}`;
    if (seenCalls.has(key)) return;
    seenCalls.add(key);
    calls.push({
      id: declaration.id,
      name: declaration.name,
      line: r.startLine,
      start: r.startCol,
      end: r.endCol,
    });
  };

  const resolve = (scope: any, node: any) => {
    if (!node || node.type !== "Identifier") return undefined;
    const binding = scope?.getBinding?.(node.name);
    if (!binding) return undefined;
    return bindingToDeclaration.get(binding.identifier);
  };

  try {
    (traverse as any)(ast, {
      CallExpression(path: any) {
        const callee = unwrapExpression(path.node.callee);
        if (callee?.type === "Identifier") {
          const declaration = resolve(path.scope, callee);
          if (declaration) addCall(declaration, callee);
        }
      },
      OptionalCallExpression(path: any) {
        const callee = unwrapExpression(path.node.callee);
        if (callee?.type === "Identifier") {
          const declaration = resolve(path.scope, callee);
          if (declaration) addCall(declaration, callee);
        }
      },
      NewExpression(path: any) {
        const callee = unwrapExpression(path.node.callee);
        if (callee?.type === "Identifier") {
          const declaration = resolve(path.scope, callee);
          if (declaration) addCall(declaration, callee);
        }
      },
      TaggedTemplateExpression(path: any) {
        const tag = unwrapExpression(path.node.tag);
        if (tag?.type === "Identifier") {
          const declaration = resolve(path.scope, tag);
          if (declaration) addCall(declaration, tag);
        }
      },
      JSXOpeningElement(path: any) {
        const name = path.node.name;
        if (name?.type === "JSXIdentifier") {
          const declaration = resolve(path.scope, name);
          if (declaration) addCall(declaration, name);
        } else if (name?.type === "JSXMemberExpression") {
          let object = name.object;
          while (object?.type === "JSXMemberExpression") object = object.object;
          if (object?.type === "JSXIdentifier") {
            const declaration = resolve(path.scope, object);
            if (declaration) addCall(declaration, object);
          }
        }
      },
    });
  } catch {
    // Malformed files still get declarations and block rails.
  }
  calls.sort((a, b) => a.line - b.line || a.start - b.start);
  return {
    path,
    language,
    analysis: "babel",
    hue: declarations[0]?.hue ?? hashString(path) % LOON_HUES,
    declarations,
    calls,
  };
}

function analyzeBlocks(path: string, source: string): FunctionMap {
  const language = languageFromPath(path);
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  const raw: RawDeclaration[] = [];
  const nameCounts = new Map<string, number>();
  const pattern =
    language === "py"
      ? /^(\s*)(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(|^(\s*)class\s+([A-Za-z_][A-Za-z0-9_]*)/
      : /^(\s*)func\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(|^(\s*)class\s+([A-Za-z_][A-Za-z0-9_]*)/;
  if (language === "py" || language === "gd") {
    for (let i = 0; i < lines.length; i++) {
      const match = pattern.exec(lines[i]);
      if (!match) continue;
      const indent = (match[1] ?? match[3] ?? "").replaceAll("\t", "    ").length;
      const name = match[2] ?? match[4];
      const kind: DeclarationKind = match[2] ? "function" : "class";
      let end = i;
      for (let j = i + 1; j < lines.length; j++) {
        const text = lines[j];
        if (!text.trim()) continue;
        const nextIndent = (text.match(/^\s*/)?.[0] ?? "").replaceAll("\t", "    ")
          .length;
        if (nextIndent <= indent) break;
        end = j;
      }
      const baseId = `${kind}:${name}`;
      const count = (nameCounts.get(baseId) ?? 0) + 1;
      nameCounts.set(baseId, count);
      const id = count === 1 ? baseId : `${baseId}#${count}`;
      const nameCol = lines[i].indexOf(name);
      raw.push({
        id,
        name,
        kind,
        startLine: i + 1,
        endLine: end + 1,
        startCol: 0,
        endCol: lines[end].length,
        nameLine: i + 1,
        nameStart: nameCol < 0 ? undefined : nameCol,
        nameEnd: nameCol < 0 ? undefined : nameCol + name.length,
      });
    }
  }
  const declarations = assignIdentity(path, raw);
  return {
    path,
    language,
    analysis: language === "py" || language === "gd" ? "blocks" : "none",
    hue: declarations[0]?.hue ?? hashString(path) % LOON_HUES,
    declarations,
    calls: [],
  };
}

export function analyze(
  source: string,
  options: { path?: string; lang?: string } = {},
): FunctionMap {
  const path = options.path ?? "source.txt";
  const language = languageFromPath(path);
  if (["ts", "tsx", "js", "jsx"].includes(language)) {
    const result = analyzeWithBabel(path, source);
    if (result) return result;
  }
  return analyzeBlocks(path, source);
}

export function analyzeFile(path: string, source: string) {
  return analyze(source, { path });
}

export function lineMarks(map: FunctionMap, line: number): LineMarks {
  const declarations = map.declarations.filter(
    (declaration) =>
      declaration.startLine <= line && declaration.endLine >= line,
  );
  const active = [...declarations].sort((a, b) => {
    const spanA = a.endLine - a.startLine;
    const spanB = b.endLine - b.startLine;
    return spanA - spanB || b.startLine - a.startLine;
  })[0];
  const definitions = declarations.filter(
    (declaration) => declaration.nameLine === line,
  );
  const calls = map.calls.filter((call) => call.line === line);
  return { active, declarations, definitions, calls };
}

export function markLineHtml(
  text: string,
  map: FunctionMap,
  line: number,
  options: { badges?: boolean } = {},
): string {
  const marks = lineMarks(map, line);
  const declarationById = new Map(
    map.declarations.map((declaration) => [declaration.id, declaration]),
  );
  type Range = {
    start: number;
    end: number;
    kind: "call" | "def";
    declaration: Declaration;
  };
  const ranges: Range[] = [];
  for (const call of marks.calls) {
    const declaration = declarationById.get(call.id);
    if (declaration) ranges.push({ start: call.start, end: call.end, kind: "call", declaration });
  }
  for (const declaration of marks.definitions) {
    if (declaration.nameStart == null || declaration.nameEnd == null) continue;
    ranges.push({
      start: declaration.nameStart,
      end: declaration.nameEnd,
      kind: "def",
      declaration,
    });
  }
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);
  const badges = options.badges !== false;
  let html = "";
  let cursor = 0;
  for (const item of ranges) {
    const start = Math.max(0, Math.min(text.length, item.start));
    const end = Math.max(start, Math.min(text.length, item.end));
    if (start < cursor || end <= start) continue;
    html += escapeHtml(text.slice(cursor, start));
    const { declaration } = item;
    const label = badges
      ? `<span class="loon-badge" aria-hidden="true">${escapeHtml(declaration.label)}</span>`
      : "";
    const title =
      item.kind === "call"
        ? `Calls ${declaration.name}`
        : `${declaration.kind} ${declaration.name}`;
    const tag = item.kind === "call" ? "mark" : "span";
    html += `<${tag} class="loon-${item.kind} loon-tone-${declaration.tone}" data-fn="${escapeAttr(
      declaration.id,
    )}" data-tone="${declaration.tone}" data-label="${escapeAttr(
      declaration.label,
    )}" title="${escapeAttr(title)}">${escapeHtml(
      text.slice(start, end),
    )}${label}</${tag}>`;
    cursor = end;
  }
  return html + escapeHtml(text.slice(cursor));
}

export function markLines(source: string, map: FunctionMap): MarkedLine[] {
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  return lines.map((text, index) => {
    const number = index + 1;
    const marks = lineMarks(map, number);
    return {
      number,
      text,
      html: markLineHtml(text, map, number),
      active: marks.active,
      declarations: marks.declarations,
      definitions: marks.definitions,
      calls: marks.calls,
    };
  });
}

export function renderCodeHtml(
  source: string,
  map: FunctionMap,
  options: { badges?: boolean } = {},
): string {
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  const rows = lines
    .map((text, index) => {
      const number = index + 1;
      const marks = lineMarks(map, number);
      const active = marks.active;
      const classes = ["loon-line"];
      if (active) classes.push("loon-in-fn", `loon-tone-${active.tone}`);
      if (marks.definitions.length) classes.push("loon-fn-start");
      const data = active
        ? ` data-block-fn="${escapeAttr(active.id)}" data-tone="${active.tone}"`
        : "";
      return `<div class="${classes.join(" ")}" id="L${number}" data-line="${number}"${data}><span class="loon-lineno" aria-hidden="true">${number}</span><code class="loon-src">${
        markLineHtml(text, map, number, options) || " "
      }</code></div>`;
    })
    .join("");
  return `<div class="loon-code" data-file-hue="${map.hue}">${rows}</div>`;
}

export function projectDiffRows<T extends DiffRowLike>(
  rows: T[],
  maps: { old?: FunctionMap; new?: FunctionMap },
): ProjectedDiffRow<T>[] {
  return rows.map((row) => {
    if (row.type === "hunk" || row.type === "meta") {
      return { ...row, source: row };
    }
    let side: "old" | "new" | undefined;
    let lineNo: number | undefined;
    let map: FunctionMap | undefined;
    if (row.type === "del") {
      side = "old";
      lineNo = row.oldNo;
      map = maps.old ?? maps.new;
    } else {
      side = "new";
      lineNo = row.newNo;
      map = maps.new ?? maps.old;
      if (map === maps.old && lineNo == null) lineNo = row.oldNo;
    }
    if (!map || lineNo == null) return { ...row, source: row, side };
    const marks = lineMarks(map, lineNo);
    return {
      ...row,
      source: row,
      side,
      lineNo,
      map,
      marks,
      html: markLineHtml(row.text, map, lineNo),
      railTone: marks.active?.tone,
    };
  });
}

function buildLoonCss() {
  let tones = "";
  for (let hue = 0; hue < LOON_HUES; hue++) {
    const angle = Math.round((hue * 360) / LOON_HUES);
    for (let shade = 0; shade < LOON_SHADES; shade++) {
      const tone = hue * LOON_SHADES + shade;
      const paperLight = 27 + shade * 5;
      const nightLight = 84 - shade * 6;
      tones += `.loon-tone-${tone}{--loon-color:hsl(${angle} 64% ${paperLight}%);--loon-bg:hsl(${angle} 64% ${paperLight}% / .11);}\n`;
      tones += `.night .loon-tone-${tone},body.night .loon-tone-${tone},[data-theme="night"] .loon-tone-${tone}{--loon-color:hsl(${angle} 70% ${nightLight}%);--loon-bg:hsl(${angle} 70% ${nightLight}% / .2);}\n`;
    }
  }
  return `${tones}
.loon-code{--loon-mono:ui-monospace,"SFMono-Regular",Consolas,monospace;font:13px/1.55 var(--loon-mono);background:var(--paper,#fff);color:var(--ink,#111);overflow-x:auto;}
.loon-line{display:flex;min-width:max-content;border-left:3px solid transparent;padding-right:1rem;}
.loon-line.loon-in-fn{border-left-color:var(--loon-color);background:linear-gradient(90deg,var(--loon-bg),transparent 60%);}
.loon-line.loon-fn-start{box-shadow:inset 0 2px 0 var(--loon-bg);}
.loon-lineno{flex:none;width:3.6rem;padding-right:.9rem;text-align:right;color:var(--muted,#666);user-select:none;}
.loon-src{display:block;white-space:pre;font:inherit;padding-right:.75rem;}
.loon-def,.loon-call{font:inherit;color:inherit;background:var(--loon-bg);border-bottom:2px solid var(--loon-color);border-radius:2px;padding:0 .05em;cursor:pointer;}
.loon-def{font-weight:700;color:var(--loon-color);background:transparent;}
.loon-call:hover,.loon-def:hover{text-decoration:none;box-shadow:0 0 0 1px var(--loon-color);}
.loon-badge{font:700 .62em/1 var(--sans,system-ui,sans-serif);vertical-align:super;margin-left:.14em;color:var(--loon-color);}
.loon-code [data-fn].is-active{outline:2px solid var(--loon-color);outline-offset:1px;}
.loon-code .loon-line.is-active{background:linear-gradient(90deg,var(--loon-bg),transparent 75%);}
.loon-colors-off .loon-line.loon-in-fn{border-left-color:var(--line,#ccc);background:transparent;box-shadow:none;}
.loon-colors-off .loon-def,.loon-colors-off .loon-call{background:transparent;border-bottom-color:currentColor;color:inherit;}
.loon-colors-off .loon-badge{color:inherit;border:1px solid currentColor;border-radius:2px;padding:0 .15em;}
.loon-diff-rail{box-shadow:inset 3px 0 0 var(--loon-color);}
.loon-diff .diff-body .loon-call{background:transparent;color:inherit;}
.loon-colors-off .loon-diff-rail{box-shadow:none;}
`;
}

export const loonCss = buildLoonCss();
