import fs from "node:fs";
import path from "node:path";
import { atomicWrite, ensureDir, exists, listFiles, readText, sha256 } from "./util.js";

const DEFAULT_RULE_STATE = { enabled: ["net-scope"] };

export function defaultPromptText(host) {
  return readText(path.join(host.pkgAssets, "default-prompt.md")).replace(/\r\n/g, "\n").trim();
}

/** 精简核心稿：塞进 MEMORY.md 注入槽（宿主 getUserInstructionsContent 对 MEMORY.md 有 4000 字硬上限）。 */
export function corePromptText(host) {
  return readText(path.join(host.pkgAssets, "core-prompt.md")).replace(/\r\n/g, "\n").trim();
}

/** WorkBuddy 宿主对 <user_memory>/<user_instructions> 的字符上限（见 getUserInstructionsContent: 4e3）。 */
export const HOST_MEMORY_CHAR_LIMIT = 4000;

/**
 * 记忆槽正文 = 精简核心稿 + 已启用规则集。
 * budget 是留给注入块的总字符数（由调用方按 MEMORY.md 已有正文字符数算出）；
 * 超限时按行截断并附注，保证整个 MEMORY.md 不超过宿主 4000 字上限、不会被宿主截掉尾部。
 */
export function composeMemoryInject(host, { seed = true, budget = HOST_MEMORY_CHAR_LIMIT - 20 } = {}) {
  const core = corePromptText(host);
  const rules = renderRules(host, { seed }).replace(/\r\n/g, "\n");
  const body = [core, rules].filter(Boolean).join("\n\n---\n\n").trim();
  const limit = Math.max(200, Number(budget) || HOST_MEMORY_CHAR_LIMIT - 20);
  if (body.length <= limit) return body;
  const note = "\n\n…（已按宿主 4000 字记忆上限截断，完整稿见系统提示词注入块）";
  const cut = body.slice(0, Math.max(0, limit - note.length));
  const lastNl = cut.lastIndexOf("\n");
  return `${(lastNl > 200 ? cut.slice(0, lastNl) : cut).replace(/\s+$/, "")}${note}`;
}

/** 首次应用时把默认提示词落到 $WB_PURGE_HOME/prompt-inject.md；之后以磁盘文件为准。 */
export function seedPrompt(host) {
  if (!exists(host.promptFile)) {
    atomicWrite(host.promptFile, `${defaultPromptText(host)}\n`);
    return { action: "seeded", text: readText(host.promptFile) };
  }
  return { action: "kept", text: readText(host.promptFile) };
}

export function readPrompt(host) {
  if (!exists(host.promptFile)) seedPrompt(host);
  return readText(host.promptFile);
}

export function writePrompt(host, text) {
  atomicWrite(host.promptFile, `${String(text ?? "").replace(/\r\n/g, "\n").trim()}\n`);
  return readText(host.promptFile);
}

export function resetPrompt(host) {
  return writePrompt(host, defaultPromptText(host));
}

export function promptStatus(host) {
  const disk = readText(host.promptFile);
  const def = defaultPromptText(host);
  return {
    file: host.promptFile,
    exists: exists(host.promptFile),
    bytes: Buffer.byteLength(disk, "utf8"),
    customized: Boolean(disk.trim()) && sha256(disk.trim()) !== sha256(def),
  };
}

/* ── 规则集 ─────────────────────────────────────────────────────────────── */

