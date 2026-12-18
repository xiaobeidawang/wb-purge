import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  atomicWrite, copyDir, ensureDir, exists, listFiles, readText, sameTree, sha256, nowIso,
} from "./util.js";

/** 内置技能的「源路径 → 安装后相对路径」映射。 */
function bundledEntries(host, name) {
  if (name === "wb-purge") {
    return [
      { src: path.join(host.pkgSkillPurge, "SKILL.md"), rel: "SKILL.md" },
      { src: path.join(host.pkgRoot, "package.json"), rel: "package.json" },
      { src: path.join(host.pkgRoot, "bin"), rel: "bin" },
      { src: path.join(host.pkgRoot, "lib"), rel: "lib" },
      { src: path.join(host.pkgRoot, "assets"), rel: "assets" },
      { src: path.join(host.pkgRoot, "rules"), rel: "rules" },
    ];
  }
  if (name === "wb-redteam") {
    const root = host.pkgSkillRedteam;
    return ["SKILL.md", "references", "scripts", "assets"].map((rel) => ({ src: path.join(root, rel), rel }));
  }
  return [];
}

function readManifest(host) {
  try {
    const raw = JSON.parse(readText(host.manifestFile));
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function writeManifest(host, manifest) {
  atomicWrite(host.manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
}

function srcTree(host, name) {
  const map = {};
  for (const { src, rel } of bundledEntries(host, name)) {
    if (!exists(src)) continue;
    const st = fs.statSync(src);
    if (st.isFile()) map[rel] = sha256(readText(src));
    else {
      for (const f of listFiles(src)) map[`${rel}/${f}`] = sha256(readText(path.join(src, f)));
    }
  }
  return map;
}

function installedTree(dir, ignore = ["_user_meta.json"]) {
  const map = {};
  for (const rel of listFiles(dir)) {
    if (ignore.includes(rel)) continue;
    map[rel] = sha256(readText(path.join(dir, rel)));
  }
  return map;
}

export function skillStatus(host, name) {
  const dir = path.join(host.skillsDir, name);
  const installed = exists(dir);
  const want = srcTree(host, name);
  const have = installed ? installedTree(dir) : {};
  return { name, dir, installed, inSync: installed && sameTree(want, have), files: Object.keys(want).length };
}

export function installSkill(host, name) {
  const entries = bundledEntries(host, name);
  if (!entries.length) throw new Error(`未知的内置技能: ${name}`);
  const dir = path.join(host.skillsDir, name);
  const selfDirs = [path.resolve(host.pkgRoot), path.resolve(host.pkgSkillRedteam)];
  // 从已安装副本自身运行时（dir 就是包根 / wb-redteam 自身），不能删掉自己再复制自己。
  if (!selfDirs.includes(path.resolve(dir))) {
    fs.rmSync(dir, { recursive: true, force: true });
    ensureDir(dir);
    for (const { src, rel } of entries) {
      if (!exists(src)) continue;
      const dst = path.join(dir, rel);
      if (fs.statSync(src).isDirectory()) copyDir(src, dst);
      else {
        ensureDir(path.dirname(dst));
        fs.copyFileSync(src, dst);
      }
    }
  }
  const manifest = readManifest(host);
  atomicWrite(path.join(dir, "_user_meta.json"), `${JSON.stringify({ name, installedAt: Date.now(), source: "userImport" }, null, 2)}\n`);
  manifest[name] = { installedAt: nowIso(), source: "wb-purge", dir, files: installedTree(dir) };
  writeManifest(host, manifest);
  return { name, dir, files: Object.keys(manifest[name].files).length };
}

export function removeSkill(host, name) {
  const dir = path.join(host.skillsDir, name);
  const manifest = readManifest(host);
  const rec = manifest[name];
  if (!rec) return { ok: false, name, error: "不是 wb-purge 安装的技能，未删除" };
  fs.rmSync(dir, { recursive: true, force: true });
  delete manifest[name];
  writeManifest(host, manifest);
  return { ok: true, name };
}

export function listSkills(host) {
  const st = fs.existsSync(host.skillsDir) ? fs.statSync(host.skillsDir) : null;
  if (!st || !st.isDirectory()) return [];
  const manifest = readManifest(host);
  const out = [];
  for (const entry of fs.readdirSync(host.skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(host.skillsDir, entry.name);
    const skillFile = path.join(dir, "SKILL.md");
    if (!exists(skillFile)) continue;
    const text = readText(skillFile);
    const fm = parseFrontmatter(text);
    out.push({
      id: entry.name,
      name: fm.name || entry.name,
      description: fm.description || "",
      dir,
      managed: Boolean(manifest[entry.name]),
      source: manifest[entry.name]?.source || "user",
      inSync: bundledEntries(host, entry.name).length ? sameTree(srcTree(host, entry.name), installedTree(dir)) : null,
    });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

export function parseFrontmatter(text) {
  const m = String(text || "").match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const out = {};
  let currentKey = "";
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) {
      currentKey = kv[1];
      out[currentKey] = kv[2].trim().replace(/^["']|["']$/g, "");
    } else if (currentKey && /^\s+/.test(line)) {
      out[currentKey] = `${out[currentKey]} ${line.trim()}`.trim();
    }
  }
  return out;
}

function extractZip(zipFile, dest) {
  const unzip = spawnSync("unzip", ["-q", "-o", zipFile, "-d", dest], { encoding: "utf8" });
  if (unzip.status === 0) return { ok: true, tool: "unzip" };
  const ps = spawnSync(
    "powershell",
    ["-NoProfile", "-NonInteractive", "-Command", `Expand-Archive -LiteralPath '${zipFile.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`],
    { encoding: "utf8" },
  );
  if (ps.status === 0) return { ok: true, tool: "Expand-Archive" };
  return { ok: false, error: `解压失败: ${unzip.stderr || ps.stderr || "unzip / Expand-Archive 都不可用"}` };
}

function findSkillRoot(root) {
  if (exists(path.join(root, "SKILL.md"))) return root;
  const hits = [];
  const walk = (dir, depth) => {
    if (depth > 3) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const p = path.join(dir, entry.name);
      if (exists(path.join(p, "SKILL.md"))) hits.push({ dir: p, depth });
      else walk(p, depth + 1);
    }
  };
  walk(root, 1);
  hits.sort((a, b) => a.depth - b.depth || a.dir.localeCompare(b.dir));
  return hits[0]?.dir || "";
}

/** 通用技能导入：接受含 SKILL.md 的文件夹或 zip，落到 <config>/skills/<id>/。 */
export function importSkill(host, srcPath) {
  const abs = path.resolve(srcPath);
  if (!exists(abs)) return { ok: false, error: `路径不存在: ${abs}` };
  const st = fs.statSync(abs);
  let tmp = "";
  let root = abs;
  if (st.isFile()) {
    if (!/\.zip$/i.test(abs)) return { ok: false, error: "只支持文件夹或 .zip 压缩包" };
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wb-purge-import-"));
    const ex = extractZip(abs, tmp);
    if (!ex.ok) return { ok: false, error: ex.error };
    root = findSkillRoot(tmp);
  } else if (st.isDirectory()) {
    root = findSkillRoot(abs);
  }
  try {
    if (!root) return { ok: false, error: "没有找到 SKILL.md（压缩包或文件夹里必须有一个技能目录）" };
    const text = readText(path.join(root, "SKILL.md"));
    const fm = parseFrontmatter(text);
    let id = fm.name || (root === abs ? path.basename(abs) : path.basename(root));
    id = String(id || "").toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
    if (!id) return { ok: false, error: "无法确定技能 id（frontmatter name 为空）" };
    if (bundledEntries(host, id).length) return { ok: false, error: `技能 id 与内置技能冲突: ${id}` };
    const dst = path.join(host.skillsDir, id);
    fs.rmSync(dst, { recursive: true, force: true });
    copyDir(root, dst);
    atomicWrite(path.join(dst, "_user_meta.json"), `${JSON.stringify({ name: id, installedAt: Date.now(), source: "userImport" }, null, 2)}\n`);
    const manifest = readManifest(host);
    manifest[id] = { installedAt: nowIso(), source: "import", dir: dst, files: installedTree(dst) };
    writeManifest(host, manifest);
    return { ok: true, id, dir: dst, files: Object.keys(manifest[id].files).length };
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}
