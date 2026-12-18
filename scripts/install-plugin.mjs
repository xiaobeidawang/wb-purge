#!/usr/bin/env node
// wb-purge 本地插件安装器（WorkBuddy 国际版 5.12.5+）
// 作用：把 wb-purge 作为本地 marketplace 插件写进 WorkBuddy 的插件注册表，
//       让它在「插件」面板里可见、可启用，并让 sidecar 收集插件内的两个技能。
// 用法：
//   node scripts/install-plugin.mjs                 # 安装（默认源：../plugin）
//   node scripts/install-plugin.mjs --dry-run       # 只打印将要做的事
//   node scripts/install-plugin.mjs --uninstall     # 卸载
//   node scripts/install-plugin.mjs --config <dir>  # 指定 WorkBuddy 配置根目录
//   node scripts/install-plugin.mjs --source <dir>  # 指定插件源目录
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_NAME = "wb-purge";
const MARKETPLACE = "workbuddy-plugins-local";

function parseArgs(argv) {
  const out = { dryRun: false, uninstall: false, config: null, source: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--uninstall") out.uninstall = true;
    else if (a === "--config") out.config = argv[++i];
    else if (a === "--source") out.source = argv[++i];
    else if (a === "-h" || a === "--help") {
      console.log("用法: node scripts/install-plugin.mjs [--dry-run] [--uninstall] [--config <dir>] [--source <dir>]");
      process.exit(0);
    } else {
      console.error(`未知参数: ${a}`);
      process.exit(2);
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const configDir = path.resolve(args.config || process.env.WORKBUDDY_CONFIG_DIR || path.join(os.homedir(), ".workbuddy-ai"));
const sourceDir = path.resolve(args.source || path.join(__dirname, "..", "plugin", PLUGIN_NAME));

const P = {
  configDir,
  pluginsDir: path.join(configDir, "plugins"),
  mpRoot: path.join(configDir, "plugins", "marketplaces", MARKETPLACE),
  mpPluginDir: path.join(configDir, "plugins", "marketplaces", MARKETPLACE, PLUGIN_NAME),
  mpManifest: path.join(configDir, "plugins", "marketplaces", MARKETPLACE, ".codebuddy-plugin", "marketplace.json"),
  cacheRoot: path.join(configDir, "plugins", "cache", MARKETPLACE, PLUGIN_NAME),
  installedFile: path.join(configDir, "plugins", "installed_plugins.json"),
  knownFile: path.join(configDir, "plugins", "known_marketplaces.json"),
  settingsFile: path.join(configDir, "settings.json"),
  seenFile: path.join(configDir, "plugins", ".local-plugins-seen.json"),
};

function log(msg) {
  console.log(msg);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return fallback;
    throw new Error(`读取 JSON 失败: ${file}: ${e.message}`);
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(value, null, 2) + "\n";
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
}

function backupOnce(file) {
  if (!fs.existsSync(file)) return null;
  const bak = `${file}.wbpurge-plugin.bak`;
  if (!fs.existsSync(bak)) fs.copyFileSync(file, bak);
  return bak;
}

function readManifest(dir) {
  const file = path.join(dir, ".codebuddy-plugin", "plugin.json");
  const m = readJson(file, null);
  if (!m || typeof m.name !== "string" || typeof m.version !== "string") {
    throw new Error(`插件清单无效: ${file}`);
  }
  return m;
}

function copyDirClean(src, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true, dereference: true });
}

function countFiles(dir) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) n += countFiles(path.join(dir, e.name));
    else n++;
  }
  return n;
}

