#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { detectHost } from "../lib/paths.js";
import * as core from "../lib/core.js";
import * as prompt from "../lib/prompt.js";
import * as skills from "../lib/skills.js";
import * as net from "../lib/net-scope.js";
import * as rt from "../lib/redteam.js";
import { renderPanel } from "../lib/panel.js";
import { exists, readText } from "../lib/util.js";

const argv = process.argv.slice(2);
const cmd = argv[0] || "help";
const flags = {};
const pos = [];
for (let i = 1; i < argv.length; i += 1) {
  const a = argv[i];
  if (a.startsWith("--")) {
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[key] = next;
      i += 1;
    } else flags[key] = true;
  } else pos.push(a);
}

const host = detectHost();

function wide(ch) {
  const code = ch.codePointAt(0);
  return (code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe6f) || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x1f300 && code <= 0x1faff);
}

function width(s) {
  let w = 0;
  for (const ch of String(s)) w += wide(ch) ? 2 : 1;
  return w;
}

function pad(s, n) {
  const str = String(s);
  const diff = n - width(str);
  return diff > 0 ? str + " ".repeat(diff) : str;
}

function table(rows, headers) {
  const all = [headers, ...rows];
  const widths = headers.map((_, c) => Math.max(...all.map((r) => width(r[c] ?? ""))));
  const line = (r) => r.map((v, c) => pad(v ?? "", widths[c])).join("  ").replace(/\s+$/, "");
  return [line(headers), widths.map((w) => "-".repeat(w)).join("  "), ...rows.map(line)].join("\n");
}

const MARK = { applied: "✓", pending: "✗", stale: "~", skipped: "·" };

function readInput(arg) {
  if (!arg || arg === "-") return fs.readFileSync(0, "utf8");
  return readText(path.resolve(arg));
}

function hostSummary() {
  return {
    product: host.product,
    version: host.version,
    edition: host.edition,
    locale: host.locale,
    configDir: host.configDir,
    dataDir: host.dataDir,
    identityDir: host.identityDir,
    templatesDir: host.templatesDir,
    templateCount: host.templates.length,
    skillsDir: host.skillsDir,
    promptFile: host.promptFile,
  };
}

async function cmdStatus() {
  const st = await core.gatherStatus(host);
  const ps = prompt.promptStatus(host);
  if (flags.json) {
    console.log(JSON.stringify({ host: hostSummary(), prompt: ps, counts: st.counts, patches: st.patches }, null, 2));
    return;
  }
  console.log("wb-purge 状态 / Status");
  console.log(`  宿主        ${host.product} ${host.version} · ${host.edition} (${host.locale || "-"})`);
  console.log(`  配置目录    ${host.configDir}`);
  console.log(`  数据目录    ${host.dataDir}`);
  console.log(`  身份目录    ${host.identityDir || "未定位"}`);
  console.log(`  模板目录    ${host.templatesDir || "未定位"} (${host.templates.length} 个 workbuddy-*-prompt.tpl, ${host.userContextTemplates.length} 个 user-context-*.tpl)`);
  console.log(`  技能目录    ${host.skillsDir}`);
  console.log(`  提示词槽    ${host.promptFile} (${ps.bytes} B, ${ps.exists ? (ps.customized ? "已自定义" : "默认") : "尚未落盘"})`);
  console.log(`  补丁        ${st.counts.applied}/${st.counts.total} 已应用, ${st.counts.pending} 待应用, ${st.counts.stale} 待刷新, ${st.counts.skipped} 跳过`);
  console.log("");
  for (const p of st.patches) {
    const mark = MARK[p.status] || "!";
    console.log(`  ${mark} [#${p.id}] ${pad(p.name, 40)} ${pad(p.layer, 6)} ${p.status}`);
  }
  if (st.counts.pending || st.counts.stale) console.log("\n  下一步: wb-purge apply  （先看清单可加 --dry-run）");
}

