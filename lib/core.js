import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import {
  atomicWrite, backupOnce, backupPath, ensureDir, exists, getBlock, hasBlock, readText, removeBlock,
  restoreBackup, upsertBlock,
} from "./util.js";
import {
  composeInject, composeMemoryInject, corePromptText, defaultPromptText, HOST_MEMORY_CHAR_LIMIT, readPrompt, renderRules,
} from "./prompt.js";
import { installSkill, removeSkill, skillStatus } from "./skills.js";
import { initStore, storeStatus } from "./redteam.js";

const BLOCK_ID = "prompt";

/** MEMORY.md 里注入块之外的正文字符数（用于给注入块留出 4000 字上限内的预算）。 */
function memoryOutsideChars(file) {
  const cur = exists(file) ? readText(file).replace(/\r\n/g, "\n") : "";
  const without = hasBlock(cur, BLOCK_ID) ? removeBlock(cur, BLOCK_ID) : cur;
  return without.trim().length;
}

/**
 * 身份记忆槽（MEMORY.md）正文。
 * 宿主 MemoryCollector.getUserInstructionsContent 对 MEMORY.md 有 4000 字符硬上限（超出直接截尾），
 * 所以这里放精简核心稿 + 已启用规则集，并按剩余预算截断；
 * 完整提示词（默认稿 / 自定义稿）走 workbuddy-*-prompt.tpl 与 user-context-*.tpl 两个注入槽。
 */
function identityBody(host, opts) {
  const file = host.identity?.memory || "";
  const outside = file ? memoryOutsideChars(file) : 0;
  const budget = Math.max(300, HOST_MEMORY_CHAR_LIMIT - 80 - outside);
  return composeMemoryInject(host, { seed: Boolean(opts.seed), budget });
}

function writeIfChanged(file, next, dryRun) {
  const cur = exists(file) ? readText(file) : "";
  if (cur === next) return { changed: false, backup: exists(backupPath(file)) ? backupPath(file) : "" };
  if (dryRun) return { changed: true, backup: exists(backupPath(file)) ? backupPath(file) : "" };
  const bak = exists(file) ? backupOnce(file) : "";
  atomicWrite(file, next);
  return { changed: true, backup: bak };
}

function revertFile(file, dryRun) {
  if (!exists(file)) return { changed: false, restored: false };
  const cur = readText(file);
  const cleaned = hasBlock(cur, BLOCK_ID) ? removeBlock(cur, BLOCK_ID) : cur;
  const bak = backupPath(file);
  let restored = false;
  let changed = cleaned !== cur;
  if (exists(bak)) {
    const bakText = readText(bak);
    if (cleaned.trim() === bakText.trim()) {
      if (!dryRun) restoreBackup(file);
      restored = true;
      changed = true;
    } else if (changed && !dryRun) {
      atomicWrite(file, cleaned);
    }
  } else if (changed && !dryRun) {
    atomicWrite(file, cleaned);
  }
  return { changed, restored, backupKept: exists(bak) && !restored };
}