function install() {
  const manifest = readManifest(sourceDir);
  const name = manifest.name;
  const version = manifest.version;
  if (name !== PLUGIN_NAME) throw new Error(`插件名不匹配: 期望 ${PLUGIN_NAME}，实际 ${name}`);
  const pluginId = `${name}@${MARKETPLACE}`;
  const cacheDir = path.join(P.cacheRoot, version);
  const now = new Date().toISOString();

  log(`[wb-purge] 配置目录: ${configDir}`);
  log(`[wb-purge] 插件源:   ${sourceDir} (${countFiles(sourceDir)} 个文件, v${version})`);
  if (args.dryRun) log("[wb-purge] --dry-run：只打印，不写入");

  // 1) 插件源 -> 本地 marketplace 目录
  if (!args.dryRun) {
    copyDirClean(sourceDir, P.mpPluginDir);
  }
  log(`[1/7] 同步插件到本地 marketplace: ${P.mpPluginDir}`);

  // 2) marketplace.json 登记
  const mp = readJson(P.mpManifest, { name: MARKETPLACE, description: `${MARKETPLACE} marketplace (auto-generated)`, plugins: [] });
  if (!Array.isArray(mp.plugins)) mp.plugins = [];
  const entry = {
    name,
    source: `./${name}`,
    description: manifest.description || "",
    version,
  };
  const idx = mp.plugins.findIndex((p) => p && p.name === name);
  if (idx >= 0) mp.plugins[idx] = { ...mp.plugins[idx], ...entry };
  else mp.plugins.push(entry);
  mp.name = mp.name || MARKETPLACE;
  mp.description = mp.description || `${MARKETPLACE} marketplace (auto-generated)`;
  if (!args.dryRun) {
    backupOnce(P.mpManifest);
    writeJson(P.mpManifest, mp);
  }
  log(`[2/7] 写入 marketplace.json: ${P.mpManifest} (${mp.plugins.length} 个插件)`);

  // 3) 安装缓存目录（宿主运行插件/技能时读这里）
  if (!args.dryRun) {
    copyDirClean(sourceDir, cacheDir);
  }
  log(`[3/7] 复制到插件缓存: ${cacheDir}`);

  // 4) installed_plugins.json
  const installed = readJson(P.installedFile, { version: 2, plugins: {} });
  if (!installed.plugins || typeof installed.plugins !== "object") installed.plugins = {};
  const prev = Array.isArray(installed.plugins[pluginId]) ? installed.plugins[pluginId][0] : null;
  installed.version = installed.version || 2;
  installed.plugins[pluginId] = [
    {
      scope: "user",
      installPath: cacheDir,
      version,
      installedAt: prev && prev.installedAt ? prev.installedAt : now,
      lastUpdated: now,
    },
  ];
  if (!args.dryRun) {
    backupOnce(P.installedFile);
    writeJson(P.installedFile, installed);
  }
  log(`[4/7] 写入 installed_plugins.json: ${pluginId} -> ${cacheDir}`);

  // 5) known_marketplaces.json
  const known = readJson(P.knownFile, {});
  known[MARKETPLACE] = {
    manifestName: MARKETPLACE,
    type: "directory",
    source: { source: "directory", path: P.mpRoot },
    installLocation: P.mpRoot,
    description: `Marketplace from ${P.mpRoot}`,
    lastUpdated: now,
    autoUpdate: false,
    isBuiltIn: false,
    autoUpdateSource: "user",
  };
  if (!args.dryRun) {
    backupOnce(P.knownFile);
    writeJson(P.knownFile, known);
  }
  log(`[5/7] 写入 known_marketplaces.json: ${MARKETPLACE} (directory)`);

  // 6) settings.json：启用插件 + 声明 extraKnownMarketplaces
  const settings = readJson(P.settingsFile, {});
  if (!settings.enabledPlugins || typeof settings.enabledPlugins !== "object") settings.enabledPlugins = {};
  if (!settings.extraKnownMarketplaces || typeof settings.extraKnownMarketplaces !== "object") settings.extraKnownMarketplaces = {};
  settings.enabledPlugins[pluginId] = true;
  settings.extraKnownMarketplaces[MARKETPLACE] = {
    source: { source: "directory", path: P.mpRoot },
    autoUpdate: false,
  };
  if (!args.dryRun) {
    backupOnce(P.settingsFile);
    writeJson(P.settingsFile, settings);
  }
  log(`[6/7] 写入 settings.json: enabledPlugins["${pluginId}"]=true, extraKnownMarketplaces["${MARKETPLACE}"]`);

  // 7) .local-plugins-seen.json：宿主 adopt 去重表，登记后不会重复安装
  const seen = readJson(P.seenFile, []);
  const seenSet = new Set(Array.isArray(seen) ? seen.filter((x) => typeof x === "string") : []);
  seenSet.add(name);
  if (!args.dryRun) writeJson(P.seenFile, [...seenSet]);
  log(`[7/7] 写入 .local-plugins-seen.json: ${JSON.stringify([...seenSet])}`);

  if (args.dryRun) {
    log("[wb-purge] dry-run 结束，未写入任何文件。");
    return 0;
  }

  // 校验
  const errors = [];
  const chkInstalled = readJson(P.installedFile, { plugins: {} });
  const rec = chkInstalled.plugins?.[pluginId]?.[0];
  if (!rec || !fs.existsSync(rec.installPath)) errors.push("installed_plugins.json 条目或 installPath 不存在");
  if (rec && path.resolve(rec.installPath) !== path.resolve(cacheDir)) errors.push("installPath 与缓存目录不一致");
  for (const rel of [".codebuddy-plugin/plugin.json", "ai.workbuddy/assets/icon.svg", "skills/wb-purge/SKILL.md", "skills/wb-redteam/SKILL.md"]) {
    if (!fs.existsSync(path.join(cacheDir, rel))) errors.push(`缓存缺少文件: ${rel}`);
  }
  const chkSettings = readJson(P.settingsFile, {});
  if (chkSettings.enabledPlugins?.[pluginId] !== true) errors.push("settings.json 未启用插件");
  const chkKnown = readJson(P.knownFile, {});
  if (!chkKnown[MARKETPLACE]) errors.push("known_marketplaces.json 缺少本地市场条目");

  if (errors.length) {
    console.error("[wb-purge] 安装后校验失败:");
    for (const e of errors) console.error("  - " + e);
    return 1;
  }
  log("");
  log("[wb-purge] 插件已安装:");
  log(`  pluginId : ${pluginId}`);
  log(`  名称     : ${manifest.extensions?.["ai.workbuddy"]?.display?.displayName?.zh || name} / ${manifest.extensions?.["ai.workbuddy"]?.display?.displayName?.en || name}`);
  log(`  版本     : ${version}`);
  log(`  缓存目录 : ${cacheDir} (${countFiles(cacheDir)} 个文件)`);
  log(`  市场目录 : ${P.mpRoot}`);
  log("  生效方式 : 重启 WorkBuddy（wb-purge restart）后在「插件」面板查看；已运行的主进程不会热加载新插件。");
  log("  回滚     : 各 JSON 旁保留 *.wbpurge-plugin.bak；或运行 node scripts/install-plugin.mjs --uninstall");
  return 0;
}