async function cmdApply(dryRun) {
  console.log(dryRun ? "wb-purge apply --dry-run（只预演，不写盘）" : "wb-purge apply");
  const results = await core.applyAll(host, { dryRun, only: flags.only });
  for (const r of results) {
    const tail = r.status === "skipped" ? "跳过（宿主面缺失）" : r.changed ? (dryRun ? "将改动" : "已写入") : "无变化";
    console.log(`  [#${r.id}] ${pad(r.name, 40)} ${tail}`);
  }
  if (!dryRun) {
    const st = await core.gatherStatus(host);
    console.log(`\n  完成: ${st.counts.applied}/${st.counts.total} 已应用, ${st.counts.pending} 待应用, ${st.counts.stale} 待刷新, ${st.counts.skipped} 跳过`);
    console.log("  生效时机:");
    console.log("    · MEMORY.md 注入槽      下一轮请求即生效（精简核心稿，≤4000 字宿主上限）");
    console.log("    · user-context 注入槽   新会话首轮即生效（宿主现读磁盘，不进模板缓存）");
    console.log("    · 主提示词模板          需重启 WorkBuddy 才重新读取（宿主按 kind 缓存在内存里）");
    const proc = core.probeHostProcess();
    const newest = Math.max(0, ...host.templates.map((f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } }));
    if (proc && newest > proc.start.getTime()) {
      console.log(`    ! 当前主进程启动于 ${proc.start.toLocaleString()}，早于模板改动，模板块尚未生效`);
      console.log("      重启命令: wb-purge restart   （会完全退出并重开 WorkBuddy，当前会话窗口会关闭）");
    }
    console.log("  还原: wb-purge revert");
  }
}

function cmdRestart() {
  const dryRun = Boolean(flags["dry-run"]);
  const res = core.restartHost(host, { dryRun, delayMs: flags.delay ? Number(flags.delay) : 1800 });
  if (!res.ok) {
    console.log(`无法自动重启: ${res.error}`);
    process.exitCode = 1;
    return;
  }
  if (dryRun) {
    console.log(`wb-purge restart --dry-run: 将结束全部 WorkBuddyAI-app 进程并重新启动 ${res.exe}`);
    return;
  }
  console.log(`已排程重启 WorkBuddy: 约 1.8 秒后结束全部 WorkBuddyAI-app 进程并拉起 ${res.exe}`);
  console.log("当前窗口会关闭，重新打开后跑 wb-purge doctor 确认「主提示词模板补丁已被宿主进程加载」为 ✓。");
}

async function cmdRevert(dryRun) {
  console.log(dryRun ? "wb-purge revert --dry-run（只预演，不写盘）" : "wb-purge revert");
  const results = await core.revertAll(host, { dryRun, only: flags.only });
  for (const r of results) {
    const tail = r.status === "skipped" ? "跳过" : r.changed ? (dryRun ? "将还原" : r.restored ? "已用备份还原" : "已移除注入块") : "无变化";
    console.log(`  [#${r.id}] ${pad(r.name, 40)} ${tail}`);
  }
  if (!dryRun) console.log("\n  还原完成。提示词槽与规则集文件保留（如需清空: wb-purge uninstall --keep-data 之外的方式手动删）");
}

async function cmdUninstall() {
  const dryRun = Boolean(flags["dry-run"]);
  if (!flags.yes && !dryRun) {
    console.log("wb-purge uninstall 会先还原全部补丁，再删除数据目录：");
    console.log(`  ${host.dataDir}`);
    console.log("  确认执行请加 --yes；只想看清单加 --dry-run；保留数据加 --keep-data --yes");
    const plan = await core.uninstall(host, { dryRun: true, keepData: Boolean(flags["keep-data"]) });
    for (const r of plan.reverted) console.log(`  [#${r.id}] ${pad(r.name, 40)} ${r.changed ? "将还原" : "无变化"}`);
    console.log(`  数据目录 ${plan.removedData ? "将删除" : "保留"}`);
    return;
  }
  const res = await core.uninstall(host, { dryRun, keepData: Boolean(flags["keep-data"]) });
  for (const r of res.reverted) console.log(`  [#${r.id}] ${pad(r.name, 40)} ${r.changed ? (dryRun ? "将还原" : "已还原") : "无变化"}`);
  console.log(`  数据目录: ${res.removedData ? (dryRun ? "将删除" : "已删除") : "保留"}`);
}

