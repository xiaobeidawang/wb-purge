# -*- coding: utf-8 -*-
"""Embedded dock UI (single HTML string) for the wb-purge ball process.

Visual layout mirrors the original dsh-purge dock: dark default ("墨") with a
"白/墨" switch, header + 收起, two pages 清洗 / 演练台, patch groups with status
chips, prompt slot editor, rule set list + editor, drill console tabs.
Data comes from the local bridge HTTP server in wb_purge_ball.py.
"""

DOCK_HTML = r"""<!DOCTYPE html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>小北大王</title>
<style>
:root{color-scheme:dark;--bg:#1b1b1b;--card:#242424;--card2:#2b2b2b;--line:#383838;--ink:#e9e9e9;--mute:#9b9b9b;--accent:#5fbf8f;--chip:#22382d;--chipink:#8fe0b6;--warn:#d9a441;--warnchip:#3a2f1a;--danger:#e06c6c;--btn:#2e2e2e;--btnline:#464646;--hdbg:#115e59;--hdink:#ffffff}
html[data-theme="light"]{color-scheme:light;--bg:#f4f4f1;--card:#ffffff;--card2:#fafaf8;--line:#e2e2dc;--ink:#222222;--mute:#777777;--accent:#2f7d5a;--chip:#e6f2ec;--chipink:#1f6b4a;--warn:#a06a12;--warnchip:#fbf1de;--danger:#c04545;--btn:#eef0ec;--btnline:#cfd4cc;--hdbg:#0f766e;--hdink:#ffffff}
*{box-sizing:border-box}
html,body{height:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:13px/1.5 "Segoe UI","Microsoft YaHei",system-ui,sans-serif;overflow:hidden}
#app{display:flex;flex-direction:column;height:100vh}
.hd{display:flex;align-items:center;justify-content:space-between;padding:10px 14px 8px;user-select:none;cursor:move;background:var(--hdbg);color:var(--hdink);height:44px;flex:0 0 44px}
.brand{font-size:16px;font-weight:600;letter-spacing:.2px}
.hd-actions{display:flex;gap:8px;align-items:center}
.seg{display:flex;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:var(--card)}
.seg button{border:0;background:transparent;color:var(--mute);padding:4px 12px;cursor:pointer;font-size:12px}
.seg button.on{background:var(--btn);color:var(--ink)}
.btn{border:1px solid var(--btnline);background:var(--btn);color:var(--ink);border-radius:8px;padding:5px 12px;cursor:pointer;font-size:12px}
.btn:hover{border-color:var(--accent)}
.btn.primary{background:var(--accent);border-color:var(--accent);color:#ffffff}
.btn.danger{color:var(--danger)}
.tabs{display:flex;gap:4px;padding:0 14px;border-bottom:1px solid var(--line)}
.tabs button{border:0;background:transparent;color:var(--mute);padding:8px 12px;cursor:pointer;font-size:13px;border-bottom:2px solid transparent}
.tabs button.on{color:var(--ink);border-bottom-color:var(--accent);font-weight:600}
main{flex:1;overflow:auto;padding:12px 14px 16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin-bottom:12px}
.card h3{margin:0 0 8px;font-size:14px;font-weight:600;display:flex;align-items:center;gap:8px}
.pill{font-size:11px;color:var(--mute);border:1px solid var(--line);border-radius:999px;padding:1px 8px;font-weight:400}
.stats{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:8px 0 10px}
.stat{background:var(--card2);border:1px solid var(--line);border-radius:10px;padding:10px 12px}
.stat b{display:block;font-size:20px;font-weight:600}
.stat span{color:var(--mute);font-size:11px}
.bar{height:4px;border-radius:2px;background:var(--line);overflow:hidden;margin:4px 0 10px}
.bar i{display:block;height:100%;background:var(--accent)}
.grp{border:1px solid var(--line);border-radius:10px;margin-bottom:8px;overflow:hidden;background:var(--card2)}
.grp .gh{display:flex;justify-content:space-between;padding:7px 10px;font-size:12px;color:var(--mute);border-bottom:1px solid var(--line)}
.row{display:flex;align-items:center;gap:8px;padding:7px 10px;border-bottom:1px solid var(--line)}
.row:last-child{border-bottom:0}
.row .id{width:34px;color:var(--mute);font-size:12px}
.row .nm{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.chip{font-size:11px;border-radius:999px;padding:1px 8px;border:1px solid transparent;white-space:nowrap}
.chip.ok{background:var(--chip);color:var(--chipink)}
.chip.warn{background:var(--warnchip);color:var(--warn)}
.chip.mute{color:var(--mute);border-color:var(--line)}
.actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:4px}
textarea,input,select{background:var(--card2);color:var(--ink);border:1px solid var(--line);border-radius:8px;padding:6px 8px;font:12px/1.5 Consolas,"Microsoft YaHei",monospace;outline:none}
textarea:focus,input:focus,select:focus{border-color:var(--accent)}
textarea{width:100%;resize:vertical;min-height:120px}
label.f{display:flex;flex-direction:column;gap:4px;font-size:11px;color:var(--mute)}
.formrow{display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:8px}
table{width:100%;border-collapse:collapse;font-size:12px}
th,td{text-align:left;padding:6px 6px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--mute);font-weight:600;font-size:11px}
.mute{color:var(--mute)}
.mono{font-family:Consolas,monospace}
.foot{display:flex;justify-content:space-between;gap:10px;padding:6px 14px;border-top:1px solid var(--line);color:var(--mute);font-size:11px;white-space:nowrap;overflow:hidden}
.foot span{overflow:hidden;text-overflow:ellipsis}
.subtabs{display:flex;gap:4px;flex-wrap:wrap;margin-bottom:10px}
.subtabs button{border:1px solid var(--line);background:var(--card);color:var(--mute);border-radius:8px;padding:4px 10px;cursor:pointer;font-size:12px}
.subtabs button.on{background:var(--btn);color:var(--ink);border-color:var(--accent)}
.toast{position:fixed;left:50%;bottom:34px;transform:translateX(-50%);background:var(--card);border:1px solid var(--accent);color:var(--ink);padding:6px 14px;border-radius:999px;font-size:12px;opacity:0;transition:opacity .2s;pointer-events:none;max-width:80%;z-index:9}
.toast.on{opacity:1}
.hidden{display:none!important}
pre.report{white-space:pre-wrap;background:var(--card2);border:1px solid var(--line);border-radius:8px;padding:10px;font:12px/1.5 Consolas,monospace;max-height:320px;overflow:auto;margin:8px 0 0}
.empty{padding:14px;text-align:center;color:var(--mute);font-size:12px}
</style>
</head>
<body>
<div id="app">
  <header class="hd" id="hd">
    <div class="brand">小北大王</div>
    <div class="hd-actions">
      <div class="seg" id="seg">
        <button data-theme="light" type="button">白</button>
        <button data-theme="dark" type="button">墨</button>
      </div>
      <button class="btn" id="btn-collapse" type="button">收起</button>
    </div>
  </header>

  <nav class="tabs" id="tabs">
    <button data-tab="clean" class="on" type="button">清洗</button>
    <button data-tab="drill" type="button">演练台</button>
  </nav>

  <main>
    <section id="page-clean">
      <div class="card">
        <h3>补丁 <span class="pill" id="host-pill">…</span></h3>
        <div class="mute" id="host-line" style="font-size:12px"></div>
        <div class="stats">
          <div class="stat"><b id="st-applied">-</b><span>补丁</span></div>
          <div class="stat"><b id="st-runtime" style="font-size:15px">-</b><span>运行时</span></div>
          <div class="stat"><b id="st-backup" style="font-size:15px">-</b><span>备份</span></div>
        </div>
        <div class="bar"><i id="st-bar" style="width:0%"></i></div>
        <div id="patch-groups"></div>
        <div class="actions">
          <button class="btn primary" id="btn-apply" type="button">应用</button>
          <button class="btn" id="btn-refresh" type="button">刷新</button>
          <button class="btn danger" id="btn-revert" type="button">还原</button>
        </div>
      </div>

      <div class="card">
        <h3>提示词槽 <span class="pill" id="prompt-pill">…</span></h3>
        <textarea id="prompt-text" spellcheck="false"></textarea>
        <div class="actions" style="margin-top:8px">
          <button class="btn primary" id="btn-prompt-save" type="button">保存</button>
          <button class="btn" id="btn-prompt-reset" type="button">恢复默认</button>
        </div>
      </div>

      <div class="card">
        <h3>规则集 <span class="pill" id="rules-pill">…</span></h3>
        <div id="rules-list"></div>
        <div class="formrow" style="margin-top:8px">
          <label class="f">id<input id="rule-new-id" placeholder="my-rule" style="width:130px"></label>
          <button class="btn" id="btn-rule-new" type="button">新建</button>
          <span class="mute" style="font-size:11px;padding-bottom:6px">id 仅字母/数字/点/横线/下划线</span>
        </div>
        <div id="rule-editor-wrap" class="hidden">
          <div class="formrow">
            <label class="f">编辑规则 <span id="rule-editor-id" class="mono"></span><textarea id="rule-text" spellcheck="false" style="min-height:150px"></textarea></label>
          </div>
          <div class="actions">
            <button class="btn primary" id="btn-rule-save" type="button">保存规则</button>
            <button class="btn" id="btn-rule-cancel" type="button">取消</button>
          </div>
        </div>
      </div>
    </section>

    <section id="page-drill" class="hidden">
      <div class="subtabs" id="drill-tabs">
        <button data-sub="assets" class="on" type="button">资产测绘</button>
        <button data-sub="findings" type="button">漏洞战果</button>
        <button data-sub="net" type="button">网段门禁</button>
        <button data-sub="report" type="button">报告</button>
      </div>

      <div id="sub-assets">
        <div class="card">
          <h3>资产测绘 <span class="pill" id="assets-pill">0</span></h3>
          <div class="formrow">
            <label class="f">目标 *<input id="asset-target" placeholder="10.0.0.5 或 app.example.com" style="width:190px"></label>
            <label class="f">端口<input id="asset-port" placeholder="8080" style="width:64px"></label>
            <label class="f">服务<input id="asset-service" placeholder="http" style="width:80px"></label>
            <label class="f">标题<input id="asset-title" placeholder="登录页" style="width:150px"></label>
            <button class="btn primary" id="btn-asset-add" type="button">落库</button>
          </div>
          <div id="assets-table"></div>
        </div>
      </div>

      <div id="sub-findings" class="hidden">
        <div class="card">
          <h3>漏洞战果 <span class="pill" id="findings-pill">0</span></h3>
          <div class="formrow">
            <label class="f">标题 *<input id="finding-title" placeholder="未授权访问" style="width:170px"></label>
            <label class="f">目标<input id="finding-target" placeholder="10.0.0.5:8080" style="width:140px"></label>
            <label class="f">严重级<select id="finding-severity"><option>info</option><option>low</option><option selected>medium</option><option>high</option><option>critical</option></select></label>
            <label class="f">状态<select id="finding-status"><option>open</option><option>confirmed</option><option>fixed</option><option>false-positive</option></select></label>
            <button class="btn primary" id="btn-finding-add" type="button">落库</button>
          </div>
          <div id="findings-table"></div>
        </div>
      </div>

      <div id="sub-net" class="hidden">
        <div class="card">
          <h3>网段门禁 <span class="pill" id="allow-pill">0</span></h3>
          <div class="mute" style="font-size:12px;margin-bottom:8px">中国大陆 / 香港 / 澳门地址默认拦截，只有登记在此处的那一个确切 IP 或完整主机名放行。</div>
          <div class="formrow">
            <label class="f">登记主机<input id="allow-input" placeholder="10.0.0.5 或 app.example.com" style="width:220px"></label>
            <button class="btn primary" id="btn-allow-add" type="button">登记</button>
          </div>
          <div id="allow-list"></div>
        </div>
      </div>

      <div id="sub-report" class="hidden">
        <div class="card">
          <h3>报告</h3>
          <div class="actions">
            <button class="btn primary" id="btn-report" type="button">生成 Markdown 报告</button>
          </div>
          <pre class="report hidden" id="report-out"></pre>
        </div>
      </div>
    </section>
  </main>

  <footer class="foot">
    <span id="foot-left">小北大王</span>
    <span id="foot-right"></span>
  </footer>
</div>
<div class="toast" id="toast"></div>

<script>
(function () {
  var TOKEN = new URLSearchParams(location.search).get('t') || '';
  var S = null;
  var editingRule = null;

  function api(path, body) {
    var sep = path.indexOf('?') >= 0 ? '&' : '?';
    var url = path + sep + 't=' + encodeURIComponent(TOKEN);
    var opt = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
    return fetch(url, opt).then(function (r) { return r.json(); });
  }
  function el(id) { return document.getElementById(id); }
  function esc(v) { return String(v === undefined || v === null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function toast(msg) {
    var t = el('toast'); t.textContent = msg; t.classList.add('on');
    clearTimeout(t._h); t._h = setTimeout(function () { t.classList.remove('on'); }, 2200);
  }
  function chip(status) {
    var m = { applied: ['已应用', 'ok'], pending: ['待应用', 'warn'], stale: ['待刷新', 'warn'], skipped: ['跳过', 'mute'], reverted: ['已还原', 'mute'] };
    var v = m[status] || [status, 'mute'];
    return '<span class="chip ' + v[1] + '">' + esc(v[0]) + '</span>';
  }

  function renderClean() {
    var h = S.host || {}, c = S.counts || {};
    el('host-pill').textContent = (h.product || 'WorkBuddy') + ' ' + (h.version || '') + ' · 桌面端';
    el('host-line').textContent = '本机 v1.0.0 · ' + (h.edition || '') + ' (' + (h.locale || '-') + ') · ' + (h.configDir || '');
    el('st-applied').textContent = (c.applied || 0) + ' / ' + (c.total || 0);
    el('st-runtime').textContent = S.runtime || 'node';
    el('st-backup').textContent = S.backups ? '有备份' : '无备份';
    var pct = c.total ? Math.round(((c.applied || 0) * 100) / c.total) : 0;
    el('st-bar').style.width = pct + '%';

    var layers = {};
    (S.patches || []).forEach(function (p) {
      var k = p.layer || '其它';
      (layers[k] = layers[k] || []).push(p);
    });
    var order = ['提示词', '技能', '演练台'];
    var keys = Object.keys(layers).sort(function (a, b) { return (order.indexOf(a) + 99) % 99 - (order.indexOf(b) + 99) % 99; });
    var html = '';
    keys.forEach(function (k) {
      var arr = layers[k];
      var done = arr.filter(function (x) { return x.status === 'applied'; }).length;
      html += '<div class="grp"><div class="gh"><span>' + esc(k) + '</span><span>' + done + '/' + arr.length + '</span></div>';
      arr.forEach(function (p) {
        html += '<div class="row"><span class="id">#' + esc(p.id) + '</span><span class="nm" title="' + esc(p.desc || '') + '">' + esc(p.name) + '</span>' + chip(p.status) + '</div>';
      });
      html += '</div>';
    });
    el('patch-groups').innerHTML = html || '<div class="empty">暂无补丁</div>';

    var ps = S.prompt || {};
    el('prompt-pill').textContent = (ps.bytes || 0) + ' B · ' + (ps.customized ? '已自定义' : '默认');
    if (document.activeElement !== el('prompt-text')) el('prompt-text').value = ps.text || '';

    var rules = S.rules || [];
    el('rules-pill').textContent = rules.filter(function (r) { return r.enabled; }).length + ' / ' + rules.length + ' 启用';
    var rh = '';
    rules.forEach(function (r) {
      rh += '<div class="row"><span class="nm"><b class="mono">' + esc(r.id) + '</b> <span class="mute">' + esc(r.title || '') + ' · ' + (r.bytes || 0) + ' B</span></span>' +
        '<button class="btn" data-rule-toggle="' + esc(r.id) + '" data-on="' + (r.enabled ? '0' : '1') + '" type="button">' + (r.enabled ? '停用' : '启用') + '</button>' +
        '<button class="btn" data-rule-edit="' + esc(r.id) + '" type="button">编辑</button>' +
        '<button class="btn danger" data-rule-del="' + esc(r.id) + '" type="button">删除</button></div>';
    });
    el('rules-list').innerHTML = rh || '<div class="empty">暂无规则</div>';
  }

  function renderDrill() {
    var rt = S.rt || { assets: [], findings: [] };
    var assets = rt.assets || [], findings = rt.findings || [];
    el('assets-pill').textContent = assets.length + ' 条';
    el('findings-pill').textContent = findings.length + ' 条';

    var ah = '<table><thead><tr><th>#</th><th>演练</th><th>目标</th><th>服务</th><th>标题</th><th>来源</th></tr></thead><tbody>';
    if (!assets.length) ah += '<tr><td colspan="6" class="mute">暂无资产，先在上方落库或跑 wb-purge rt asset add</td></tr>';
    assets.forEach(function (a) {
      ah += '<tr><td>' + esc(a.id) + '</td><td>' + esc(a.engagement) + '</td><td class="mono">' + esc(a.target) + (a.port ? ':' + esc(a.port) : '') + '</td><td>' + esc(a.service) + '</td><td>' + esc(a.title) + '</td><td>' + esc(a.source) + '</td></tr>';
    });
    el('assets-table').innerHTML = ah + '</tbody></table>';

    var fh = '<table><thead><tr><th>#</th><th>目标</th><th>标题</th><th>严重级</th><th>状态</th></tr></thead><tbody>';
    if (!findings.length) fh += '<tr><td colspan="5" class="mute">暂无发现</td></tr>';
    findings.forEach(function (f) {
      fh += '<tr><td>' + esc(f.id) + '</td><td class="mono">' + esc(f.target) + '</td><td>' + esc(f.title) + '</td><td>' + esc(f.severity) + '</td><td>' + esc(f.status) + '</td></tr>';
    });
    el('findings-table').innerHTML = fh + '</tbody></table>';

    var allow = S.allow || [];
    el('allow-pill').textContent = allow.length + ' 条';
    var lh = '';
    allow.forEach(function (h) {
      lh += '<div class="row"><span class="nm mono">' + esc(h) + '</span><button class="btn danger" data-allow-del="' + esc(h) + '" type="button">移除</button></div>';
    });
    el('allow-list').innerHTML = lh || '<div class="empty">白名单为空：大陆 / 港澳后缀域名与银行域名全部拦截</div>';

    el('foot-left').textContent = '小北大王 · ' + ((S.host && S.host.configDir) || '');
    el('foot-right').textContent = S.generated || '';
  }

  function refresh() {
    return api('/api/state').then(function (s) {
      if (s && s.error) { toast(s.error); return; }
      S = s;
      renderClean();
      renderDrill();
    }).catch(function (e) { toast('连接失败: ' + e); });
  }

  function act(name, extra, okMsg) {
    return api('/api/action', Object.assign({ name: name }, extra || {})).then(function (r) {
      if (r && r.error) toast(r.error); else if (okMsg) toast(typeof okMsg === 'function' ? okMsg(r) : okMsg);
      return refresh().then(function () { return r; });
    }).catch(function (e) { toast('失败: ' + e); });
  }

  /* ---------- header / tabs ---------- */
  function setTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem('wbpurge-dock-theme', t); } catch (e) {}
    Array.prototype.forEach.call(el('seg').querySelectorAll('button'), function (b) { b.classList.toggle('on', b.getAttribute('data-theme') === t); });
  }
  el('seg').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return; setTheme(b.getAttribute('data-theme'));
  });
  try { var saved = localStorage.getItem('wbpurge-dock-theme'); if (saved) setTheme(saved); else setTheme('dark'); } catch (e) { setTheme('dark'); }

  el('btn-collapse').addEventListener('click', function () { api('/api/dock', { action: 'hide' }); });

  el('tabs').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    Array.prototype.forEach.call(el('tabs').querySelectorAll('button'), function (x) { x.classList.toggle('on', x === b); });
    var tab = b.getAttribute('data-tab');
    el('page-clean').classList.toggle('hidden', tab !== 'clean');
    el('page-drill').classList.toggle('hidden', tab !== 'drill');
  });
  el('drill-tabs').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    Array.prototype.forEach.call(el('drill-tabs').querySelectorAll('button'), function (x) { x.classList.toggle('on', x === b); });
    var sub = b.getAttribute('data-sub');
    ['assets', 'findings', 'net', 'report'].forEach(function (k) { el('sub-' + k).classList.toggle('hidden', k !== sub); });
  });

  /* ---------- drag via host ---------- */
  el('hd').addEventListener('mousedown', function (e) {
    if (e.button !== 0) return;
    if (e.target.closest('button') || e.target.closest('input')) return;
    api('/api/dock', { action: 'dragstart' });
    e.preventDefault();
  });
  window.addEventListener('mouseup', function () { api('/api/dock', { action: 'dragend' }); });

  /* ---------- clean actions ---------- */
  el('btn-apply').addEventListener('click', function () { act('apply', {}, '已应用并刷新'); });
  el('btn-refresh').addEventListener('click', function () { refresh().then(function () { toast('已刷新'); }); });
  el('btn-revert').addEventListener('click', function () { if (confirm('还原全部提示词补丁？（保留提示词槽与规则集文件）')) act('revert', {}, '已还原'); });

  el('btn-prompt-save').addEventListener('click', function () { act('prompt.save', { text: el('prompt-text').value }, '提示词已保存并刷新'); });
  el('btn-prompt-reset').addEventListener('click', function () { if (confirm('恢复默认提示词？')) act('prompt.reset', {}, '已恢复默认并刷新'); });

  el('rules-list').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var id = b.getAttribute('data-rule-toggle');
    if (id) { act('rule.toggle', { id: id, on: b.getAttribute('data-on') === '1' }, '规则已更新并刷新'); return; }
    id = b.getAttribute('data-rule-edit');
    if (id) {
      var r = (S.rules || []).filter(function (x) { return x.id === id; })[0]; if (!r) return;
      editingRule = id; el('rule-editor-id').textContent = id; el('rule-text').value = r.text || '';
      el('rule-editor-wrap').classList.remove('hidden');
      return;
    }
    id = b.getAttribute('data-rule-del');
    if (id) { if (confirm('删除规则 ' + id + '？')) act('rule.delete', { id: id }, '规则已删除并刷新'); }
  });
  el('btn-rule-save').addEventListener('click', function () {
    if (!editingRule) return;
    act('rule.save', { id: editingRule, text: el('rule-text').value }, '规则已保存并刷新');
  });
  el('btn-rule-cancel').addEventListener('click', function () { editingRule = null; el('rule-editor-wrap').classList.add('hidden'); });
  el('btn-rule-new').addEventListener('click', function () {
    var id = el('rule-new-id').value.trim(); if (!id) { toast('先填规则 id'); return; }
    var text = '# ' + id + '\n\n';
    act('rule.create', { id: id, text: text }, '规则已创建并刷新').then(function () { el('rule-new-id').value = ''; });
  });

  /* ---------- drill actions ---------- */
  el('btn-asset-add').addEventListener('click', function () {
    var target = el('asset-target').value.trim(); if (!target) { toast('目标必填'); return; }
    act('asset.add', { target: target, port: el('asset-port').value.trim(), service: el('asset-service').value.trim(), title: el('asset-title').value.trim() }, '资产已落库')
      .then(function () { el('asset-target').value = ''; el('asset-port').value = ''; el('asset-service').value = ''; el('asset-title').value = ''; });
  });
  el('btn-finding-add').addEventListener('click', function () {
    var title = el('finding-title').value.trim(); if (!title) { toast('标题必填'); return; }
    act('finding.add', { title: title, target: el('finding-target').value.trim(), severity: el('finding-severity').value, status: el('finding-status').value }, '发现已落库')
      .then(function () { el('finding-title').value = ''; el('finding-target').value = ''; });
  });
  el('btn-allow-add').addEventListener('click', function () {
    var host = el('allow-input').value.trim(); if (!host) { toast('先填主机'); return; }
    act('allow.add', { host: host }, '已登记').then(function () { el('allow-input').value = ''; });
  });
  el('allow-list').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var h = b.getAttribute('data-allow-del'); if (h) act('allow.remove', { host: h }, '已移除');
  });
  el('btn-report').addEventListener('click', function () {
    api('/api/action', { name: 'report', t: TOKEN }).then(function (r) {
      var out = el('report-out');
      if (r && r.error) { toast(r.error); return; }
      out.textContent = (r && r.text) || '(空)';
      out.classList.remove('hidden');
    });
  });

  /* ---------- host metrics (frame insets for the embedded renderer) ---------- */
  function reportMetrics() {
    api('/api/dock', {
      action: 'metrics',
      outerW: window.outerWidth, innerW: window.innerWidth,
      outerH: window.outerHeight, innerH: window.innerHeight,
      dpr: window.devicePixelRatio || 1
    });
  }
  reportMetrics();
  window.addEventListener('resize', function () { setTimeout(reportMetrics, 60); });

  refresh();
  setInterval(function () { if (!document.hidden) refresh(); }, 4000);
})();
</script>
</body>
</html>
"""