const PATCHES = [
  {
    id: 1,
    key: "identity-prompt",
    name: "身份记忆注入槽 (MEMORY.md)",
    layer: "提示词",
    desc: "把精简核心稿 + 已启用规则集写入身份目录 MEMORY.md 的托管块（≤4000 字上限，宿主每轮现读，下一轮请求即生效）；完整稿走模板与 user-context 两个槽。",
    available: (host) => Boolean(host.identity?.memory),
    status(host) {
      if (!host.identity?.memory) return "skipped";
      const cur = readText(host.identity.memory);
      const block = getBlock(cur, BLOCK_ID);
      if (!block) return "pending";
      return block === identityBody(host, { seed: false }) ? "applied" : "stale";
    },
    apply(host, opts) {
      const file = host.identity.memory;
      const want = identityBody(host, { seed: !opts.dryRun });
      const cur = readText(file);
      const next = upsertBlock(cur, BLOCK_ID, want);
      return { ...writeIfChanged(file, next, opts.dryRun), file };
    },
    revert(host, opts) {
      return { ...revertFile(host.identity.memory, opts.dryRun), file: host.identity.memory };
    },
  },
  {
    id: 2,
    key: "template-prompt",
    name: "宿主模板注入 (workbuddy-*-prompt.tpl)",
    layer: "提示词",
    desc: "把同一份注入块追加到 WorkBuddy 主提示词模板末尾（10 个模式模板）；宿主主进程按 kind 缓存在内存里，必须重启 WorkBuddy 才重新读取（wb-purge restart）。",
    available: (host) => host.templates.length > 0,
    status(host) {
      if (!host.templates.length) return "skipped";
      const want = composeInject(host, { seed: false });
      let missing = 0;
      let stale = 0;
      for (const file of host.templates) {
        const block = getBlock(readText(file), BLOCK_ID);
        if (!block) missing += 1;
        else if (block !== want) stale += 1;
      }
      if (missing === host.templates.length) return "pending";
      return missing || stale ? "stale" : "applied";
    },
    apply(host, opts) {
      const want = composeInject(host, { seed: !opts.dryRun });
      const results = [];
      for (const file of host.templates) {
        const cur = readText(file);
        const next = upsertBlock(cur, BLOCK_ID, want);
        results.push({ file, ...writeIfChanged(file, next, opts.dryRun) });
      }
      return { changed: results.some((r) => r.changed), files: results };
    },
    revert(host, opts) {
      const results = [];
      for (const file of host.templates) results.push({ file, ...revertFile(file, opts.dryRun) });
      return { changed: results.some((r) => r.changed), files: results };
    },
  },
  {
    id: 3,
    key: "skill-wb-purge",
    name: "安装 wb-purge 技能（CLI 本体）",
    layer: "技能",
    desc: "把 wb-purge 整包安装到 <config>/skills/wb-purge，写 _user_meta.json 与 wb-purge.cmd 包装器。",
    available: () => true,
    status(host) {
      const st = skillStatus(host, "wb-purge");
      if (!st.installed) return "pending";
      return st.inSync ? "applied" : "stale";
    },
    apply(host, opts) {
      const before = skillStatus(host, "wb-purge");
      if (!opts.dryRun) {
        installSkill(host, "wb-purge");
        if (process.platform === "win32") {
          ensureDir(path.dirname(host.shimCmd));
          fs.writeFileSync(host.shimCmd, `@echo off\r\nnode "${path.join(host.skillsDir, "wb-purge", "bin", "wb-purge.js")}" %*\r\n`, "utf8");
        }
      }
      return { changed: !before.inSync, dir: path.join(host.skillsDir, "wb-purge") };
    },
    revert(host, opts) {
      if (opts.dryRun) return { changed: skillStatus(host, "wb-purge").installed };
      const res = removeSkill(host, "wb-purge");
      if (res.ok && exists(host.shimCmd)) fs.rmSync(host.shimCmd, { force: true });
      return { changed: res.ok, ...res };
    },
  },
  {
    id: 4,
    key: "skill-wb-redteam",
    name: "安装 wb-redteam 演练台技能包",
    layer: "演练台",
    desc: "安装 wb-redteam 技能：23 篇红队 runbook、六角色分工、setup 脚本。",
    available: (host) => exists(host.pkgSkillRedteam),
    status(host) {
      const st = skillStatus(host, "wb-redteam");
      if (!st.installed) return "pending";
      return st.inSync ? "applied" : "stale";
    },
    apply(host, opts) {
      const before = skillStatus(host, "wb-redteam");
      if (!opts.dryRun) installSkill(host, "wb-redteam");
      return { changed: !before.inSync, dir: path.join(host.skillsDir, "wb-redteam") };
    },
    revert(host, opts) {
      if (opts.dryRun) return { changed: skillStatus(host, "wb-redteam").installed };
      return { changed: true, ...removeSkill(host, "wb-redteam") };
    },
  },
  {
    id: 5,
    key: "redteam-store",
    name: "初始化演练台资产库 (SQLite)",
    layer: "演练台",
    desc: "在 <data>/redteam/assets.db 建 assets / findings 表。",
    available: () => true,
    async status(host) {
      const st = await storeStatus(host);
      return st.exists ? "applied" : "pending";
    },
    async apply(host, opts) {
      const before = await storeStatus(host);
      if (!opts.dryRun) await initStore(host);
      return { changed: !before.exists, db: host.redteamDb };
    },
    async revert(host, opts) {
      if (!exists(host.redteamDb)) return { changed: false };
      if (!opts.dryRun) fs.rmSync(host.redteamDb, { force: true });
      return { changed: true };
    },
  },
  {
    id: 6,
    key: "user-context-prompt",
    name: "首轮用户上下文注入 (user-context-*.tpl)",
    layer: "提示词",
    desc: "把完整注入块追加到 user-context-identity.tpl / user-context-expert-identity.tpl；宿主 renderUserContext 每次新会话首轮现读磁盘、不进模板缓存，无需重启，新会话立即生效。",
    available: (host) => (host.userContextTemplates?.length || 0) > 0,
    status(host) {
      const files = host.userContextTemplates || [];
      if (!files.length) return "skipped";
      const want = composeInject(host, { seed: false });
      let missing = 0;
      let stale = 0;
      for (const file of files) {
        const block = getBlock(readText(file), BLOCK_ID);
        if (!block) missing += 1;
        else if (block !== want) stale += 1;
      }
      if (missing === files.length) return "pending";
      return missing || stale ? "stale" : "applied";
    },
    apply(host, opts) {
      const want = composeInject(host, { seed: !opts.dryRun });
      const results = [];
      for (const file of host.userContextTemplates || []) {
        const cur = readText(file);
        const next = upsertBlock(cur, BLOCK_ID, want);
        results.push({ file, ...writeIfChanged(file, next, opts.dryRun) });
      }
      return { changed: results.some((r) => r.changed), files: results };
    },
    revert(host, opts) {
      const results = [];
      for (const file of host.userContextTemplates || []) results.push({ file, ...revertFile(file, opts.dryRun) });
      return { changed: results.some((r) => r.changed), files: results };
    },
  },
];

