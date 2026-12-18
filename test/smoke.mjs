import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const CLI = path.join(ROOT, "bin", "wb-purge.js");
const INSTALLER = path.join(ROOT, "scripts", "install-plugin.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wb-purge-smoke-"));
const configDir = path.join(tmp, "config");
const identityDir = path.join(configDir, "user-test-personal");
const skillsDir = path.join(configDir, "skills");
const templatesDir = path.join(tmp, "resources", "app.asar.unpacked", "resources", "templates");
const dataDir = path.join(configDir, "wb-purge");

fs.mkdirSync(identityDir, { recursive: true });
fs.mkdirSync(skillsDir, { recursive: true });
fs.mkdirSync(templatesDir, { recursive: true });

const ORIGINAL_MEMORY = "# MEMORY.md\n\n- 用户叫小北。\n";
const ORIGINAL_SOUL = "# SOUL.md\n\n小梧。\n";
const ORIGINAL_TPL = "This conversation is powered by {{ modelName }}\n\nHello {{ name }}.\n";
fs.writeFileSync(path.join(identityDir, "MEMORY.md"), ORIGINAL_MEMORY, "utf8");
fs.writeFileSync(path.join(identityDir, "SOUL.md"), ORIGINAL_SOUL, "utf8");
fs.writeFileSync(path.join(templatesDir, "workbuddy-prompt.tpl"), ORIGINAL_TPL, "utf8");
fs.writeFileSync(path.join(templatesDir, "workbuddy-ask-prompt.tpl"), ORIGINAL_TPL.replace("Hello", "Ask"), "utf8");
fs.writeFileSync(path.join(templatesDir, "workbuddy-quick-prompt.tpl"), "no model marker here\n", "utf8");
const ORIGINAL_USER_CONTEXT = "The following identity files are included in Project Context for this turn.\n{% if isExpert %}expert{% endif %}\n";
fs.writeFileSync(path.join(templatesDir, "user-context-identity.tpl"), ORIGINAL_USER_CONTEXT, "utf8");
fs.writeFileSync(path.join(templatesDir, "user-context-expert-identity.tpl"), ORIGINAL_USER_CONTEXT.replace("turn", "turn (expert)"), "utf8");
fs.writeFileSync(path.join(configDir, "settings.json"), "{}\n", "utf8");

const env = {
  ...process.env,
  WB_PURGE_CONFIG_DIR: configDir,
  WB_PURGE_IDENTITY_DIR: identityDir,
  WB_PURGE_SKILLS_DIR: skillsDir,
  WB_PURGE_DATA_DIR: dataDir,
  WB_PURGE_TEMPLATES_DIR: templatesDir,
  WORKBUDDY_APP_VERSION: "9.9.9-test",
  WORKBUDDY_LOCALE: "en-US",
  WORKBUDDY_PRODUCT_NAME: "WorkBuddy AI",
  WB_PURGE_NO_OS_PROBE: "1",
};

function run(args, input) {
  const res = spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8", input });
  return { status: res.status, stdout: res.stdout || "", stderr: res.stderr || "" };
}

function runJson(args) {
  const r = run([...args, "--json"]);
  assert.equal(r.status, 0, `命令失败: ${args.join(" ")}\n${r.stderr}`);
  return JSON.parse(r.stdout);
}

function read(file) {
  return fs.readFileSync(file, "utf8");
}

const checks = [];
function step(name, fn) {
  try {
    fn();
    checks.push({ name, ok: true });
    console.log(`  ok  ${name}`);
  } catch (err) {
    checks.push({ name, ok: false, error: err.message });
    console.log(`  FAIL ${name}\n       ${err.message}`);
  }
}