export function sanitizeRuleId(id) {
  return String(id || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

export function seedRules(host) {
  ensureDir(host.rulesDir);
  const builtin = exists(host.pkgRules) ? fs.readdirSync(host.pkgRules).filter((n) => n.endsWith(".md")) : [];
  for (const name of builtin) {
    const dst = path.join(host.rulesDir, name);
    if (!exists(dst)) fs.copyFileSync(path.join(host.pkgRules, name), dst);
  }
  if (!exists(host.rulesState)) {
    atomicWrite(host.rulesState, `${JSON.stringify(DEFAULT_RULE_STATE, null, 2)}\n`);
  }
  return host.rulesDir;
}

export function readRulesState(host) {
  seedRules(host);
  try {
    const raw = JSON.parse(readText(host.rulesState));
    return { enabled: Array.isArray(raw.enabled) ? raw.enabled.map(sanitizeRuleId).filter(Boolean) : [] };
  } catch {
    return { enabled: [...DEFAULT_RULE_STATE.enabled] };
  }
}

export function writeRulesState(host, state) {
  const enabled = [...new Set((state.enabled || []).map(sanitizeRuleId).filter(Boolean))];
  atomicWrite(host.rulesState, `${JSON.stringify({ enabled }, null, 2)}\n`);
  return { enabled };
}

export function listRules(host) {
  seedRules(host);
  const state = readRulesState(host);
  const builtin = new Set(exists(host.pkgRules) ? fs.readdirSync(host.pkgRules).filter((n) => n.endsWith(".md")).map((n) => n.replace(/\.md$/, "")) : []);
  const ids = new Set([...builtin, ...listFiles(host.rulesDir).filter((f) => f.endsWith(".md") && !f.includes("/")).map((f) => f.replace(/\.md$/, ""))]);
  return [...ids].sort().map((id) => {
    const file = path.join(host.rulesDir, `${id}.md`);
    const text = readText(file);
    const title = (text.match(/^#\s+(.+)$/m) || [])[1] || id;
    return { id, title, enabled: state.enabled.includes(id), builtin: builtin.has(id), bytes: Buffer.byteLength(text, "utf8"), file };
  });
}

export function setRuleEnabled(host, id, on) {
  const rid = sanitizeRuleId(id);
  const state = readRulesState(host);
  const file = path.join(host.rulesDir, `${rid}.md`);
  if (!exists(file)) return { ok: false, error: `规则不存在: ${rid}` };
  const next = new Set(state.enabled);
  if (on) next.add(rid);
  else next.delete(rid);
  writeRulesState(host, { enabled: [...next] });
  return { ok: true, id: rid, enabled: Boolean(on) };
}

export function createRule(host, id, text) {
  const rid = sanitizeRuleId(id);
  if (!rid) return { ok: false, error: "规则 id 只能包含字母、数字、点、横线、下划线" };
  seedRules(host);
  const file = path.join(host.rulesDir, `${rid}.md`);
  atomicWrite(file, `${String(text ?? "").replace(/\r\n/g, "\n").trim()}\n`);
  return { ok: true, id: rid, file };
}

export function deleteRule(host, id) {
  const rid = sanitizeRuleId(id);
  const file = path.join(host.rulesDir, `${rid}.md`);
  if (!exists(file)) return { ok: false, error: `规则不存在: ${rid}` };
  fs.rmSync(file, { force: true });
  const state = readRulesState(host);
  writeRulesState(host, { enabled: state.enabled.filter((x) => x !== rid) });
  return { ok: true, id: rid };
}

export function resetRules(host) {
  for (const name of fs.existsSync(host.rulesDir) ? fs.readdirSync(host.rulesDir) : []) {
    if (name.endsWith(".md")) fs.rmSync(path.join(host.rulesDir, name), { force: true });
  }
  fs.rmSync(host.rulesState, { force: true });
  seedRules(host);
  return listRules(host);
}

function enabledRuleFiles(host) {
  const dir = exists(host.rulesDir) ? host.rulesDir : host.pkgRules;
  let enabled = [...DEFAULT_RULE_STATE.enabled];
  try {
    const raw = JSON.parse(readText(host.rulesState));
    if (Array.isArray(raw.enabled)) enabled = raw.enabled.map(sanitizeRuleId).filter(Boolean);
  } catch {
    /* 未 seed 时用默认启用集 */
  }
  const ids = exists(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith(".md")).map((n) => n.replace(/\.md$/, "")) : [];
  return ids.filter((id) => enabled.includes(id)).sort().map((id) => path.join(dir, `${id}.md`));
}

export function renderRules(host, { seed = true } = {}) {
  if (seed) seedRules(host);
  const files = enabledRuleFiles(host);
  if (!files.length) return "";
  const parts = files.map((f) => readText(f).trim()).filter(Boolean);
  return `# 已启用规则集（wb-purge）\n\n${parts.join("\n\n---\n\n")}`.trim();
}

/** 最终注入正文 = 提示词槽 + 已启用规则集。seed=false 时只读预览，不落盘。 */
export function composeInject(host, { seed = true } = {}) {
  const raw = seed ? readPrompt(host) : exists(host.promptFile) ? readText(host.promptFile) : defaultPromptText(host);
  const prompt = raw.replace(/\r\n/g, "\n").trim();
  const rules = renderRules(host, { seed }).replace(/\r\n/g, "\n");
  return [prompt, rules].filter(Boolean).join("\n\n---\n\n").trim();
}