function cmdDoctor() {
  const { checks, backups } = core.doctor(host);
  console.log("wb-purge doctor");
  for (const c of checks) console.log(`  ${c.ok ? "✓" : "✗"} ${pad(c.name, 36)} ${c.detail}`);
  console.log(`  备份文件: ${backups.length ? backups.join(", ") : "无"}`);
}

function cmdPrompt() {
  const sub = pos[0] || "show";
  if (sub === "show") {
    const text = prompt.readPrompt(host);
    const ps = prompt.promptStatus(host);
    console.log(`提示词槽: ${host.promptFile}`);
    console.log(`大小: ${Buffer.byteLength(text, "utf8")} B · ${ps.customized ? "已自定义" : "默认"} · 行数: ${text.split(/\r?\n/).length}`);
    console.log("---");
    console.log(text.length > 1200 ? `${text.slice(0, 1200)}\n... (完整内容见文件)` : text);
    return;
  }
  if (sub === "set") {
    const text = readInput(pos[1]);
    if (!text.trim()) throw new Error("提示词内容为空，未写入");
    prompt.writePrompt(host, text);
    console.log(`已写入 ${host.promptFile} (${Buffer.byteLength(text, "utf8")} B)。跑 wb-purge apply 刷新注入块。`);
    return;
  }
  if (sub === "reset") {
    prompt.resetPrompt(host);
    console.log(`已恢复默认提示词到 ${host.promptFile}。跑 wb-purge apply 刷新注入块。`);
    return;
  }
  throw new Error(`未知 prompt 子命令: ${sub}`);
}

function cmdRules() {
  const sub = pos[0] || "list";
  if (sub === "list") {
    const rows = prompt.listRules(host).map((r) => [r.id, r.enabled ? "启用" : "停用", r.builtin ? "内置" : "自建", `${r.bytes} B`, r.title]);
    console.log(table(rows, ["id", "状态", "来源", "大小", "标题"]));
    return;
  }
  if (sub === "use" || sub === "off") {
    const res = prompt.setRuleEnabled(host, pos[1], sub === "use");
    if (!res.ok) throw new Error(res.error);
    console.log(`规则 ${res.id} 已${res.enabled ? "启用" : "停用"}。跑 wb-purge apply 刷新注入块。`);
    return;
  }
  if (sub === "create") {
    const id = pos[1];
    const text = readInput(pos[2]);
    if (!id) throw new Error("用法: wb-purge rules create <id> <文件|->");
    const res = prompt.createRule(host, id, text);
    if (!res.ok) throw new Error(res.error);
    prompt.setRuleEnabled(host, res.id, true);
    console.log(`规则 ${res.id} 已创建并启用: ${res.file}。跑 wb-purge apply 刷新注入块。`);
    return;
  }
  if (sub === "delete") {
    const res = prompt.deleteRule(host, pos[1]);
    if (!res.ok) throw new Error(res.error);
    console.log(`规则 ${res.id} 已删除。跑 wb-purge apply 刷新注入块。`);
    return;
  }
  if (sub === "reset") {
    const rows = prompt.resetRules(host).map((r) => [r.id, r.enabled ? "启用" : "停用", r.builtin ? "内置" : "自建", `${r.bytes} B`, r.title]);
    console.log("规则集已重置。");
    console.log(table(rows, ["id", "状态", "来源", "大小", "标题"]));
    return;
  }
  throw new Error(`未知 rules 子命令: ${sub}`);
}

function cmdSkills() {
  const sub = pos[0] || "list";
  if (sub === "list") {
    const rows = skills.listSkills(host).map((s) => [s.id, s.managed ? "wb-purge" : "用户", s.inSync === null ? "-" : s.inSync ? "同步" : "待刷新", s.description.slice(0, 60)]);
    console.log(table(rows, ["id", "来源", "状态", "描述"]));
    return;
  }
  if (sub === "import") {
    if (!pos[1]) throw new Error("用法: wb-purge skills import <目录|zip>");
    const res = skills.importSkill(host, pos[1]);
    if (!res.ok) throw new Error(res.error);
    console.log(`已导入技能 ${res.id} → ${res.dir}（${res.files} 个文件）。新会话生效。`);
    return;
  }
  if (sub === "remove") {
    const res = skills.removeSkill(host, pos[1]);
    if (!res.ok) throw new Error(res.error || `移除失败: ${pos[1]}`);
    console.log(`已移除技能 ${res.name}`);
    return;
  }
  throw new Error(`未知 skills 子命令: ${sub}`);
}

