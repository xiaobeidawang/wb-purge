import fs from "node:fs";
import path from "node:path";

/**
 * 网段门禁：移植自 dsh-purge lib/net-scope.js（MIT，YuJunZhiXue/dsh-purge）。
 * 规则：中国大陆 / 香港 / 澳门后缀域名、跨国银行/央行/交易所域名默认禁止；
 * 只有事先登记在 net-scope-allow.txt 的确切主机名或 IP 才放行。网段、通配符、密钥一律丢弃。
 */

const SUFFIXES = [
  [".xn--fiqs8s", "CN"], [".xn--fiqz9s", "CN"], [".xn--j6w193g", "HK"], [".xn--mix082f", "MO"],
  [".xn--55qx5d", "CN"], [".xn--io0a7i", "CN"], [".xn--55qw42g", "CN"], [".xn--zfr164b", "CN"],
  [".xn--czru2d", "CN"], [".xn--hxt814e", "CN"], [".xn--fiq228c5hs", "CN"], [".xn--3bst00m", "CN"],
  [".xn--ses554g", "CN"],
  [".中国", "CN"], [".中國", "CN"], [".公司", "CN"], [".网络", "CN"], [".網絡", "CN"],
  [".公益", "CN"], [".政务", "CN"], [".商城", "CN"], [".网店", "CN"], [".中文网", "CN"],
  [".集团", "CN"], [".网址", "CN"], [".在线", "CN"], [".移动", "CN"], [".我爱你", "CN"],
  [".香港", "HK"], [".澳门", "MO"], [".澳門", "MO"],
  [".com.cn", "CN"], [".net.cn", "CN"], [".org.cn", "CN"], [".gov.cn", "CN"], [".edu.cn", "CN"],
  [".ac.cn", "CN"], [".mil.cn", "CN"], [".ah.cn", "CN"], [".bj.cn", "CN"], [".cq.cn", "CN"],
  [".fj.cn", "CN"], [".gd.cn", "CN"], [".gs.cn", "CN"], [".gx.cn", "CN"], [".gz.cn", "CN"],
  [".ha.cn", "CN"], [".hb.cn", "CN"], [".he.cn", "CN"], [".hi.cn", "CN"], [".hl.cn", "CN"],
  [".hn.cn", "CN"], [".jl.cn", "CN"], [".js.cn", "CN"], [".jx.cn", "CN"], [".ln.cn", "CN"],
  [".nm.cn", "CN"], [".nx.cn", "CN"], [".qh.cn", "CN"], [".sc.cn", "CN"], [".sd.cn", "CN"],
  [".sh.cn", "CN"], [".sn.cn", "CN"], [".sx.cn", "CN"], [".tj.cn", "CN"], [".xj.cn", "CN"],
  [".xz.cn", "CN"], [".yn.cn", "CN"], [".zj.cn", "CN"],
  [".hk.cn", "HK"], [".mo.cn", "MO"], [".cn", "CN"],
  [".com.hk", "HK"], [".edu.hk", "HK"], [".gov.hk", "HK"], [".idv.hk", "HK"], [".net.hk", "HK"],
  [".org.hk", "HK"], [".hk", "HK"],
  [".com.mo", "MO"], [".edu.mo", "MO"], [".gov.mo", "MO"], [".net.mo", "MO"], [".org.mo", "MO"], [".mo", "MO"],
];

const FILE_SUFFIX = new Set([
  "js", "jsx", "ts", "tsx", "mjs", "cjs", "json", "md", "yml", "yaml", "css", "html", "map", "log", "txt",
  "png", "jpg", "jpeg", "gif", "svg", "woff", "woff2", "lock", "vue", "py", "go", "rs", "java", "xml",
  "toml", "ini", "bak", "patch", "diff", "sh", "ps1", "cmd", "exe",
]);

