export declare const LOON_HUES = 12;
export declare const LOON_SHADES = 6;
export declare const LOON_TONES: number;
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
export declare function hashString(value: string): number;
export declare function analyze(source: string, options?: {
    path?: string;
    lang?: string;
}): FunctionMap;
export declare function analyzeFile(path: string, source: string): FunctionMap;
export declare function lineMarks(map: FunctionMap, line: number): LineMarks;
export declare function markLineHtml(text: string, map: FunctionMap, line: number, options?: {
    badges?: boolean;
}): string;
export declare function markLines(source: string, map: FunctionMap): MarkedLine[];
export declare function renderCodeHtml(source: string, map: FunctionMap, options?: {
    badges?: boolean;
}): string;
export declare function projectDiffRows<T extends DiffRowLike>(rows: T[], maps: {
    old?: FunctionMap;
    new?: FunctionMap;
}): ProjectedDiffRow<T>[];
export declare const loonCss: string;