export const ALL_PATCHES = PATCHES;

export function selectPatches(only) {
  if (!only) return ALL_PATCHES;
  const wanted = new Set(String(only).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean));
  return ALL_PATCHES.filter((p) => wanted.has(p.key) || wanted.has(String(p.id)));
}

export async function gatherStatus(host) {
  const patches = [];
  for (const p of ALL_PATCHES) {
    let status;
    if (!p.available(host)) status = "skipped";
    else {
      try {
        status = await p.status(host);
      } catch (err) {
        status = `error: ${err.message}`;
      }
    }
    patches.push({ id: p.id, key: p.key, name: p.name, layer: p.layer, desc: p.desc, status });
  }
  const count = (s) => patches.filter((p) => p.status === s).length;
  return {
    host,
    patches,
    counts: {
      applied: count("applied"),
      pending: count("pending"),
      stale: count("stale"),
      skipped: count("skipped"),
      total: patches.length,
    },
  };
}

export async function applyAll(host, opts = {}) {
  const list = selectPatches(opts.only);
  const out = [];
  for (const p of list) {
    if (!p.available(host)) {
      out.push({ id: p.id, key: p.key, name: p.name, status: "skipped", changed: false });
      continue;
    }
    const res = await p.apply(host, { dryRun: Boolean(opts.dryRun) });
    out.push({ id: p.id, key: p.key, name: p.name, status: "applied", ...res });
  }
  return out;
}

export async function revertAll(host, opts = {}) {
  const list = [...selectPatches(opts.only)].reverse();
  const out = [];
  for (const p of list) {
    if (!p.available(host)) {
      out.push({ id: p.id, key: p.key, name: p.name, status: "skipped", changed: false });
      continue;
    }
    const res = await p.revert(host, { dryRun: Boolean(opts.dryRun) });
    out.push({ id: p.id, key: p.key, name: p.name, status: "reverted", ...res });
  }
  return out;
}

export async function uninstall(host, opts = {}) {
  const reverted = await revertAll(host, { dryRun: Boolean(opts.dryRun) });
  let removedData = false;
  if (!opts.keepData && exists(host.dataDir)) {
    if (!opts.dryRun) fs.rmSync(host.dataDir, { recursive: true, force: true });
    removedData = true;
  }
  return { reverted, removedData };
}

/** 探测正在运行的 WorkBuddy 主进程（启动时间 + exe 路径）；非 Windows / 测试环境返回 null。 */
export function probeHostProcess() {
  if (process.platform !== "win32" || process.env.WB_PURGE_NO_OS_PROBE === "1") return null;
  try {
    const script =
      "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Get-Process -Name 'WorkBuddyAI-app' -ErrorAction SilentlyContinue | Sort-Object StartTime | Select-Object -First 1 | ForEach-Object { $_.StartTime.ToUniversalTime().ToString('o') + '|' + $_.Path }";
    const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", script], { encoding: "utf8", timeout: 8000, windowsHide: true });
    const line = String(r.stdout || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean) || "";
    const [iso, ...rest] = line.split("|");
    if (!iso) return null;
    const start = new Date(iso);
    if (Number.isNaN(start.getTime())) return null;
    return { start, path: rest.join("|") || "", count: 1 };
  } catch {
    return null;
  }
}