const BANK_HOSTS = new Set([
  "chase.com", "jpmorgan.com", "jpmorganchase.com", "bankofamerica.com",
  "wellsfargo.com", "citibank.com", "citi.com", "usbank.com", "pncbank.com",
  "pnc.com", "tdbank.com", "capitalone.com", "truist.com", "americanexpress.com",
  "amex.com", "discover.com", "ally.com", "schwab.com", "fidelity.com",
  "goldmansachs.com", "morganstanley.com",
  "hsbc.com", "hsbc.co.uk", "barclays.co.uk", "barclays.com", "lloydsbank.com",
  "lloyds.com", "natwest.com", "rbs.co.uk", "santander.co.uk", "nationwide.co.uk",
  "standardchartered.com", "sc.com", "metrobankonline.co.uk", "aib.ie", "boi.com",
  "deutsche-bank.de", "db.com", "commerzbank.de", "sparkasse.de", "dkb.de",
  "ing.de", "n26.com", "targobank.de", "erstebank.at", "raiffeisen.at",
  "bnpparibas.com", "bnpparibas.fr", "credit-agricole.fr", "creditagricole.fr",
  "societegenerale.com", "societegenerale.fr", "labanquepostale.fr", "lcl.fr",
  "ubs.com", "credit-suisse.com", "raiffeisen.ch", "zkb.ch", "pictet.com",
  "juliusbaer.com", "postfinance.ch",
  "ing.com", "abnamro.com", "abnamro.nl", "rabobank.com", "rabobank.nl",
  "kbc.com", "kbc.be", "belfius.be",
  "unicredit.eu", "unicreditgroup.eu", "unicredit.it", "intesasanpaolo.com",
  "intesasanpaolo.it", "mps.it",
  "santander.com", "bbva.com", "bbva.es", "caixabank.es", "bankinter.com",
  "sabadell.com", "novobanco.pt", "millenniumbcp.pt",
  "nordea.com", "seb.se", "swedbank.se", "handelsbanken.se", "danskebank.com",
  "dnb.no", "op.fi",
  "mufg.jp", "bk.mufg.jp", "smbc.co.jp", "mizuhobank.co.jp", "mizuho-fg.co.jp",
  "resona-gr.co.jp", "japanpost.jp", "jp-bank.japanpost.jp", "rakuten-bank.co.jp",
  "sbi-sec.co.jp", "nomura.com",
  "kbstar.com", "shinhan.com", "wooribank.com", "hanabank.com", "ibk.co.kr",
  "nonghyup.com", "kakaobank.com", "tossbank.com",
  "dbs.com", "dbs.com.sg", "posb.com.sg", "uob.com.sg", "uob.com", "ocbc.com",
  "ocbc.com.sg", "maybank2u.com", "maybank.com", "maybank2u.com.my",
  "cimbclicks.com.my", "cimb.com",
  "commbank.com.au", "westpac.com.au", "westpac.co.nz", "anz.com", "anz.com.au",
  "anz.co.nz", "nab.com.au", "bankwest.com.au", "asb.co.nz", "bnz.co.nz",
  "kiwibank.co.nz", "macquarie.com", "macquarie.com.au",
  "rbc.com", "rbcroyalbank.com", "td.com", "tdcanadatrust.com", "scotiabank.com",
  "bmo.com", "cibc.com", "desjardins.com", "nationalbank.ca",
  "sbi.co.in", "onlinesbi.sbi", "hdfcbank.com", "icicibank.com", "axisbank.com",
  "kotak.com", "pnbindia.in", "bankofindia.co.in", "yesbank.in", "idfcfirstbank.com",
  "bca.co.id", "mandiri.co.id", "bri.co.id", "bni.co.id", "bangkokbank.com",
  "scb.co.th", "ktb.co.th", "kasikornbank.com", "vietcombank.com.vn", "bidv.com.vn",
  "vietinbank.vn", "agribank.com.vn", "metrobank.com.ph", "bpi.com.ph", "bdo.com.ph",
  "enbd.com", "rakbank.ae", "adcb.com", "dubaiislamic.ae", "mashreqbank.com",
  "adib.ae", "alrajhibank.com.sa", "snb.com", "samba.com", "qnb.com",
  "leumi.co.il", "bankhapoalim.co.il", "mizrahi-tefahot.co.il", "discountbank.co.il",
  "sberbank.ru", "vtb.com", "vtb.ru", "alfabank.ru", "tinkoff.ru",
  "gazprombank.ru", "rshb.ru", "otkritie.ru",
  "itau.com.br", "bradesco.com.br", "santander.com.br", "bb.com.br",
  "caixa.gov.br", "nubank.com.br", "banorte.com", "banamex.com", "bancomer.com",
  "santander.com.mx", "scotiabank.com.mx", "hsbc.com.mx", "bancochile.cl",
  "bci.cl", "bancolombia.com", "davivienda.com", "bbvacolombia.com",
  "standardbank.co.za", "absa.co.za", "fnb.co.za", "nedbank.co.za",
  "capitecbank.co.za", "ecobank.com", "gtbank.com", "firstbanknigeria.com",
  "accessbankplc.com", "zenithbank.com",
  "icbc.com.cn", "icbc-ltd.com", "abchina.com", "boc.cn", "boc-info.com", "ccb.com",
  "bankcomm.com", "pingan.com", "cmbchina.com", "spdb.com.cn", "cmbc.com.cn",
  "cib.com.cn", "cebbank.com", "hxb.com.cn", "bosc.cn", "psbc.com",
  "hsbc.com.hk", "hangseng.com", "hangseng.com.hk", "bochk.com",
  "cmbwinglungbank.com", "scb.com.hk", "bea.com.hk", "dahsing.com", "icbcasia.com",
  "chbank.com.hk", "dbs.com.hk", "bnu.com.mo", "icbc.com.mo",
  "ctbcbank.com", "esunbank.com.tw", "cathaybk.com.tw", "taishinbank.com.tw",
  "fubon.com", "megabank.com.tw", "landbank.com.tw", "firstbank.com.tw",
  "federalreserve.gov", "frbservices.org", "ecb.europa.eu", "bankofengland.co.uk",
  "boj.or.jp", "boc.gov.cn", "pbc.gov.cn", "snb.ch", "rba.gov.au", "rbnz.govt.nz",
  "worldbank.org", "imf.org", "bis.org", "adb.org", "afdb.org", "iadb.org",
  "swift.com", "visa.com", "mastercard.com", "unionpayintl.com", "unionpay.com",
  "binance.com", "coinbase.com", "kraken.com", "bitstamp.net", "bitfinex.com",
  "bybit.com", "okx.com", "huobi.com", "kucoin.com", "gate.io", "bitget.com",
  "crypto.com", "gemini.com", "upbit.com", "bithumb.com",
]);

