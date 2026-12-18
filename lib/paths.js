import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGE_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

function safeStat(p) {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

function pickIdentityDir(configDir, explicit) {
  if (explicit) return explicit;
  const st = safeStat(configDir);
  if (!st || !st.isDirectory()) return "";
  const cands = [];
  for (const entry of fs.readdirSync(configDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^user-.*-personal$/.test(entry.name)) continue;
    const dir = path.join(configDir, entry.name);
    const mem = safeStat(path.join(dir, "MEMORY.md"));
    const soul = safeStat(path.join(dir, "SOUL.md"));
    if (!mem && !soul) continue;
    cands.push({ dir, mtime: Math.max(mem?.mtimeMs || 0, soul?.mtimeMs || 0) });
  }
  cands.sort((a, b) => b.mtime - a.mtime);
  return cands[0]?.dir || "";
}

function listTemplates(templatesDir) {
  const st = safeStat(templatesDir);
  if (!st || !st.isDirectory()) return [];
  return fs
    .readdirSync(templatesDir)
    .filter((n) => /^workbuddy-(?:.*-)?prompt\.tpl$/.test(n))
    .filter((n) => {
      try {
        return fs.readFileSync(path.join(templatesDir, n), "utf8").includes("modelName");
      } catch {
        return false;
      }
    })
    .sort()
    .map((n) => path.join(templatesDir, n));
}

/**
 * 首轮用户上下文模板（user-context-identity.tpl / user-context-expert-identity.tpl）。
 * 宿主 PromptRendererImpl.renderUserContext 每次现读磁盘、不走模板缓存，改完新会话首轮即生效；
 * 而 workbuddy-*-prompt.tpl 会被 templateTextByKind 缓存在主进程内存里，必须重启才重新读取。
 */
function listUserContextTemplates(templatesDir) {
  const st = safeStat(templatesDir);
  if (!st || !st.isDirectory()) return [];
  return fs
    .readdirSync(templatesDir)
    .filter((n) => /^user-context-(?:expert-)?identity\.tpl$/.test(n))
    .sort()
    .map((n) => path.join(templatesDir, n));
}

/**
 * 识别当前 WorkBuddy 宿主面。全部支持 env 覆盖，测试用临时目录即可整套跑通。
 */
export function detectHost(env = process.env) {
  const configDir = env.WB_PURGE_CONFIG_DIR || env.WORKBUDDY_CONFIG_DIR || path.join(os.homedir(), ".workbuddy-ai");
  const dataDir = env.WB_PURGE_DATA_DIR || path.join(configDir, "wb-purge");
  const skillsDir = env.WB_PURGE_SKILLS_DIR || path.join(configDir, "skills");
  const identityDir = pickIdentityDir(configDir, env.WB_PURGE_IDENTITY_DIR || "");
  const resourcesPath = env.WORKBUDDY_RESOURCES_PATH || "";
  const version = env.WORKBUDDY_APP_VERSION || "";
  const locale = env.WORKBUDDY_LOCALE || "";
  const edition = /^en/i.test(locale) ? "international" : "cn";

  let templatesDir = env.WB_PURGE_TEMPLATES_DIR || "";
  if (!templatesDir && resourcesPath) {
    templatesDir = path.join(resourcesPath, "app.asar.unpacked", "resources", "templates");
  }
  const templates = listTemplates(templatesDir);
  const userContextTemplates = listUserContextTemplates(templatesDir);
  const identity = identityDir
    ? {
        dir: identityDir,
        memory: path.join(identityDir, "MEMORY.md"),
        soul: path.join(identityDir, "SOUL.md"),
        identity: path.join(identityDir, "IDENTITY.md"),
        user: path.join(identityDir, "USER.md"),
      }
    : null;

  // 安装后的副本（<config>/skills/wb-purge）根目录自带 SKILL.md；工作区源码则在 skills/wb-purge 下。
  const installedLayout = fs.existsSync(path.join(PACKAGE_ROOT, "SKILL.md"));
  const pkgSkillPurge = installedLayout ? PACKAGE_ROOT : path.join(PACKAGE_ROOT, "skills", "wb-purge");
  let pkgSkillRedteam = path.join(PACKAGE_ROOT, "skills", "wb-redteam");
  if (!fs.existsSync(pkgSkillRedteam)) {
    const sibling = path.join(skillsDir, "wb-redteam");
    if (fs.existsSync(path.join(sibling, "SKILL.md"))) pkgSkillRedteam = sibling;
  }

  return {
    configDir,
    dataDir,
    skillsDir,
    identityDir,
    identity,
    resourcesPath,
    templatesDir,
    templates,
    userContextTemplates,
    version,
    locale,
    edition,
    product: env.WORKBUDDY_PRODUCT_NAME || env.WORKBUDDY_APP_NAME || "WorkBuddy AI",
    appPath: env.WORKBUDDY_APP_PATH || "",
    promptFile: path.join(dataDir, "prompt-inject.md"),
    rulesDir: path.join(dataDir, "rules"),
    rulesState: path.join(dataDir, "rules", "state.json"),
    allowFile: path.join(dataDir, "net-scope-allow.txt"),
    redteamDir: path.join(dataDir, "redteam"),
    redteamDb: path.join(dataDir, "redteam", "assets.db"),
    manifestFile: path.join(dataDir, "installed-skills.json"),
    panelFile: path.join(dataDir, "panel.html"),
    shimCmd: path.join(dataDir, "wb-purge.cmd"),
    pkgRoot: PACKAGE_ROOT,
    pkgSkillPurge,
    pkgSkillRedteam,
    pkgAssets: path.join(PACKAGE_ROOT, "assets"),
    pkgRules: path.join(PACKAGE_ROOT, "rules"),
  };
}

/** 写入 PATH 友好的 cmd 包装器（仅 Windows 用得到，其他平台写 sh）。 */
export function writeShim(host) {
  const bin = path.join(host.skillsDir, "wb-purge", "bin", "wb-purge.js");
  if (process.platform === "win32") {
    const text = `@echo off\r\nnode "${bin}" %*\r\n`;
    fs.mkdirSync(path.dirname(host.shimCmd), { recursive: true });
    fs.writeFileSync(host.shimCmd, text, "utf8");
    return host.shimCmd;
  }
  const sh = path.join(host.dataDir, "wb-purge");
  fs.mkdirSync(path.dirname(sh), { recursive: true });
  fs.writeFileSync(sh, `#!/bin/sh\nexec node "${bin}" "$@"\n`, { encoding: "utf8", mode: 0o755 });
  return sh;
}