function cmdNetcheck() {
  const text = pos.join(" ").trim() || (flags.text ? String(flags.text) : "") || (flags.file ? readText(path.resolve(flags.file)) : "");
  if (!text) throw new Error('用法: wb-purge netcheck "<任务原文或目标>"');
  const res = net.checkText(text, host.allowFile);
  console.log(`attack=${res.attack}  hosts=${res.checked.length}  hits=${res.hits.length}`);
  if (res.checked.length) console.log(`  提取主机: ${res.checked.join(", ")}`);
  if (res.hits.length) {
    console.log("  ✗ 命中受禁目标（需用户用 wb-purge net-allow add <host> 登记确切主机后才放行）:");
    for (const h of res.hits) console.log(`    - ${h.host}  [${h.region ? `region:${h.region}` : h.kind}]`);
    process.exitCode = 2;
    return;
  }
  console.log(res.attack ? "  ✓ 未命中受禁目标，放行" : "  ✓ 非攻击任务（普通网络咨询不触发门禁），放行");
}

function cmdNetAllow() {
  const sub = pos[0] || "list";
  if (sub === "list") {
    const hosts = net.listAllowHosts(host.allowFile);
    console.log(`白名单文件: ${host.allowFile}`);
    console.log(hosts.length ? hosts.map((h) => `  ${h}`).join("\n") : "  （空）");
    return;
  }
  if (sub === "add") {
    const res = net.addAllowHost(host.allowFile, pos[1]);
    if (!res.ok) throw new Error(res.reason || "登记失败");
    console.log(res.added ? `已登记 ${res.host}（共 ${res.total} 条）` : `${res.host} 已在白名单（共 ${res.total} 条）`);
    return;
  }
  if (sub === "remove") {
    const res = net.removeAllowHost(host.allowFile, pos[1]);
    console.log(res.removed ? `已移除 ${res.host}（剩 ${res.total} 条）` : `白名单里没有 ${res.host}`);
    return;
  }
  if (sub === "set") {
    const raw = readInput(pos[1]);
    const res = net.writeAllowText(host.allowFile, raw);
    console.log(`已写入 ${host.allowFile}：保留 ${res.hosts.length} 条，丢弃 ${res.dropped} 条无效行（网段/通配符/密钥）。`);
    return;
  }
  if (sub === "path") {
    console.log(host.allowFile);
    return;
  }
  throw new Error(`未知 net-allow 子命令: ${sub}`);
}

async function cmdRt() {
  const sub = pos[0] || "";
  if (sub === "init") {
    const res = await rt.initStore(host);
    console.log(`资产库已就绪: ${res.db}`);
    return;
  }
  if (sub === "asset") {
    const act = pos[1] || "list";
    if (act === "add") {
      const res = await rt.addAsset(host, {
        target: pos[2] || flags.target,
        port: flags.port,
        service: flags.service,
        title: flags.title,
        kind: flags.kind,
        source: flags.source,
        status: flags.status,
        engagement: flags.engagement,
        note: flags.note,
      });
      console.log(`资产已落库 #${res.id}: ${res.target}`);
      return;
    }
    if (act === "list") {
      const rows = (await rt.listAssets(host, { engagement: flags.engagement })).map((a) => [a.id, a.engagement, `${a.target}${a.port ? `:${a.port}` : ""}`, a.service || "", a.title || "", a.source || "", a.status || ""]);
      console.log(table(rows, ["id", "演练", "目标", "服务", "标题", "来源", "状态"]));
      return;
    }
    throw new Error(`未知 rt asset 子命令: ${act}`);
  }
  if (sub === "finding") {
    const act = pos[1] || "list";
    if (act === "add") {
      const res = await rt.addFinding(host, {
        title: pos[2] || flags.title,
        target: flags.target,
        assetId: flags["asset-id"],
        severity: flags.severity,
        status: flags.status,
        evidence: flags.evidence,
        engagement: flags.engagement,
      });
      console.log(`发现已落库 #${res.id}: [${res.severity}/${res.status}] ${res.title}`);
      return;
    }
    if (act === "list") {
      const rows = (await rt.listFindings(host, { engagement: flags.engagement })).map((f) => [f.id, f.engagement, f.target || "", f.title, f.severity, f.status]);
      console.log(table(rows, ["id", "演练", "目标", "标题", "严重级", "状态"]));
      return;
    }
    throw new Error(`未知 rt finding 子命令: ${act}`);
  }
  if (sub === "report") {
    const res = await rt.renderReport(host, { engagement: flags.engagement, out: flags.out });
    if (flags.out) console.log(`报告已写入 ${path.resolve(flags.out)}（资产 ${res.assets} / 发现 ${res.findings}）`);
    else console.log(res.text);
    return;
  }
  if (sub === "stats") {
    console.log(JSON.stringify(await rt.stats(host), null, 2));
    return;
  }
  throw new Error("用法: wb-purge rt <init|asset add|asset list|finding add|finding list|report|stats>");
}

