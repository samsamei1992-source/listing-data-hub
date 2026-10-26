/** Keep an official SVG. Set the display size to 256 and leave its viewBox alone. */
export function normalizeSvg(raw: string): string {
  const text = raw.replace(/^\uFEFF/, "").trim();
  if (!/<svg[\s>]/i.test(text)) throw new Error("not an svg");
  return text.replace(/<svg\b([^>]*)>/i, (_full, attrs: string) => {
    let next = attrs;
    if (!/viewBox=/i.test(next)) {
      const width = /width="([\d.]+)"/i.exec(next)?.[1];
      const height = /height="([\d.]+)"/i.exec(next)?.[1];
      next += width && height ? ` viewBox="0 0 ${width} ${height}"` : ` viewBox="0 0 256 256"`;
    }
    if (/width=/i.test(next)) next = next.replace(/width="[^"]*"/i, 'width="256"');
    else next += ' width="256"';
    if (/height=/i.test(next)) next = next.replace(/height="[^"]*"/i, 'height="256"');
    else next += ' height="256"';
    return `<svg${next}>`;
  });
}