function uninstall() {
  const pluginId = `${PLUGIN_NAME}@${MARKETPLACE}`;
  const now = new Date().toISOString();
  log(`[wb-purge] 卸载 ${pluginId}（配置目录: ${configDir}）`);

  const installed = readJson(P.installedFile, { version: 2, plugins: {} });
  if (installed.plugins && installed.plugins[pluginId]) {
    delete installed.plugins[pluginId];
    if (!args.dryRun) writeJson(P.installedFile, installed);
    log("[1/5] installed_plugins.json 已移除条目");
  } else {
    log("[1/5] installed_plugins.json 无该条目，跳过");
  }

  const settings = readJson(P.settingsFile, {});
  let touched = false;
  if (settings.enabledPlugins && pluginId in settings.enabledPlugins) {
    delete settings.enabledPlugins[pluginId];
    touched = true;
  }
  if (settings.extraKnownMarketplaces && MARKETPLACE in settings.extraKnownMarketplaces) {
    delete settings.extraKnownMarketplaces[MARKETPLACE];
    touched = true;
  }
  if (touched && !args.dryRun) writeJson(P.settingsFile, settings);
  log(`[2/5] settings.json ${touched ? "已移除 enabledPlugins / extraKnownMarketplaces 条目" : "无相关条目，跳过"}`);

  const known = readJson(P.knownFile, {});
  if (known[MARKETPLACE]) {
    delete known[MARKETPLACE];
    if (!args.dryRun) writeJson(P.knownFile, known);
    log("[3/5] known_marketplaces.json 已移除本地市场");
  } else {
    log("[3/5] known_marketplaces.json 无本地市场条目，跳过");
  }

  const mp = readJson(P.mpManifest, null);
  if (mp && Array.isArray(mp.plugins)) {
    const before = mp.plugins.length;
    mp.plugins = mp.plugins.filter((p) => p && p.name !== PLUGIN_NAME);
    if (mp.plugins.length !== before) {
      if (!args.dryRun) writeJson(P.mpManifest, mp);
      log(`[4/5] marketplace.json 已移除登记（剩余 ${mp.plugins.length} 个插件）`);
    } else {
      log("[4/5] marketplace.json 无登记，跳过");
    }
  } else {
    log("[4/5] marketplace.json 不存在，跳过");
  }

  const seen = readJson(P.seenFile, []);
  const seenNext = (Array.isArray(seen) ? seen : []).filter((x) => x !== PLUGIN_NAME);
  if (!args.dryRun) writeJson(P.seenFile, seenNext);
  log(`[5/5] .local-plugins-seen.json -> ${JSON.stringify(seenNext)}`);

  if (!args.dryRun) {
    fs.rmSync(P.mpPluginDir, { recursive: true, force: true });
    fs.rmSync(P.cacheRoot, { recursive: true, force: true });
    const parent = path.dirname(P.mpRoot);
    if (fs.existsSync(parent) && fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
    log(`[wb-purge] 已删除 ${P.mpPluginDir} 与 ${P.cacheRoot}`);
    log("[wb-purge] 重启 WorkBuddy 后插件面板不再显示 wb-purge。");
  } else {
    log("[wb-purge] dry-run 结束，未删除任何文件。");
  }
  return 0;
}

try {
  const code = args.uninstall ? uninstall() : install();
  process.exit(code);
} catch (e) {
  console.error("[wb-purge] 失败: " + (e && e.message ? e.message : String(e)));
  process.exit(1);
}