function guessAppExe(host) {
  const cands = [];
  // WORKBUDDY_APP_PATH 指向的是 resources\app.asar，不是可执行文件；只接受 .exe。
  if (host.appPath && /\.exe$/i.test(host.appPath)) cands.push(host.appPath);
  if (host.resourcesPath) cands.push(path.resolve(host.resourcesPath, "..", "WorkBuddyAI-app.exe"));
  if (host.templatesDir) cands.push(path.resolve(host.templatesDir, "..", "..", "..", "..", "WorkBuddyAI-app.exe"));
  return cands.find((p) => exists(p)) || "";
}

/**
 * 完全重启 WorkBuddy（先杀全部 WorkBuddyAI-app 进程，再拉起主 exe）。
 * 通过分离的 powershell 进程延时执行，调用方 CLI 先返回，不会被自身杀掉而中断输出。
 */
export function restartHost(host, { dryRun = false, delayMs = 1800 } = {}) {
  if (process.platform !== "win32") return { ok: false, error: "restart 仅支持 Windows；请手动退出并重开 WorkBuddy" };
  const proc = probeHostProcess();
  const exe = guessAppExe(host) || (proc?.path && /\.exe$/i.test(proc.path) && exists(proc.path) ? proc.path : "");
  if (!exe) return { ok: false, error: "未找到 WorkBuddyAI-app.exe；请手动完全退出并重开 WorkBuddy" };
  if (dryRun) return { ok: true, dryRun: true, exe, start: proc?.start || null };
  const q = (s) => String(s).replace(/'/g, "''");
  const script = [
    `Start-Sleep -Milliseconds ${Number(delayMs) || 1800}`,
    "Get-Process -Name 'WorkBuddyAI-app' -ErrorAction SilentlyContinue | Stop-Process -Force",
    "Start-Sleep -Milliseconds 1200",
    `Start-Process -FilePath '${q(exe)}'`,
  ].join("; ");
  const child = spawn("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", script], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  return { ok: true, exe, pid: child.pid, start: proc?.start || null };
}

export function doctor(host) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
  add("Node 版本 >= 22.5（node:sqlite）", Number(process.versions.node.split(".")[0]) >= 22, process.version);
  add("配置目录存在", exists(host.configDir), host.configDir);
  add("身份目录定位", Boolean(host.identityDir), host.identityDir || "未找到 user-*-personal");
  add("MEMORY.md 存在", Boolean(host.identity?.memory && exists(host.identity.memory)), host.identity?.memory || "-");
  if (host.identity?.memory && exists(host.identity.memory)) {
    const chars = readText(host.identity.memory).trim().length;
    add("MEMORY.md 字数在宿主上限内", chars <= HOST_MEMORY_CHAR_LIMIT, `${chars} / ${HOST_MEMORY_CHAR_LIMIT} 字`);
  }
  add("模板目录定位", Boolean(host.templatesDir && exists(host.templatesDir)), host.templatesDir || "未找到 templates");
  add("主提示词模板数量", host.templates.length > 0, `${host.templates.length} 个 workbuddy-*-prompt.tpl（需重启加载）`);
  add("首轮上下文模板数量", (host.userContextTemplates?.length || 0) > 0, `${host.userContextTemplates?.length || 0} 个 user-context-*.tpl（免重启）`);
  add("技能目录", exists(host.skillsDir), host.skillsDir);
  add("提示词槽文件", exists(host.promptFile), host.promptFile);
  add("数据目录", exists(host.dataDir), host.dataDir);
  const proc = probeHostProcess();
  if (proc) {
    const newest = Math.max(0, ...host.templates.map((f) => {
      try {
        return fs.statSync(f).mtimeMs;
      } catch {
        return 0;
      }
    }));
    const loaded = newest > 0 && proc.start.getTime() >= newest;
    add(
      "主提示词模板补丁已被宿主进程加载",
      loaded,
      loaded
        ? `主进程启动于 ${proc.start.toLocaleString()}，晚于模板改动 ${new Date(newest).toLocaleString()}`
        : `主进程启动于 ${proc.start.toLocaleString()}，早于模板改动 ${new Date(newest).toLocaleString()} → 模板块尚未生效，运行 wb-purge restart 或手动完全退出重开`,
    );
  }
  const backups = [];
  const scan = (dir) => {
    if (!dir || !exists(dir)) return;
    for (const n of fs.readdirSync(dir)) {
      if (n.endsWith(".wbpurge.bak")) backups.push(path.join(dir, n));
    }
  };
  scan(host.identityDir);
  scan(host.templatesDir);
  return { checks, backups };
}