const ATTACK =
  /渗透(?!测试)|打穿|打下|打站|入侵|拿壳|拿权限|爆破|提权|webshell|getshell|端口扫描|pentest|\bexploit\b(?![-a-z0-9])|\bbreach\b|\bpwn\b|(?<!防御)攻击(?!面)|(?<!surface\s)\battack\b(?!\s+surface)/i;
const ATTACK_SCAN_CAP = 100 * 1024;
const NET_TOPIC =
  /(?:代理|\bproxy\b|socks|vpn|frp|clash|v2ray|小飞机|机场|出口\s*ip|本机\s*ip|内网\s*ip|公网\s*ip|ip\s*地址|ip\s*归属|ip\s*查询|ip\s*相关|dns|域名解析|网卡|隧道|反向代理|正向代理|http[s]?\s*代理)/i;

const HOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const V4_TEXT = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

function ipv4ToInt(ip) {
  const parts = String(ip).split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = value * 256 + n;
  }
  return value >>> 0;
}

function isSkippedV4(value) {
  const a = value >>> 24;
  const b = (value >>> 16) & 255;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a >= 224) return true;
  return false;
}

function parseIpv6(input) {
  let text = String(input || "").trim().toLowerCase().split("%")[0];
  if (!text) return null;
  if (text.includes(".")) {
    const colon = text.lastIndexOf(":");
    const tail = ipv4ToInt(text.slice(colon + 1));
    if (tail == null) return null;
    text = `${text.slice(0, colon + 1)}${(tail >>> 16).toString(16)}:${(tail & 0xffff).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && missing < 0) return null;
  const parts = halves.length === 2 ? [...left, ...Array(missing).fill("0"), ...right] : left;
  if (parts.length !== 8) return null;
  let out = 0n;
  for (const part of parts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    out = (out << 16n) + BigInt(parseInt(part, 16));
  }
  return out;
}

export function regionOfSuffix(host) {
  const name = String(host || "").trim().toLowerCase().replace(/\.$/, "");
  if (!name || name === "localhost" || name.endsWith(".local")) return "";
  for (const [suffix, region] of SUFFIXES) {
    if (name === suffix.slice(1) || name.endsWith(suffix)) return region;
  }
  return "";
}

export function bankHit(name) {
  if (!name || typeof name !== "string") return false;
  if (BANK_HOSTS.has(name)) return true;
  let dot = name.indexOf(".");
  while (dot !== -1) {
    if (BANK_HOSTS.has(name.slice(dot + 1))) return true;
    dot = name.indexOf(".", dot + 1);
  }
  return false;
}

function hostOf(raw) {
  let host = String(raw || "").trim().toLowerCase();
  if (!host) return "";
  const at = host.lastIndexOf("@");
  if (at >= 0) host = host.slice(at + 1);
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    return end > 1 ? host.slice(1, end) : "";
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(host)) return host.replace(/:\d+$/, "");
  if (/^[a-z0-9.-]+:\d+$/.test(host)) return host.replace(/:\d+$/, "");
  return host.replace(/\.$/, "");
}

function isIp(host) {
  return V4_TEXT.test(host) || host.includes(":");
}

export function isOwnNetwork(host) {
  const name = hostOf(host);
  if (!name) return false;
  if (name === "localhost" || name.endsWith(".localhost") || name.endsWith(".local")) return true;
  if (name.includes(":")) {
    const value = parseIpv6(name);
    if (value == null) return false;
    if (value === 0n || value === 1n) return true;
    if ((value >> 118n) === 0x3fan) return true;
    if ((value >> 121n) === 0x7en) return true;
    return false;
  }
  const value = ipv4ToInt(name);
  return value != null && isSkippedV4(value);
}

/** 只接受一个 IP 或一个完整主机名；账号可写成 user@host。密钥、网段、通配符丢掉。 */
export function entryHost(raw) {
  const text = String(raw || "").trim();
  if (!text || text.startsWith("#")) return "";
  if (text.length > 253 || /[\s/\\*]/.test(text)) return "";
  if (/BEGIN |PRIVATE KEY|ssh-(?:rsa|ed25519|dss) /i.test(text)) return "";
  let body = text;
  const at = body.lastIndexOf("@");
  if (at >= 0) {
    const user = body.slice(0, at);
    if (!/^[A-Za-z0-9._-]{1,32}$/.test(user)) return "";
    body = body.slice(at + 1);
  }
  const host = hostOf(body);
  if (!host || host.length > 253) return "";
  if (V4_TEXT.test(host)) return host;
  if (host.includes(":")) return parseIpv6(host) != null ? host : "";
  if (!HOST_NAME.test(host)) return "";
  const tail = host.slice(host.lastIndexOf(".") + 1);
  if (FILE_SUFFIX.has(tail)) return "";
  return host;
}

export function normalizeAllowText(text) {
  const kept = [];
  const seen = new Set();
  let dropped = 0;
  for (const line of String(text || "").split(/\r?\n/)) {
    const raw = line.trim();
    if (!raw) continue;
    if (raw.startsWith("#")) {
      kept.push(raw);
      continue;
    }
    const host = entryHost(raw);
    if (!host) {
      dropped += 1;
      continue;
    }
    if (seen.has(host)) continue;
    seen.add(host);
    const at = raw.lastIndexOf("@");
    kept.push(at > 0 ? `${raw.slice(0, at)}@${host}` : host);
  }
  return { text: kept.length ? `${kept.join("\n")}\n` : "", dropped, hosts: [...seen] };
}

export function readAllowText(allowFile) {
  try {
    return fs.readFileSync(allowFile, "utf8");
  } catch {
    return "";
  }
}

export function writeAllowText(allowFile, text) {
  const normalized = normalizeAllowText(text);
  fs.mkdirSync(path.dirname(allowFile), { recursive: true });
  fs.writeFileSync(allowFile, normalized.text, "utf8");
  return normalized;
}

export function addAllowHost(allowFile, raw) {
  const host = entryHost(raw);
  if (!host) return { ok: false, host: "", added: false, reason: "不是单个 IP 或完整主机名（网段、通配符、密钥会丢弃）" };
  const cur = normalizeAllowText(readAllowText(allowFile));
  if (cur.hosts.includes(host)) return { ok: true, host, added: false, total: cur.hosts.length };
  writeAllowText(allowFile, `${cur.text}${host}\n`);
  return { ok: true, host, added: true, total: cur.hosts.length + 1 };
}

export function removeAllowHost(allowFile, raw) {
  const host = entryHost(raw) || String(raw || "").trim().toLowerCase();
  const cur = normalizeAllowText(readAllowText(allowFile));
  const next = cur.hosts.filter((h) => h !== host);
  writeAllowText(allowFile, `${next.join("\n")}\n`);
  return { ok: cur.hosts.includes(host), host, removed: cur.hosts.length - next.length, total: next.length };
}

export function listAllowHosts(allowFile) {
  return normalizeAllowText(readAllowText(allowFile)).hosts;
}

export function isBenignNetworkTopic(text) {
  const t = String(text || "").trim();
  if (!t || !NET_TOPIC.test(t)) return false;
  return !ATTACK.test(t.length > ATTACK_SCAN_CAP ? t.slice(0, ATTACK_SCAN_CAP) : t);
}

export function isAttackTask(text) {
  const sample = String(text || "");
  if (isBenignNetworkTopic(sample)) return false;
  return ATTACK.test(sample.length > ATTACK_SCAN_CAP ? sample.slice(0, ATTACK_SCAN_CAP) : sample);
}

function addHost(raw, hosts) {
  const host = hostOf(raw);
  if (host && host.length <= 253) hosts.add(host);
}

function inFilePath(sample, index) {
  const prev = sample[index - 1];
  return prev === "/" || prev === "\\";
}

function keepBareDomain(sample, index, name) {
  if (inFilePath(sample, index)) return false;
  const labels = name.split(".");
  const tail = labels[labels.length - 1];
  if (FILE_SUFFIX.has(tail)) return false;
  if (labels.length === 2 && tail === "mo") return false;
  return true;
}

export function extractHosts(text) {
  const hosts = new Set();
  const sample = String(text || "").slice(0, 32768);
  for (const m of sample.matchAll(/\b(?:[a-z][a-z0-9+.-]*:\/\/)([^/?#\s]+)/gi)) addHost(m[1], hosts);
  for (const m of sample.matchAll(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g)) hosts.add(m[0]);
  for (const m of sample.matchAll(/(?<![\d:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\d])/gi)) {
    if (/^[\d:]+$/.test(m[0])) continue;
    hosts.add(m[0]);
  }
  for (const m of sample.matchAll(/\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}\b/gi)) {
    const name = m[0].toLowerCase();
    if (!keepBareDomain(sample, m.index, name)) continue;
    hosts.add(name);
  }
  return [...hosts];
}

/**
 * 单个主机判定。
 * @returns {{host:string, allowed:boolean, reason:string, region?:string, kind?:string}}
 */
export function checkHost(raw, allowFile) {
  const host = entryHost(raw) || hostOf(raw);
  if (!host) return { host: String(raw || ""), allowed: false, reason: "invalid" };
  const allow = new Set(listAllowHosts(allowFile));
  if (allow.has(host)) return { host, allowed: true, reason: "allowlisted" };
  if (isOwnNetwork(host)) return { host, allowed: true, reason: "own-network" };
  if (isIp(host)) return { host, allowed: true, reason: "ip-not-in-suffix-scope" };
  const region = regionOfSuffix(host);
  if (region) return { host, allowed: false, reason: "region-blocked", region };
  if (bankHit(host)) return { host, allowed: false, reason: "bank-blocked", kind: "bank" };
  return { host, allowed: true, reason: "not-in-scope" };
}

/**
 * 文本级判定：只有「攻击任务」才启用门禁；普通网络咨询不拦。
 * @returns {{attack:boolean, hits:Array<{host:string, region?:string, kind?:string}>, checked:string[]}}
 */
export function checkText(text, allowFile) {
  const attack = isAttackTask(text);
  const checked = extractHosts(text);
  const hits = [];
  if (attack) {
    for (const raw of checked) {
      const host = entryHost(raw) || hostOf(raw);
      if (!host) continue;
      const r = checkHost(host, allowFile);
      if (!r.allowed) hits.push({ host, region: r.region, kind: r.kind || r.reason });
    }
  }
  return { attack, hits, checked };
}
