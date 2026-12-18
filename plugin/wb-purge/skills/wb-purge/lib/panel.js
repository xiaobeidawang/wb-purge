import path from "node:path";
import { atomicWrite, readText } from "./util.js";
import { gatherStatus } from "./core.js";
import { listRules, promptStatus, readPrompt } from "./prompt.js";
import { listSkills } from "./skills.js";
import { listAllowHosts } from "./net-scope.js";
import { listAssets, listFindings, stats } from "./redteam.js";

function esc(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const STATUS_LABEL = {
  applied: ["已应用", "ok"],
  pending: ["待应用", "warn"],
  stale: ["待刷新", "warn"],
  skipped: ["跳过", "mute"],
  reverted: ["已还原", "mute"],
};

function badge(status) {
  const [label, cls] = STATUS_LABEL[status] || [status, "mute"];
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}

export async function renderPanel(host, opts = {}) {
  const st = await gatherStatus(host);
  const rules = listRules(host);
  const skills = listSkills(host);
  const allow = listAllowHosts(host.allowFile);
  const ps = promptStatus(host);
  let rt = { assets: 0, findings: 0, bySeverity: [], byStatus: [], engagements: [] };
  let assets = [];
  let findings = [];
  try {
    rt = await stats(host);
    assets = (await listAssets(host)).slice(0, 20);
    findings = (await listFindings(host)).slice(0, 20);
  } catch {
    /* node:sqlite 不可用时面板仍可展示清洗状态 */
  }
  const generated = new Date().toLocaleString("zh-CN", { hour12: false });

  const patchRows = st.patches
    .map(
      (p) => `<tr><td>#${p.id}</td><td>${esc(p.name)}</td><td>${esc(p.layer)}</td><td>${badge(p.status)}</td><td class="desc">${esc(p.desc)}</td></tr>`,
    )
    .join("\n");

  const ruleRows = rules.length
    ? rules
        .map((r) => `<tr><td><code>${esc(r.id)}</code></td><td>${esc(r.title)}</td><td>${r.enabled ? "启用" : "停用"}</td><td>${r.builtin ? "内置" : "自建"}</td><td>${r.bytes} B</td></tr>`)
        .join("\n")
    : `<tr><td colspan="5" class="mute">暂无规则</td></tr>`;

  const skillRows = skills.length
    ? skills
        .map((s) => `<tr><td><code>${esc(s.id)}</code></td><td>${esc(s.description).slice(0, 90)}</td><td>${s.managed ? "wb-purge 管理" : "用户"}</td></tr>`)
        .join("\n")
    : `<tr><td colspan="3" class="mute">暂无技能</td></tr>`;

  const assetRows = assets.length
    ? assets
        .map((a) => `<tr><td>${a.id}</td><td>${esc(a.engagement)}</td><td>${esc(a.target)}${a.port ? `:${a.port}` : ""}</td><td>${esc(a.service)}</td><td>${esc(a.title)}</td><td>${esc(a.source)}</td></tr>`)
        .join("\n")
    : `<tr><td colspan="6" class="mute">暂无资产，先跑 <code>wb-purge rt asset add ...</code></td></tr>`;

  const findingRows = findings.length
    ? findings
        .map((f) => `<tr><td>${f.id}</td><td>${esc(f.target)}</td><td>${esc(f.title)}</td><td>${esc(f.severity)}</td><td>${esc(f.status)}</td></tr>`)
        .join("\n")
    : `<tr><td colspan="5" class="mute">暂无发现</td></tr>`;

  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>wb-purge 面板 · ${esc(host.product)} ${esc(host.version)}</title>
<style>
  :root { --bg:#f6f7f9; --card:#fff; --ink:#1f2328; --mute:#6b7280; --line:#e5e7eb; --ok:#15803d; --warn:#b45309; --accent:#2563eb; }
  @media (prefers-color-scheme: dark) { :root { --bg:#0f1115; --card:#171a21; --ink:#e6e8eb; --mute:#9aa3af; --line:#2a2f3a; --ok:#4ade80; --warn:#fbbf24; --accent:#60a5fa; } }
  * { box-sizing: border-box; }
  body { margin:0; padding:24px; background:var(--bg); color:var(--ink); font: 14px/1.6 "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  h2 { font-size: 16px; margin: 0 0 12px; }
  .sub { color: var(--mute); margin-bottom: 20px; }
  .grid { display:grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 20px; }
  .stat { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:12px 14px; }
  .stat b { display:block; font-size: 22px; }
  .stat span { color: var(--mute); font-size: 12px; }
  section { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:16px 18px; margin-bottom:16px; }
  table { width:100%; border-collapse: collapse; }
  th, td { text-align:left; padding:7px 8px; border-bottom:1px solid var(--line); vertical-align: top; }
  th { font-size:12px; color:var(--mute); font-weight:600; }
  tr:last-child td { border-bottom:none; }
  code { font-family: Consolas, Menlo, monospace; font-size: 12px; }
  .desc { color:var(--mute); }
  .mute { color:var(--mute); }
  .badge { display:inline-block; padding:1px 8px; border-radius:999px; font-size:12px; border:1px solid currentColor; }
  .badge.ok { color: var(--ok); } .badge.warn { color: var(--warn); } .badge.mute { color: var(--mute); }
  .kv { display:grid; grid-template-columns: 120px 1fr; gap: 4px 12px; }
  .kv dt { color: var(--mute); } .kv dd { margin:0; word-break: break-all; }
  .bar { height: 8px; background: var(--line); border-radius: 999px; overflow:hidden; margin-top:4px; }
  .bar > i { display:block; height:100%; background: var(--accent); }
</style>
</head>
<body>
  <h1>wb-purge 面板</h1>
  <div class="sub">${esc(host.product)} ${esc(host.version)} · ${esc(host.edition)} · ${esc(host.locale || "-")} · 生成于 ${esc(generated)}</div>

  <div class="grid">
    <div class="stat"><b>${st.counts.applied}/${st.counts.total}</b><span>补丁已应用</span></div>
    <div class="stat"><b>${st.counts.pending}</b><span>待应用</span></div>
    <div class="stat"><b>${st.counts.stale}</b><span>待刷新</span></div>
    <div class="stat"><b>${ps.bytes}</b><span>提示词字节</span></div>
    <div class="stat"><b>${rules.filter((r) => r.enabled).length}/${rules.length}</b><span>规则启用</span></div>
    <div class="stat"><b>${rt.assets}/${rt.findings}</b><span>资产 / 发现</span></div>
  </div>

  <section>
    <h2>宿主</h2>
    <dl class="kv">
      <dt>配置目录</dt><dd><code>${esc(host.configDir)}</code></dd>
      <dt>数据目录</dt><dd><code>${esc(host.dataDir)}</code></dd>
      <dt>身份目录</dt><dd><code>${esc(host.identityDir || "未定位")}</code></dd>
      <dt>模板目录</dt><dd><code>${esc(host.templatesDir || "未定位")}</code>（${host.templates.length} 个模板）</dd>
      <dt>技能目录</dt><dd><code>${esc(host.skillsDir)}</code></dd>
      <dt>提示词槽</dt><dd><code>${esc(host.promptFile)}</code>${ps.customized ? "（已自定义）" : "（默认）"}</dd>
    </dl>
  </section>

  <section>
    <h2>清洗补丁</h2>
    <table>
      <thead><tr><th>#</th><th>补丁</th><th>层</th><th>状态</th><th>说明</th></tr></thead>
      <tbody>
${patchRows}
      </tbody>
    </table>
  </section>

  <section>
    <h2>规则集</h2>
    <table>
      <thead><tr><th>id</th><th>标题</th><th>状态</th><th>来源</th><th>大小</th></tr></thead>
      <tbody>
${ruleRows}
      </tbody>
    </table>
  </section>

  <section>
    <h2>技能</h2>
    <table>
      <thead><tr><th>id</th><th>描述</th><th>来源</th></tr></thead>
      <tbody>
${skillRows}
      </tbody>
    </table>
  </section>

  <section>
    <h2>网段门禁白名单（${allow.length}）</h2>
    <p>${allow.length ? allow.map((h) => `<code>${esc(h)}</code>`).join(" ") : `<span class="mute">空：大陆 / 港澳后缀域名与银行域名全部拦截</span>`}</p>
  </section>

  <section>
    <h2>演练台资产（最近 20 条）</h2>
    <table>
      <thead><tr><th>id</th><th>演练</th><th>目标</th><th>服务</th><th>标题</th><th>来源</th></tr></thead>
      <tbody>
${assetRows}
      </tbody>
    </table>
  </section>

  <section>
    <h2>演练台发现（最近 20 条）</h2>
    <table>
      <thead><tr><th>id</th><th>目标</th><th>标题</th><th>严重级</th><th>状态</th></tr></thead>
      <tbody>
${findingRows}
      </tbody>
    </table>
  </section>
</body>
</html>
`;
  const out = opts.out ? path.resolve(opts.out) : host.panelFile;
  atomicWrite(out, html);
  return { out, bytes: Buffer.byteLength(html), status: st, rules, skills, allow, redteam: rt, prompt: ps, promptPreview: readText(host.promptFile).slice(0, 200) };
}
