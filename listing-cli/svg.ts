// Deliberately restricted static SVG subset for logos. Unsupported artwork should be rasterized.
import { XMLParser, XMLValidator } from "fast-xml-parser";
export type SvgInfo = { viewBox?: string; errors: string[] };
type Node = Record<string, unknown>;
const ELEMENTS = new Set(
  "svg g defs path rect circle ellipse line polyline polygon text tspan title desc linearGradient radialGradient stop clipPath mask pattern use image symbol".split(
    " ",
  ),
);
const ATTRS = new Set(
  "id class viewBox width height x y x1 x2 y1 y2 cx cy r rx ry d points transform fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset opacity clip-path clip-rule mask color offset stop-color stop-opacity gradientUnits gradientTransform spreadMethod fx fy fr patternUnits patternContentUnits patternTransform preserveAspectRatio text-anchor dominant-baseline font-family font-size font-weight font-style letter-spacing word-spacing dx dy rotate textLength lengthAdjust href xlink:href xmlns xmlns:xlink xml:space style role aria-label aria-hidden".split(
    " ",
  ),
);
const CSS_PROPERTIES = new Set(
  "fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray stroke-dashoffset opacity clip-path clip-rule mask color stop-color stop-opacity text-anchor dominant-baseline font-family font-size font-weight font-style letter-spacing word-spacing".split(
    " ",
  ),
);
const DATA = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i;

export function checkSvg(source: string): SvgInfo {
  const errors: string[] = [];
  if (Buffer.byteLength(source, "utf8") > 512 * 1024)
    return { errors: ["SVG must be at most 512 KiB"] };
  if (/<!DOCTYPE|<!ENTITY/i.test(source))
    return { errors: ["DOCTYPE/ENTITY declarations are not allowed"] };
  // Only an XML declaration is allowed, never stylesheet or other processing instructions.
  if (/<\?(?!xml\s)/i.test(source))
    return { errors: ["processing instructions are not allowed"] };
  const valid = XMLValidator.validate(source);
  if (valid !== true)
    return { errors: [`not well-formed XML: ${valid.err.msg}`] };
  const parser = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: "",
    processEntities: true,
    parseTagValue: false,
    parseAttributeValue: false,
    cdataPropName: "#cdata",
    commentPropName: "#comment",
  });
  let doc: Node[];
  try {
    doc = parser.parse(source) as Node[];
  } catch (e) {
    return { errors: [`SVG parse failed: ${(e as Error).message}`] };
  }
  const element = (n: Node) =>
    Object.keys(n).find(
      (k) => k !== ":@" && !k.startsWith("#") && !k.startsWith("?"),
    );
  const roots = doc.filter((n) => element(n) !== undefined);
  if (roots.length !== 1 || element(roots[0]!) !== "svg")
    return { errors: ["root element must be <svg>"] };
  const attrs = (n: Node) => (n[":@"] ?? {}) as Record<string, string>;
  const root = roots[0]!;
  const viewBox = attrs(root).viewBox;
  const box = viewBox
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  if (
    !box ||
    box.length !== 4 ||
    !box.every(Number.isFinite) ||
    box[2]! <= 0 ||
    box[3]! <= 0
  )
    errors.push(
      "viewBox must contain four finite numbers with positive width/height",
    );
  const ref = (value: string) => {
    if (/^#[A-Za-z_][\w.:-]*$/.test(value.trim()) || DATA.test(value.trim()))
      return;
    errors.push("external or unsupported reference is not allowed");
  };
  const css = (value: string) => {
    // Reject escapes/comments/at-rules rather than pretending regex is a CSS parser.
    if (/[\\@{}]|\/\*/.test(value)) {
      errors.push("CSS escapes, comments and at-rules are not allowed");
      return;
    }
    const remaining = value.replace(
      /url\(\s*(['"]?)(.*?)\1\s*\)/gi,
      (_match, _quote, target: string) => {
        ref(target);
        return "";
      },
    );
    if (/url\s*\(/i.test(remaining)) errors.push("malformed CSS URL reference");
  };
  let count = 0;
  const walk = (node: Node, depth: number) => {
    if (++count > 10000 || depth > 64)
      throw new Error("SVG exceeds node/depth limits");
    const name = element(node);
    if (!name) return;
    if (!ELEMENTS.has(name))
      errors.push(`<${name}> is not in the static SVG allowlist`);
    for (const [key, value] of Object.entries(attrs(node))) {
      if (!ATTRS.has(key)) errors.push(`attribute ${key} is not allowed`);
      if (key === "xmlns" && value !== "http://www.w3.org/2000/svg")
        errors.push("invalid SVG namespace");
      if (key === "xmlns:xlink" && value !== "http://www.w3.org/1999/xlink")
        errors.push("invalid xlink namespace");
      if (key === "href" || key === "xlink:href") ref(value);
      else if (key === "style") {
        css(value);
        for (const declaration of value.split(";").filter((x) => x.trim())) {
          const colon = declaration.indexOf(":");
          if (
            colon < 0 ||
            !CSS_PROPERTIES.has(
              declaration.slice(0, colon).trim().toLowerCase(),
            )
          )
            errors.push("unsupported inline CSS property");
        }
      } else if (key !== "xmlns" && key !== "xmlns:xlink") css(value);
    }
    const children = node[name];
    if (Array.isArray(children))
      for (const child of children) walk(child as Node, depth + 1);
  };
  try {
    walk(root, 0);
  } catch (e) {
    errors.push((e as Error).message);
  }
  return { viewBox, errors: [...new Set(errors)] };
}
