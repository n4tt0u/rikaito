
/* Local change by rikaito (MIT): replace the entity decoder. See third-party/mermaid/decoder/. */
function E(input) {
  // "p" is the surrounding package's existing control-character filter.
  const source = input.replace(p, "");
  const word = /[A-Za-z0-9_]/;
  let cursor = 0;
  let output = "";
  while (cursor < source.length) {
    const marker = source.indexOf("&#", cursor);
    if (marker < 0) break;
    const first = marker + 2;
    let end = first;
    while (end < source.length && word.test(source[end])) end++;
    if (end === first) {
      output += source.slice(cursor, first);
      cursor = first;
      continue;
    }
    // Preserve numeric coercion and one UTF-16 code unit, not Unicode scalar decoding.
    const unit = Number(source.slice(first, end)) & 0xffff;
    output += source.slice(cursor, marker) + String.fromCodePoint(unit);
    cursor = source[end] === ";" ? end + 1 : end;
  }
  return output + source.slice(cursor);
}
