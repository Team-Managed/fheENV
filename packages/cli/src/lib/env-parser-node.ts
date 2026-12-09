function unescapeDoubleQuoted(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== "\\" || i + 1 >= raw.length) {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    switch (next) {
      case "n":
        out += "\n";
        i++;
        break;
      case "r":
        out += "\r";
        i++;
        break;
      case "t":
        out += "\t";
        i++;
        break;
      case '"':
        out += '"';
        i++;
        break;
      case "\\":
        out += "\\";
        i++;
        break;
      default:
        out += ch;
        break;
    }
  }
  return out;
}

export function parseEnvNode(raw: string): Record<string, string> {
  const result: Record<string, string> = {};
  const input = raw.replace(/\r\n?/g, "\n");
  let index = 0;

  while (index < input.length) {
    while (
      index < input.length &&
      (input[index] === " " || input[index] === "\t" || input[index] === "\n")
    ) {
      index++;
    }
    if (index >= input.length) break;

    if (input[index] === "#") {
      const newline = input.indexOf("\n", index);
      index = newline === -1 ? input.length : newline + 1;
      continue;
    }

    const lineEnd = input.indexOf("\n", index);
    const currentLineEnd = lineEnd === -1 ? input.length : lineEnd;
    const eqIdx = input.indexOf("=", index);

    if (eqIdx === -1 || eqIdx > currentLineEnd) {
      index = lineEnd === -1 ? input.length : lineEnd + 1;
      continue;
    }

    let key = input.slice(index, eqIdx).trim();
    if (key.startsWith("export ") || key.startsWith("export\t")) {
      key = key.slice("export".length).trim();
    }

    let valueStart = eqIdx + 1;
    while (
      valueStart < currentLineEnd &&
      (input[valueStart] === " " || input[valueStart] === "\t")
    ) {
      valueStart++;
    }

    let value: string;
    const quote = input[valueStart];
    if (quote === '"' || quote === "'") {
      let cursor = valueStart + 1;
      let closed = false;
      while (cursor < input.length) {
        const ch = input[cursor];
        if (quote === '"' && ch === "\\") {
          cursor += 2;
          continue;
        }
        if (ch === quote) {
          closed = true;
          break;
        }
        cursor++;
      }

      if (closed) {
        const inner = input.slice(valueStart + 1, cursor);
        value = quote === '"' ? unescapeDoubleQuoted(inner) : inner;
        const afterQuoteNewline = input.indexOf("\n", cursor + 1);
        index = afterQuoteNewline === -1 ? input.length : afterQuoteNewline + 1;
      } else {
        value = input.slice(valueStart, currentLineEnd).trim();
        index = lineEnd === -1 ? input.length : lineEnd + 1;
      }
    } else {
      const rawValue = input.slice(valueStart, currentLineEnd);
      const commentMatch = rawValue.match(/\s+#/);
      const withoutComment =
        commentMatch && commentMatch.index !== undefined
          ? rawValue.slice(0, commentMatch.index)
          : rawValue;
      value = withoutComment.trim();
      index = lineEnd === -1 ? input.length : lineEnd + 1;
    }

    if (key) {
      result[key] = value;
    }
  }

  return result;
}

export function serializeEnvNode(vars: Record<string, string>): string {
  const entries = Object.entries(vars).map(([k, v]) => {
    const needsQuotes = /[\s#"'\\\n\r\t]/.test(v);
    if (!needsQuotes) return `${k}=${v}`;
    const escaped = v
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r")
      .replace(/\t/g, "\\t");
    return `${k}="${escaped}"`;
  });
  return entries.length === 0 ? "" : `${entries.join("\n")}\n`;
}
