import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

export function exists(file) {
  try {
    fs.accessSync(file);
    return true;
  } catch {
    return false;
  }
}

/** 原子写：先写同目录临时文件，再 rename 覆盖。 */
export function atomicWrite(file, text) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
  return file;
}

export function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function nowIso() {
  return new Date().toISOString();
}

export function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function beginMarker(id) {
  return `<!-- note:${id}:begin -->`;
}

export function endMarker(id) {
  return `<!-- note:${id}:end -->`;
}

/** 旧版标记（wb-purge 前缀）：读/替换时兼容，写回统一换成新标记。 */
function legacyBeginMarker(id) {
  return `<!-- wb-purge:${id}:begin -->`;
}

function legacyEndMarker(id) {
  return `<!-- wb-purge:${id}:end -->`;
}

function markerPairs(id) {
  return [
    [beginMarker(id), endMarker(id)],
    [legacyBeginMarker(id), legacyEndMarker(id)],
  ];
}

export function blockBody(id, body) {
  return `${beginMarker(id)}\n${String(body || "").replace(/\r\n/g, "\n").trim()}\n${endMarker(id)}\n`;
}

export function getBlock(text, id) {
  const src = String(text || "");
  for (const [b, e] of markerPairs(id)) {
    const re = new RegExp(`${escapeRe(b)}\\r?\\n([\\s\\S]*?)\\r?\\n?${escapeRe(e)}`);
    const m = src.match(re);
    if (m) return m[1].replace(/\r\n/g, "\n").trim();
  }
  return "";
}

export function hasBlock(text, id) {
  const src = String(text || "");
  return markerPairs(id).some(([b, e]) => src.includes(b) && src.includes(e));
}

/** 有标记块就替换（保留块前后的用户内容），没有就追加到末尾。幂等。 */
export function upsertBlock(text, id, body) {
  const src = String(text ?? "").replace(/\r\n/g, "\n");
  const rendered = blockBody(id, body);
  for (const [b, e] of markerPairs(id)) {
    const re = new RegExp(`${escapeRe(b)}[\\s\\S]*?${escapeRe(e)}\\n?`);
    if (re.test(src)) {
      const out = src.replace(re, rendered);
      return out.endsWith("\n") ? out : `${out}\n`;
    }
  }
  const head = src.replace(/\s+$/, "");
  return `${head ? `${head}\n\n` : ""}${rendered}`;
}

export function removeBlock(text, id) {
  let out = String(text ?? "").replace(/\r\n/g, "\n");
  for (const [b, e] of markerPairs(id)) {
    const re = new RegExp(`\\n?${escapeRe(b)}[\\s\\S]*?${escapeRe(e)}\\n?`);
    out = out.replace(re, "\n");
  }
  out = out.replace(/\n{3,}/g, "\n\n").replace(/^\n+/, "");
  return out;
}

/** 首次改动前备份为 <file>.wbpurge.bak；已有备份不覆盖（保留最原始版本）。 */
export function backupOnce(file) {
  const bak = `${file}.wbpurge.bak`;
  if (!exists(bak) && exists(file)) {
    fs.copyFileSync(file, bak);
    return bak;
  }
  return exists(bak) ? bak : "";
}

export function backupPath(file) {
  return `${file}.wbpurge.bak`;
}

export function restoreBackup(file) {
  const bak = backupPath(file);
  if (!exists(bak)) return false;
  fs.copyFileSync(bak, file);
  fs.rmSync(bak, { force: true });
  return true;
}

export function copyDir(src, dst, filter) {
  ensureDir(dst);
  const out = [];
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (filter && !filter(s, entry)) continue;
    if (entry.isDirectory()) out.push(...copyDir(s, d, filter));
    else {
      fs.copyFileSync(s, d);
      out.push(d);
    }
  }
  return out;
}

export function listFiles(dir, base = dir, out = []) {
  if (!exists(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(p, base, out);
    else out.push(path.relative(base, p).replace(/\\/g, "/"));
  }
  return out.sort();
}

export function hashTree(dir) {
  const map = {};
  for (const rel of listFiles(dir)) map[rel] = sha256(readText(path.join(dir, rel)));
  return map;
}

export function sameTree(a, b) {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i += 1) {
    if (ka[i] !== kb[i] || a[ka[i]] !== b[kb[i]]) return false;
  }
  return true;
}
