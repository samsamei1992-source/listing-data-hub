// SVG safety checks for CDN logos. Returns a list of problems (empty = OK).
import { XMLParser, XMLValidator } from "fast-xml-parser";

// Embedded raster images only. data:image/svg+xml is NOT allowed (could smuggle script).
const ALLOWED_DATA_URI = /^data:image\/(png|jpe?g|gif|webp)[;,]/i;
const URL_FN = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
const IMPORT = /@import/i;

type Node = Record<string, unknown>;

export type SvgInfo = { viewBox?: string; errors: string[] };

export function checkSvg(text: string): SvgInfo {
  const errors: string[] = [];
  if (/<!DOCTYPE/i.test(text) || /<!ENTITY/i.test(text)) {
    // Entities are an XXE / billion-laughs vector and never needed for a logo.
    return { errors: ["DOCTYPE/ENTITY declarations are not allowed"] };
  }
  const valid = XMLValidator.validate(text);
  if (valid !== true) {
    return { errors: [`not well-formed XML: ${valid.err.msg} (line ${valid.err.line})`] };
  }
  const parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: "",
    processEntities: false,
    parseTagValue: false,
    parseAttributeValue: false,
    cdataPropName: "#cdata",
    commentPropName: "#comment",
  });
  const doc = parser.parse(text) as Node[];
  const roots = doc.filter((n) => elementName(n) !== undefined);
  if (roots.length !== 1 || localName(elementName(roots[0]!)!) !== "svg") {
    return { errors: ["root element must be <svg>"] };
  }
  const root = roots[0]!;
  const viewBox = attrs(root)["viewBox"];
  if (!viewBox || !viewBox.trim()) errors.push("missing viewBox attribute on <svg>");

  const walk = (n: Node, inStyle: boolean) => {
    const name = elementName(n);
    if (name === undefined) {
      // text / cdata / comment node
      if (inStyle) checkCss(textOf(n), "<style>", errors);
      return;
    }
    const local = localName(name).toLowerCase();
    if (local === "script") errors.push("<script> element is not allowed");
    if (local === "foreignobject") errors.push("<foreignObject> element is not allowed");
    for (const [k, v] of Object.entries(attrs(n))) {
      const ak = localName(k).toLowerCase();
      if (ak.startsWith("on")) errors.push(`event handler attribute ${k} on <${name}> is not allowed`);
      if (k === "xmlns" || k.startsWith("xmlns:")) continue; // namespace declarations, not references
      if (ak === "href") checkRef(v, `${k} on <${name}>`, errors);
      if (ak === "style" || v.includes("url(")) checkCss(v, `${k} on <${name}>`, errors);
    }
    for (const child of children(n, name)) walk(child, local === "style");
  };
  walk(root, false);
  return { viewBox, errors: [...new Set(errors)] };
}

function checkRef(v: string, where: string, errors: string[]) {
  const ref = v.trim();
  if (ref.startsWith("#")) return; // same-document fragment
  if (ALLOWED_DATA_URI.test(ref)) return;
  errors.push(`external reference not allowed in ${where}: "${truncate(ref)}"`);
}

function checkCss(css: string, where: string, errors: string[]) {
  if (IMPORT.test(css)) errors.push(`@import not allowed in ${where}`);
  for (const m of css.matchAll(URL_FN)) checkRef(m[2] ?? "", `url() in ${where}`, errors);
}

function elementName(n: Node): string | undefined {
  return Object.keys(n).find((k) => k !== ":@" && !k.startsWith("#") && !k.startsWith("?"));
}
function localName(qname: string): string {
  const i = qname.indexOf(":");
  return i === -1 ? qname : qname.slice(i + 1);
}
function attrs(n: Node): Record<string, string> {
  return (n[":@"] as Record<string, string> | undefined) ?? {};
}
function children(n: Node, name: string): Node[] {
  const c = n[name];
  return Array.isArray(c) ? (c as Node[]) : [];
}
function textOf(n: Node): string {
  const pick = (v: unknown): string =>
    typeof v === "string" ? v : Array.isArray(v) ? v.map((x) => pick(Object.values(x as Node)[0])).join("") : "";
  return pick(n["#text"] ?? n["#cdata"] ?? "");
}
function truncate(s: string): string {
  return s.length > 60 ? `${s.slice(0, 57)}...` : s;
}
