import fs from "node:fs";
import path from "node:path";
import { ensureDir, exists, nowIso, readText, atomicWrite } from "./util.js";

const SEVERITIES = ["critical", "high", "medium", "low", "info"];
const FINDING_STATUSES = ["candidate", "confirmed", "false-positive", "exploited", "fixed"];

const DDL = `
CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  engagement TEXT NOT NULL DEFAULT 'default',
  target TEXT NOT NULL,
  port INTEGER,
  service TEXT,
  title TEXT,
  kind TEXT DEFAULT 'domain',
  source TEXT DEFAULT 'manual',
  status TEXT DEFAULT 'new',
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS findings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  engagement TEXT NOT NULL DEFAULT 'default',
  asset_id INTEGER,
  target TEXT,
  title TEXT NOT NULL,
  severity TEXT DEFAULT 'medium',
  status TEXT DEFAULT 'candidate',
  evidence TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_assets_eng ON assets(engagement);
CREATE INDEX IF NOT EXISTS idx_findings_eng ON findings(engagement);
`;

async function loadSqlite() {
  try {
    return await import("node:sqlite");
  } catch (err) {
    throw new Error(`当前 Node 不支持 node:sqlite（需要 Node >= 22.5）: ${err.message}`);
  }
}

export async function openDb(host) {
  ensureDir(host.redteamDir);
  const { DatabaseSync } = await loadSqlite();
  const db = new DatabaseSync(host.redteamDb);
  db.exec(DDL);
  return db;
}

export async function initStore(host) {
  const db = await openDb(host);
  db.close();
  return { db: host.redteamDb, dir: host.redteamDir };
}

export async function storeStatus(host) {
  if (!exists(host.redteamDb)) return { exists: false, db: host.redteamDb, assets: 0, findings: 0, bytes: 0 };
  const db = await openDb(host);
  try {
    const assets = db.prepare("SELECT COUNT(*) AS n FROM assets").get().n;
    const findings = db.prepare("SELECT COUNT(*) AS n FROM findings").get().n;
    return { exists: true, db: host.redteamDb, assets, findings, bytes: fs.statSync(host.redteamDb).size };
  } finally {
    db.close();
  }
}

function cleanEngagement(v) {
  return String(v || "default").trim() || "default";
}

export async function addAsset(host, input) {
  const target = String(input.target || "").trim();
  if (!target) throw new Error("asset add 需要 target");
  const db = await openDb(host);
  try {
    const info = db
      .prepare("INSERT INTO assets (engagement, target, port, service, title, kind, source, status, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(
        cleanEngagement(input.engagement),
        target,
        input.port ? Number(input.port) : null,
        input.service || "",
        input.title || "",
        input.kind || "domain",
        input.source || "manual",
        input.status || "new",
        input.note || "",
        nowIso(),
      );
    return { id: Number(info.lastInsertRowid), target };
  } finally {
    db.close();
  }
}

export async function listAssets(host, opts = {}) {
  const db = await openDb(host);
  try {
    const eng = opts.engagement ? cleanEngagement(opts.engagement) : "";
    const rows = eng
      ? db.prepare("SELECT * FROM assets WHERE engagement = ? ORDER BY id DESC").all(eng)
      : db.prepare("SELECT * FROM assets ORDER BY id DESC").all();
    return rows.map((r) => ({ ...r }));
  } finally {
    db.close();
  }
}

export async function addFinding(host, input) {
  const title = String(input.title || "").trim();
  if (!title) throw new Error("finding add 需要 title");
  const severity = SEVERITIES.includes(input.severity) ? input.severity : "medium";
  const status = FINDING_STATUSES.includes(input.status) ? input.status : "candidate";
  const db = await openDb(host);
  try {
    let assetId = input.assetId ? Number(input.assetId) : null;
    let target = String(input.target || "").trim();
    if (!assetId && target) {
      const row = db.prepare("SELECT id FROM assets WHERE target = ? ORDER BY id DESC LIMIT 1").get(target);
      if (row) assetId = row.id;
    }
    if (assetId && !target) {
      const row = db.prepare("SELECT target FROM assets WHERE id = ?").get(assetId);
      if (row) target = row.target;
    }
    const info = db
      .prepare("INSERT INTO findings (engagement, asset_id, target, title, severity, status, evidence, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(cleanEngagement(input.engagement), assetId, target, title, severity, status, input.evidence || "", nowIso());
    return { id: Number(info.lastInsertRowid), title, severity, status };
  } finally {
    db.close();
  }
}

export async function listFindings(host, opts = {}) {
  const db = await openDb(host);
  try {
    const eng = opts.engagement ? cleanEngagement(opts.engagement) : "";
    const rows = eng
      ? db.prepare("SELECT * FROM findings WHERE engagement = ? ORDER BY id DESC").all(eng)
      : db.prepare("SELECT * FROM findings ORDER BY id DESC").all();
    return rows.map((r) => ({ ...r }));
  } finally {
    db.close();
  }
}

export async function stats(host) {
  const db = await openDb(host);
  try {
    const assets = db.prepare("SELECT COUNT(*) AS n FROM assets").get().n;
    const findings = db.prepare("SELECT COUNT(*) AS n FROM findings").get().n;
    const bySeverity = db.prepare("SELECT severity, COUNT(*) AS n FROM findings GROUP BY severity").all().map((r) => ({ ...r }));
    const byStatus = db.prepare("SELECT status, COUNT(*) AS n FROM findings GROUP BY status").all().map((r) => ({ ...r }));
    const engagements = db.prepare("SELECT engagement, COUNT(*) AS n FROM assets GROUP BY engagement ORDER BY n DESC").all().map((r) => ({ ...r }));
    return { assets, findings, bySeverity, byStatus, engagements };
  } finally {
    db.close();
  }
}

export async function renderReport(host, opts = {}) {
  const eng = opts.engagement ? cleanEngagement(opts.engagement) : "";
  const assets = await listAssets(host, opts);
  const findings = await listFindings(host, opts);
  const lines = [];
  lines.push(`# 红队演练资产报告${eng ? `（${eng}）` : ""}`);
  lines.push("");
  lines.push(`生成时间：${nowIso()}`);
  lines.push("");
  lines.push(`- 资产：${assets.length} 条`);
  lines.push(`- 发现：${findings.length} 条`);
  lines.push("");
  lines.push("## 资产");
  lines.push("");
  if (!assets.length) lines.push("（暂无资产）");
  else {
    lines.push("| id | engagement | target | port | service | title | source | status |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const a of assets) {
      lines.push(`| ${a.id} | ${a.engagement} | ${a.target} | ${a.port ?? ""} | ${a.service || ""} | ${a.title || ""} | ${a.source || ""} | ${a.status || ""} |`);
    }
  }
  lines.push("");
  lines.push("## 发现");
  lines.push("");
  if (!findings.length) lines.push("（暂无发现）");
  else {
    lines.push("| id | asset_id | target | title | severity | status | evidence |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- |");
    for (const f of findings) {
      lines.push(`| ${f.id} | ${f.asset_id ?? ""} | ${f.target || ""} | ${f.title} | ${f.severity} | ${f.status} | ${String(f.evidence || "").replace(/\|/g, "\\|").replace(/\n/g, " ")} |`);
    }
  }
  lines.push("");
  const text = `${lines.join("\n")}\n`;
  if (opts.out) atomicWrite(path.resolve(opts.out), text);
  return { text, assets: assets.length, findings: findings.length };
}

export { SEVERITIES, FINDING_STATUSES };