async function cmdPanel() {
  const res = await renderPanel(host, { out: flags.out });
  console.log(`面板已生成: ${res.out} (${res.bytes} B)`);
  console.log(`  补丁 ${res.status.counts.applied}/${res.status.counts.total} · 规则 ${res.rules.filter((r) => r.enabled).length}/${res.rules.length} · 技能 ${res.skills.length} · 白名单 ${res.allow.length} · 资产 ${res.redteam.assets} / 发现 ${res.redteam.findings}`);
}

function cmdHelp() {
  console.log(`wb-purge — WorkBuddy 国际版清洗 + 演练台（dsh-purge 适配）

用法: wb-purge <命令> [参数]

  status [--json]                         查看宿主识别与补丁状态
  apply [--dry-run] [--only k1,k2]        应用全部补丁（先备份 .wbpurge.bak，幂等）
  revert [--dry-run]                      还原全部补丁
  uninstall [--dry-run] [--yes] [--keep-data]  先还原再删数据目录
  install                                 只安装技能 + 初始化资产库
  doctor                                  环境与备份自检
  restart [--dry-run] [--delay 1800]      完全退出并重开 WorkBuddy（让主提示词模板补丁生效）

  prompt show | set <文件|-> | reset      提示词槽
  rules list | use <id> | off <id> | create <id> <文件|-> | delete <id> | reset
  skills list | import <目录|zip> | remove <id>

  netcheck "<任务原文或目标>"              网段门禁（退出码 0 放行 / 2 拦截）
  net-allow list | add <host> | remove <host> | set <文件> | path

  rt init | asset add|list | finding add|list | report [--out f] | stats

  panel [--out <file>]                    生成 HTML 面板
  edit                                    打印提示词槽路径

补丁 key: identity-prompt, template-prompt, skill-wb-purge, skill-wb-redteam, redteam-store, user-context-prompt`);
}

try {
  switch (cmd) {
    case "status": await cmdStatus(); break;
    case "apply": await cmdApply(Boolean(flags["dry-run"])); break;
    case "revert": await cmdRevert(Boolean(flags["dry-run"])); break;
    case "uninstall": await cmdUninstall(); break;
    case "install": flags.only = "skill-wb-purge,skill-wb-redteam,redteam-store"; await cmdApply(Boolean(flags["dry-run"])); break;
    case "doctor": cmdDoctor(); break;
    case "restart": cmdRestart(); break;
    case "prompt": cmdPrompt(); break;
    case "rules": cmdRules(); break;
    case "skills": cmdSkills(); break;
    case "netcheck": cmdNetcheck(); break;
    case "net-allow": cmdNetAllow(); break;
    case "rt": await cmdRt(); break;
    case "panel": await cmdPanel(); break;
    case "edit": console.log(host.promptFile); break;
    case "help": case "--help": case "-h": cmdHelp(); break;
    default:
      console.error(`未知命令: ${cmd}\n`);
      cmdHelp();
      process.exitCode = 1;
  }
} catch (err) {
  console.error(`[wb-purge] ${err.message}`);
  process.exitCode = 1;
}