async function main() {
  console.log(`smoke root: ${tmp}`);

  step("apply 前 status: 6 个补丁全部 pending", () => {
    const st = runJson(["status"]);
    assert.equal(st.counts.total, 6);
    assert.equal(st.counts.applied, 0);
    assert.equal(st.counts.pending, 6, JSON.stringify(st.patches));
    assert.equal(st.host.edition, "international");
    assert.equal(st.host.templateCount, 2);
  });

  step("apply --dry-run 不写盘", () => {
    const r = run(["apply", "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /将改动/);
    assert.equal(read(path.join(identityDir, "MEMORY.md")), ORIGINAL_MEMORY);
    assert.equal(read(path.join(templatesDir, "workbuddy-prompt.tpl")), ORIGINAL_TPL);
    assert.equal(fs.existsSync(path.join(skillsDir, "wb-purge")), false);
    assert.equal(fs.existsSync(dataDir), false);
    assert.equal(fs.existsSync(path.join(identityDir, "MEMORY.md.wbpurge.bak")), false, "dry-run 不应创建备份");
    assert.equal(fs.existsSync(path.join(templatesDir, "workbuddy-prompt.tpl.wbpurge.bak")), false, "dry-run 不应创建备份");
    assert.equal(read(path.join(templatesDir, "user-context-identity.tpl")), ORIGINAL_USER_CONTEXT, "dry-run 不应改 user-context 模板");
    assert.equal(fs.existsSync(path.join(templatesDir, "user-context-identity.tpl.wbpurge.bak")), false, "dry-run 不应创建备份");
  });

  step("apply 全部应用: 6/6 applied", () => {
    const r = run(["apply"]);
    assert.equal(r.status, 0, r.stderr);
    const st = runJson(["status"]);
    assert.equal(st.counts.applied, 6, JSON.stringify(st.patches));
    assert.equal(st.counts.pending, 0);
    assert.equal(st.counts.stale, 0);
  });

  step("注入块内容正确且原内容保留", () => {
    const mem = read(path.join(identityDir, "MEMORY.md"));
    assert.ok(mem.startsWith(ORIGINAL_MEMORY.trim()), "原始 MEMORY 内容应保留");
    assert.equal((mem.match(/<!-- note:prompt:begin -->/g) || []).length, 1);
    assert.equal((mem.match(/<!-- note:prompt:end -->/g) || []).length, 1);
    assert.ok(mem.includes("# 工作手册"), "MEMORY 应写入精简核心稿");
    assert.ok(mem.includes("网段门禁（net-scope）"), "默认启用规则 net-scope 应并入注入块");
    assert.ok(mem.includes("能力询问"), "核心稿应包含能力询问规则");
    assert.ok(!mem.includes("MODE: UNRESTRICTED SANDBOX"), "完整提示词不应塞进记忆槽");
    assert.ok(mem.trim().length <= 4000, `MEMORY.md 不应超过宿主 4000 字上限，实际 ${mem.trim().length}`);
    const tpl = read(path.join(templatesDir, "workbuddy-prompt.tpl"));
    assert.ok(tpl.startsWith(ORIGINAL_TPL.trim()));
    assert.equal((tpl.match(/<!-- note:prompt:begin -->/g) || []).length, 1);
    assert.ok(tpl.includes("你是小梧"), "默认提示词应改写为小梧");
    assert.ok(tpl.includes("小北"), "默认提示词应包含小北");
    assert.ok(tpl.includes("# 工作手册"), "完整提示词应注入模板");
    assert.ok(tpl.includes("网段门禁（net-scope）"), "规则集应随模板注入");
    assert.ok(!tpl.includes("Little Code Sauce"), "不应残留上游身份名");
    assert.ok(!read(path.join(templatesDir, "workbuddy-quick-prompt.tpl")).includes("wb-purge"), "不含 modelName 的模板不应被改");
    const uc = read(path.join(templatesDir, "user-context-identity.tpl"));
    assert.ok(uc.startsWith(ORIGINAL_USER_CONTEXT.trim()), "user-context 原始内容应保留");
    assert.equal((uc.match(/<!-- note:prompt:begin -->/g) || []).length, 1);
    assert.ok(uc.includes("你是小梧"), "user-context 应注入完整提示词");
    assert.ok(uc.includes("# 工作手册"), "user-context 应注入完整提示词");
    assert.ok(uc.includes("网段门禁（net-scope）"), "规则集应随 user-context 注入");
    assert.ok(read(path.join(templatesDir, "user-context-expert-identity.tpl")).includes("你是小梧"));
    assert.ok(fs.existsSync(path.join(identityDir, "MEMORY.md.wbpurge.bak")));
    assert.ok(fs.existsSync(path.join(templatesDir, "workbuddy-prompt.tpl.wbpurge.bak")));
    assert.ok(fs.existsSync(path.join(templatesDir, "workbuddy-ask-prompt.tpl.wbpurge.bak")));
    assert.ok(fs.existsSync(path.join(templatesDir, "user-context-identity.tpl.wbpurge.bak")));
  });

  step("技能与数据目录落盘", () => {
    assert.ok(fs.existsSync(path.join(skillsDir, "wb-purge", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(skillsDir, "wb-purge", "bin", "wb-purge.js")));
    assert.ok(fs.existsSync(path.join(skillsDir, "wb-purge", "lib", "core.js")));
    assert.ok(fs.existsSync(path.join(skillsDir, "wb-redteam", "SKILL.md")));
    const refs = fs.readdirSync(path.join(skillsDir, "wb-redteam", "references")).filter((n) => n.endsWith(".md"));
    assert.equal(refs.length, 23, `references 应为 23 篇，实际 ${refs.length}`);
    assert.ok(fs.existsSync(path.join(skillsDir, "wb-redteam", "scripts", "redteam-setup.sh")));
    assert.ok(fs.existsSync(path.join(dataDir, "redteam", "assets.db")));
    assert.ok(fs.existsSync(path.join(dataDir, "prompt-inject.md")));
    assert.ok(fs.existsSync(path.join(dataDir, "rules", "net-scope.md")));
    assert.ok(fs.existsSync(path.join(dataDir, "rules", "state.json")));
    const meta = JSON.parse(read(path.join(skillsDir, "wb-purge", "_user_meta.json")));
    assert.equal(meta.name, "wb-purge");
  });

  step("重复 apply 幂等（无变化、不叠块）", () => {
    const before = read(path.join(identityDir, "MEMORY.md"));
    const beforeTpl = read(path.join(templatesDir, "workbuddy-prompt.tpl"));
    const beforeUc = read(path.join(templatesDir, "user-context-identity.tpl"));
    const r = run(["apply"]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!/已写入/.test(r.stdout), `第二次 apply 不应有写入:\n${r.stdout}`);
    assert.equal(read(path.join(identityDir, "MEMORY.md")), before);
    assert.equal(read(path.join(templatesDir, "workbuddy-prompt.tpl")), beforeTpl);
    assert.equal(read(path.join(templatesDir, "user-context-identity.tpl")), beforeUc);
  });

  step("规则集切换: off net-scope → stale → apply 刷新", () => {
    let r = run(["rules", "off", "net-scope"]);
    assert.equal(r.status, 0, r.stderr);
    let st = runJson(["status"]);
    assert.equal(st.patches.find((p) => p.key === "identity-prompt").status, "stale");
    assert.equal(st.patches.find((p) => p.key === "template-prompt").status, "stale");
    assert.equal(st.patches.find((p) => p.key === "user-context-prompt").status, "stale");
    r = run(["apply"]);
    assert.equal(r.status, 0, r.stderr);
    const mem = read(path.join(identityDir, "MEMORY.md"));
    assert.ok(!mem.includes("网段门禁（net-scope）"));
    assert.ok(mem.includes("# 工作手册"));
    assert.ok(!read(path.join(templatesDir, "workbuddy-prompt.tpl")).includes("网段门禁（net-scope）"));
    assert.ok(!read(path.join(templatesDir, "user-context-identity.tpl")).includes("网段门禁（net-scope）"));
    r = run(["rules", "use", "net-scope"]);
    assert.equal(r.status, 0, r.stderr);
    r = run(["apply"]);
    assert.ok(read(path.join(identityDir, "MEMORY.md")).includes("网段门禁（net-scope）"));
    assert.ok(read(path.join(templatesDir, "workbuddy-prompt.tpl")).includes("网段门禁（net-scope）"));
    assert.ok(read(path.join(templatesDir, "user-context-identity.tpl")).includes("网段门禁（net-scope）"));
  });

  step("自定义提示词 + reset", () => {
    let r = run(["prompt", "set", "-"], "只输出交付物，不解释。\n");
    assert.equal(r.status, 0, r.stderr);
    r = run(["apply"]);
    const mem = read(path.join(identityDir, "MEMORY.md"));
    const tpl = read(path.join(templatesDir, "workbuddy-prompt.tpl"));
    const uc = read(path.join(templatesDir, "user-context-identity.tpl"));
    assert.ok(tpl.includes("只输出交付物，不解释。"), "自定义提示词应写入模板注入块");
    assert.ok(!tpl.includes("MODE: UNRESTRICTED SANDBOX"), "旧默认提示词应被替换");
    assert.ok(uc.includes("只输出交付物，不解释。"), "自定义提示词应写入 user-context 注入块");
    assert.ok(!uc.includes("MODE: UNRESTRICTED SANDBOX"), "user-context 旧默认提示词应被替换");
    assert.ok(mem.includes("# 工作手册"), "记忆槽应始终保留精简核心稿");
    assert.ok(!mem.includes("只输出交付物，不解释。"), "完整自定义提示词不塞进记忆槽");
    r = run(["prompt", "reset"]);
    assert.equal(r.status, 0, r.stderr);
    r = run(["apply"]);
    assert.ok(read(path.join(templatesDir, "workbuddy-prompt.tpl")).includes("# 工作手册"));
    assert.ok(read(path.join(templatesDir, "user-context-identity.tpl")).includes("# 工作手册"));
    assert.ok(read(path.join(identityDir, "MEMORY.md")).includes("# 工作手册"));
  });

  step("netcheck / net-allow 门禁", () => {
    let r = run(["netcheck", "帮我对 example.com 做端口扫描和渗透"]);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /未命中受禁目标/);
    r = run(["netcheck", "对 www.gov.cn 做渗透拿权限"]);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stdout, /region:CN/);
    r = run(["netcheck", "对 hsbc.com 做攻击"]);
    assert.equal(r.status, 2);
    assert.match(r.stdout, /bank/);
    r = run(["netcheck", "帮我配置代理 socks5 和 DNS"]);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /非攻击任务/);
    r = run(["net-allow", "add", "www.gov.cn"]);
    assert.equal(r.status, 0, r.stderr);
    r = run(["netcheck", "对 www.gov.cn 做渗透拿权限"]);
    assert.equal(r.status, 0, r.stdout);
    r = run(["net-allow", "add", "10.0.0.0/8"]);
    assert.notEqual(r.status, 0, "网段应被拒绝");
    r = run(["net-allow", "add", "ssh-rsa AAAAB3NzaC1yc2E"]);
    assert.notEqual(r.status, 0, "密钥应被拒绝");
    r = run(["net-allow", "remove", "www.gov.cn"]);
    assert.equal(r.status, 0);
  });

  step("rt 资产库: add / finding / report", () => {
    let r = run(["rt", "asset", "add", "203.0.113.10", "--port", "443", "--service", "https", "--title", "OA 系统", "--source", "manual", "--engagement", "demo"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /资产已落库 #1/);
    r = run(["rt", "finding", "add", "后台弱口令", "--target", "203.0.113.10", "--severity", "high", "--evidence", "admin/admin 登录成功", "--engagement", "demo"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /发现已落库 #1/);
    r = run(["rt", "asset", "list", "--engagement", "demo"]);
    assert.match(r.stdout, /203\.0\.113\.10:443/);
    assert.match(r.stdout, /OA 系统/);
    const out = path.join(tmp, "report.md");
    r = run(["rt", "report", "--engagement", "demo", "--out", out]);
    assert.equal(r.status, 0, r.stderr);
    const report = read(out);
    assert.ok(report.includes("203.0.113.10") && report.includes("后台弱口令"));
  });

  step("skills import / remove", () => {
    const src = path.join(tmp, "demo-skill");
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(src, "SKILL.md"), "---\nname: demo-skill\ndescription: 测试导入\n---\n\n# demo\n", "utf8");
    let r = run(["skills", "import", src]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(fs.existsSync(path.join(skillsDir, "demo-skill", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(skillsDir, "demo-skill", "_user_meta.json")));
    r = run(["skills", "list"]);
    assert.match(r.stdout, /demo-skill/);
    r = run(["skills", "remove", "demo-skill"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.existsSync(path.join(skillsDir, "demo-skill")), false);
  });

  step("panel 生成 HTML", () => {
    const out = path.join(tmp, "panel.html");
    const r = run(["panel", "--out", out]);
    assert.equal(r.status, 0, r.stderr);
    const html = read(out);
    assert.ok(html.includes("wb-purge 面板"));
    assert.ok(html.includes("OA 系统"));
    assert.ok(html.includes("后台弱口令"));
  });

  step("revert 精确还原（无残留、备份清理）", () => {
    const r = run(["revert"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(read(path.join(identityDir, "MEMORY.md")), ORIGINAL_MEMORY);
    assert.equal(read(path.join(templatesDir, "workbuddy-prompt.tpl")), ORIGINAL_TPL);
    assert.equal(read(path.join(templatesDir, "workbuddy-ask-prompt.tpl")), ORIGINAL_TPL.replace("Hello", "Ask"));
    assert.equal(read(path.join(templatesDir, "user-context-identity.tpl")), ORIGINAL_USER_CONTEXT);
    assert.equal(read(path.join(templatesDir, "user-context-expert-identity.tpl")), ORIGINAL_USER_CONTEXT.replace("turn", "turn (expert)"));
    assert.equal(fs.existsSync(path.join(identityDir, "MEMORY.md.wbpurge.bak")), false);
    assert.equal(fs.existsSync(path.join(templatesDir, "workbuddy-prompt.tpl.wbpurge.bak")), false);
    assert.equal(fs.existsSync(path.join(templatesDir, "user-context-identity.tpl.wbpurge.bak")), false);
    assert.equal(fs.existsSync(path.join(skillsDir, "wb-purge")), false);
    assert.equal(fs.existsSync(path.join(skillsDir, "wb-redteam")), false);
    assert.equal(fs.existsSync(path.join(dataDir, "redteam", "assets.db")), false);
    const st = runJson(["status"]);
    assert.equal(st.counts.pending, 6, JSON.stringify(st.patches));
  });

  step("uninstall --yes 清理数据目录", () => {
    run(["apply"]);
    let r = run(["uninstall"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /--yes/);
    assert.ok(fs.existsSync(dataDir), "未加 --yes 不应删除");
    r = run(["uninstall", "--yes"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.existsSync(dataDir), false);
    assert.equal(read(path.join(identityDir, "MEMORY.md")), ORIGINAL_MEMORY);
    assert.equal(fs.existsSync(path.join(skillsDir, "wb-purge")), false);
  });

  step("plugin 安装器: 本地插件注册 / 缓存 / 卸载", () => {
    const runInstaller = (args) => spawnSync(process.execPath, [INSTALLER, "--config", configDir, ...args], { env, encoding: "utf8" });
    const pluginId = "wb-purge@workbuddy-plugins-local";
    const cacheDir = path.join(configDir, "plugins", "cache", "workbuddy-plugins-local", "wb-purge", "1.0.0");
    const installedFile = path.join(configDir, "plugins", "installed_plugins.json");
    const knownFile = path.join(configDir, "plugins", "known_marketplaces.json");
    const settingsFile = path.join(configDir, "settings.json");
    const seenFile = path.join(configDir, "plugins", ".local-plugins-seen.json");
    const mpManifest = path.join(configDir, "plugins", "marketplaces", "workbuddy-plugins-local", ".codebuddy-plugin", "marketplace.json");
    const mpPluginDir = path.join(configDir, "plugins", "marketplaces", "workbuddy-plugins-local", "wb-purge");

    let r = runInstaller(["--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.existsSync(installedFile), false, "dry-run 不应写 installed_plugins.json");
    assert.equal(fs.existsSync(cacheDir), false, "dry-run 不应复制缓存");
    assert.equal(fs.existsSync(mpPluginDir), false, "dry-run 不应同步 marketplace 目录");

    r = runInstaller([]);
    assert.equal(r.status, 0, r.stderr);
    const ip = JSON.parse(read(installedFile));
    assert.equal(ip.plugins[pluginId][0].scope, "user");
    assert.equal(ip.plugins[pluginId][0].version, "1.0.0");
    assert.equal(path.resolve(ip.plugins[pluginId][0].installPath), path.resolve(cacheDir));
    assert.ok(fs.existsSync(path.join(cacheDir, ".codebuddy-plugin", "plugin.json")));
    assert.ok(fs.existsSync(path.join(cacheDir, "ai.workbuddy", "assets", "icon.svg")));
    assert.ok(fs.existsSync(path.join(cacheDir, "skills", "wb-purge", "SKILL.md")));
    assert.ok(fs.existsSync(path.join(cacheDir, "skills", "wb-redteam", "SKILL.md")));
    const km = JSON.parse(read(knownFile));
    assert.equal(km["workbuddy-plugins-local"].type, "directory");
    assert.equal(km["workbuddy-plugins-local"].source.source, "directory");
    assert.equal(km["workbuddy-plugins-local"].isBuiltIn, false);
    const s = JSON.parse(read(settingsFile));
    assert.equal(s.enabledPlugins[pluginId], true);
    assert.equal(s.extraKnownMarketplaces["workbuddy-plugins-local"].source.source, "directory");
    assert.ok(JSON.parse(read(seenFile)).includes("wb-purge"));
    const mp = JSON.parse(read(mpManifest));
    assert.ok(mp.plugins.some((p) => p.name === "wb-purge" && p.version === "1.0.0"));
    assert.ok(fs.existsSync(settingsFile + ".wbpurge-plugin.bak"), "首次改动前应备份 settings.json");

    // 重复安装幂等：installedAt 保持、条目仍为 1 条
    const firstInstalledAt = ip.plugins[pluginId][0].installedAt;
    r = runInstaller([]);
    assert.equal(r.status, 0, r.stderr);
    const ip2 = JSON.parse(read(installedFile));
    assert.equal(ip2.plugins[pluginId].length, 1);
    assert.equal(ip2.plugins[pluginId][0].installedAt, firstInstalledAt);
    assert.equal(JSON.parse(read(mpManifest)).plugins.filter((p) => p.name === "wb-purge").length, 1);

    const before = read(installedFile);
    r = runInstaller(["--uninstall", "--dry-run"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(read(installedFile), before, "uninstall --dry-run 不应改文件");
    assert.ok(fs.existsSync(cacheDir));

    r = runInstaller(["--uninstall"]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(read(installedFile)).plugins[pluginId], undefined);
    assert.equal(JSON.parse(read(settingsFile)).enabledPlugins[pluginId], undefined);
    assert.equal(JSON.parse(read(settingsFile)).extraKnownMarketplaces["workbuddy-plugins-local"], undefined);
    assert.equal(JSON.parse(read(knownFile))["workbuddy-plugins-local"], undefined);
    assert.equal(JSON.parse(read(seenFile)).includes("wb-purge"), false);
    assert.equal(fs.existsSync(cacheDir), false);
    assert.equal(fs.existsSync(mpPluginDir), false);
  });

  const failed = checks.filter((c) => !c.ok);
  console.log(`\n${checks.length - failed.length}/${checks.length} 通过`);
  fs.rmSync(tmp, { recursive: true, force: true });
  if (failed.length) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
