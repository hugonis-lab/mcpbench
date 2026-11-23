import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Resolve `${ENV_VAR}` and `${ENV_VAR:-default}` references inside string values.
 */
export function interpolateEnv(value, env = process.env) {
  if (typeof value === "string") {
    return value.replace(/\$\{([A-Z0-9_]+)(?::-(.*?))?\}/gi, (_, name, fallback) => {
      const resolved = env[name];
      if (resolved !== undefined && resolved !== "") return resolved;
      return fallback !== undefined ? fallback : "";
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => interpolateEnv(item, env));
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = interpolateEnv(v, env);
    }
    return out;
  }
  return value;
}

function stripComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== "\\") inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(line[i - 1])) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

function parseScalar(raw) {
  const s = raw.trim();
  if (s === "" || s === "null" || s === "~") return null;
  if (s === "true") return true;
  if (s === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("[") && s.endsWith("]")) || (s.startsWith("{") && s.endsWith("}"))) {
    try {
      return JSON.parse(s);
    } catch {
      // Fall through to raw/unquoted string
    }
  }
  if (s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}

function splitKeyValue(text) {
  let inSingle = false;
  let inDouble = false;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && text[i - 1] !== "\\") inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === "[" || ch === "{") depth++;
      else if (ch === "]" || ch === "}") depth = Math.max(0, depth - 1);
      else if (ch === ":" && depth === 0) {
        const next = text[i + 1];
        if (next === undefined || /\s/.test(next)) {
          return [text.slice(0, i).trim(), text.slice(i + 1).trim()];
        }
      }
    }
  }
  return null;
}

/**
 * Zero-dependency YAML-subset parser supporting nested objects, lists,
 * inline JSON arrays/objects, comments, booleans, numbers, and quoted strings.
 */
export function parseYamlLite(source) {
  const rawLines = source.replace(/\r\n/g, "\n").split("\n");
  const lines = [];
  for (let idx = 0; idx < rawLines.length; idx++) {
    const cleaned = stripComment(rawLines[idx]).replace(/\s+$/, "");
    if (!cleaned.trim() || cleaned.trim() === "---" || cleaned.trim() === "...") continue;
    const indent = cleaned.length - cleaned.trimStart().length;
    lines.push({ indent, text: cleaned.trim(), lineNo: idx + 1 });
  }

  if (lines.length === 0) return {};

  let pos = 0;

  function parseBlock(minIndent) {
    const first = lines[pos];
    if (!first || first.indent < minIndent) return null;
    if (first.text.startsWith("- ") || first.text === "-") {
      return parseList(first.indent);
    }
    return parseMap(first.indent);
  }

  function parseList(baseIndent) {
    const arr = [];
    while (pos < lines.length) {
      const line = lines[pos];
      if (line.indent < baseIndent) break;
      if (line.indent > baseIndent) {
        throw new Error(`Unexpected indentation at YAML line ${line.lineNo}`);
      }
      if (!(line.text.startsWith("- ") || line.text === "-")) break;

      const rest = line.text === "-" ? "" : line.text.slice(2).trim();
      pos++;

      if (!rest) {
        arr.push(parseBlock(baseIndent + 1));
        continue;
      }

      const kv = splitKeyValue(rest);
      if (kv) {
        const [k, v] = kv;
        const key = parseScalar(k);
        const obj = {};
        if (v === "") {
          obj[key] = parseBlock(baseIndent + 2);
        } else {
          obj[key] = parseScalar(v);
        }
        // Absorb subsequent keys indented deeper than the '-' marker
        while (pos < lines.length && lines[pos].indent > baseIndent) {
          const nextLine = lines[pos];
          if (nextLine.text.startsWith("- ") || nextLine.text === "-") break;
          const nextKv = splitKeyValue(nextLine.text);
          if (!nextKv) {
            throw new Error(`Expected key: value at YAML line ${nextLine.lineNo}`);
          }
          const [nk, nv] = nextKv;
          const nextKey = parseScalar(nk);
          const keyIndent = nextLine.indent;
          pos++;
          if (nv === "") {
            obj[nextKey] = parseBlock(keyIndent + 1);
          } else {
            obj[nextKey] = parseScalar(nv);
          }
        }
        arr.push(obj);
      } else {
        arr.push(parseScalar(rest));
      }
    }
    return arr;
  }

  function parseMap(baseIndent) {
    const obj = {};
    while (pos < lines.length) {
      const line = lines[pos];
      if (line.indent < baseIndent) break;
      if (line.indent > baseIndent) {
        throw new Error(`Unexpected indentation at YAML line ${line.lineNo}`);
      }
      if (line.text.startsWith("- ") || line.text === "-") break;

      const kv = splitKeyValue(line.text);
      if (!kv) {
        throw new Error(`Invalid mapping entry at YAML line ${line.lineNo}: ${line.text}`);
      }
      const [k, v] = kv;
      const key = parseScalar(k);
      pos++;
      if (v === "") {
        obj[key] = parseBlock(baseIndent + 1);
      } else {
        obj[key] = parseScalar(v);
      }
    }
    return obj;
  }

  return parseBlock(0);
}

/**
 * Load a `.json`, `.yaml`, or `.yml` mcpbench configuration file.
 */
export async function loadConfig(filePath, env = process.env) {
  const absPath = path.resolve(filePath);
  const raw = await readFile(absPath, "utf8");
  const ext = path.extname(absPath).toLowerCase();
  let parsed;
  if (ext === ".yaml" || ext === ".yml") {
    parsed = parseYamlLite(raw);
  } else {
    parsed = JSON.parse(raw);
  }
  return {
    path: absPath,
    dir: path.dirname(absPath),
    data: interpolateEnv(parsed, env),
  };
}
