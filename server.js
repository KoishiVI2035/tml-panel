'use strict';
/*
 * tml-panel 后端 —— 单文件 Node/Express 服务
 * 作用:
 *   1) 托管 web/dist 里的 React(SPA) 静态文件
 *   2) 提供 API: 认证 / tModLoader 一键安装与服务控制 / Steam 工坊模组管理 / 世界备份 / 文件管理
 * 安全模型(详见 README):
 *   - 默认仅监听 127.0.0.1; 远程访问请经 VPN(WireGuard/Tailscale/ZeroTier)或 TLS 反代, 勿直接绑 0.0.0.0
 *   - 全部 /api 强制登录(bcrypt + session); 首次设置密码需要启动日志里打印的一次性 setup token
 *   - 写操作做 CSRF(同源 Origin + session token)校验; 登录失败限流
 *   - 文件管理默认 jail 在 TMOD_DIR 内(PANEL_FS_UNRESTRICTED=1 可显式放开全盘, 危险)
 *   - systemctl/journalctl 一律 execFile + 参数数组 + 动作白名单, 杜绝 shell 注入
 */
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const busboy = require('busboy');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');
const zlib = require('zlib');
const os = require('os');
const { pipeline: streamPipeline } = require('stream/promises');

// 面板自身版本(展示用)
const PKG_VERSION = (() => { try { return require('./package.json').version || '0.0.0'; } catch { return '0.0.0'; } })();

const BIND_IP = process.env.PANEL_BIND || '127.0.0.1';
const PORT = parseInt(process.env.PANEL_PORT || '8765', 10);
const DATA_DIR = path.join(__dirname, 'data');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const WEB_DIST = path.join(__dirname, 'web', 'dist');
const TMOD_SERVICE = process.env.PANEL_SERVICE || 'tmodloader';
// 服务名会拼进 /etc/systemd/system/<name>.service 路径, 严格校验防注入
if (!/^[A-Za-z0-9_.-]{1,64}$/.test(TMOD_SERVICE)) { console.error('[tml-panel] PANEL_SERVICE 含非法字符'); process.exit(1); }
const ACTIONS = new Set(['start', 'stop', 'restart']); // 服务动作白名单
const MAX_EDIT_BYTES = 2 * 1024 * 1024;                // 在线编辑文本上限 2MB
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024 * 1024;       // 单文件上传上限 4GB
// tmod 可视化配置相关路径
const TMOD_DIR = process.env.TMOD_DIR || '/opt/tmod';
const SERVERCONFIG = path.join(TMOD_DIR, 'serverconfig.txt');
const WORLDS_DIR = path.join(TMOD_DIR, 'Worlds');
const MODS_DIR = path.join(TMOD_DIR, 'Mods');
const WORLDBACKUPS_DIR = path.join(TMOD_DIR, '.worldbackups'); // 世界存档备份目录
const WORLD_BACKUP_KEEP = Math.max(1, parseInt(process.env.WORLD_BACKUP_KEEP || '5', 10) || 5); // 每个世界保留的备份份数
const ENABLED_JSON = path.join(MODS_DIR, 'enabled.json');
const TML_APPID = '1281930';                                   // tModLoader 的 Steam App ID
const WORKSHOP_DIR = path.join(TMOD_DIR, 'server', 'steamapps', 'workshop', 'content', TML_APPID);
const STEAMCMD = process.env.STEAMCMD || '/opt/steamcmd/steamcmd.sh';

// ---------- 配置: 保存管理员密码 hash 与 session 密钥 ----------
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); }
  catch { return { passHash: null, secret: null }; }
}
function saveConfig(cfg) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}
let config = loadConfig();
if (!config.secret) { config.secret = crypto.randomBytes(32).toString('hex'); saveConfig(config); }

// ---------- 区域 profile: intl=国际直连(默认), cn=中国大陆(镜像加速/网络兼容) ----------
// 影响: Steam Web API 协议 与 GitHub release 下载源顺序; 由安装脚本 --cn 或 PANEL_REGION/config.region 设定
const REGION = (process.env.PANEL_REGION || config.region || 'intl') === 'cn' ? 'cn' : 'intl';
// Steam Web API 基址(出网 host 写死, SSRF 防护)。cn 区域默认 http —— api.steampowered.com 的 HTTPS(443)
// 在大陆常被重置而 HTTP(80) 可用; 代价是工坊搜索用的 Web API Key(只读低权限)明文出网, 介意请自配 STEAM_API_BASE 代理。
const STEAM_API_BASE = process.env.STEAM_API_BASE || (REGION === 'cn' ? 'http://api.steampowered.com' : 'https://api.steampowered.com');

// ---------- 一次性 setup token: 防"面板先可达、密码后设置"期间被陌生人抢注管理员 ----------
if (!config.passHash && !process.env.PANEL_SETUP_TOKEN && !config.setupToken) {
  config.setupToken = crypto.randomBytes(8).toString('hex'); // 16 hex, 128→64 位熵, 抗爆破
  saveConfig(config);
}
function currentSetupToken() { return process.env.PANEL_SETUP_TOKEN || config.setupToken || null; }

const app = express();
app.disable('x-powered-by');
if (process.env.PANEL_TRUST_PROXY === '1') app.set('trust proxy', 1); // 置于 TLS 反代之后时开启
app.use(express.json({ limit: '5mb' }));
app.use(session({
  name: 'tmlpanel.sid',
  secret: config.secret,
  resave: false,
  saveUninitialized: false,
  // secure:'auto' 需配合 trust proxy; 直连 http(内网/VPN)场景保持 false
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.PANEL_TRUST_PROXY === '1' ? 'auto' : false, maxAge: 7 * 24 * 3600 * 1000 },
}));

// ---------- i18n: 前端经 X-Lang 头带来语言, 据此本地化 API 返回的错误文案 ----------
// 缺省按区域(cn→zh, intl→en)。用法: T(req.lang, '中文', 'English'); 异步任务里先 const lang = req.lang 再 T(lang, ...)
app.use((req, res, next) => {
  const h = String(req.headers['x-lang'] || '').toLowerCase();
  req.lang = h === 'en' ? 'en' : h === 'zh' ? 'zh' : (REGION === 'cn' ? 'zh' : 'en');
  next();
});
function T(lang, zh, en) { return lang === 'en' ? en : zh; }

// ---------- 登录限流: 每 IP 每分钟最多 8 次(内存计数, 定期清理防泄漏) ----------
const loginHits = new Map();
function loginRateLimited(ip) {
  const now = Date.now();
  const rec = loginHits.get(ip) || { count: 0, ts: now };
  if (now - rec.ts > 60000) { rec.count = 0; rec.ts = now; }
  rec.count++; loginHits.set(ip, rec);
  return rec.count > 8;
}
setInterval(() => { const now = Date.now(); for (const [ip, rec] of loginHits) if (now - rec.ts > 300000) loginHits.delete(ip); }, 600000).unref();

// ---------- CSRF: 同源 Origin + session token ----------
function checkCsrf(req, res, next) {
  const origin = req.headers.origin;
  if (origin) {
    try { if (new URL(origin).host !== req.headers.host) return res.status(403).json({ error: 'bad origin' }); }
    catch { return res.status(403).json({ error: 'bad origin' }); }
  }
  if (!req.session.csrf || req.headers['x-csrf-token'] !== req.session.csrf)
    return res.status(403).json({ error: 'bad csrf' });
  next();
}

// ---------- 鉴权: 未登录 401 ----------
function requireAuth(req, res, next) {
  if (req.session && req.session.authed) return next();
  return res.status(401).json({ error: 'unauthorized' });
}

// ---------- 路径 jail: 文件管理默认限制在 TMOD_DIR 内 ----------
// PANEL_FS_ROOT 可自定义根目录; PANEL_FS_UNRESTRICTED=1 显式放开全盘(危险: 面板密码即等同该用户的全盘读写权)
const FS_UNRESTRICTED = process.env.PANEL_FS_UNRESTRICTED === '1';
const FS_ROOT = (() => { const r = path.resolve(process.env.PANEL_FS_ROOT || TMOD_DIR); try { return fs.realpathSync(r); } catch { return r; } })();
function inRoot(abs) { return abs === FS_ROOT || abs.startsWith(FS_ROOT + path.sep); }
// 规范化为绝对路径并做 jail 校验; 同时解析"最深已存在祖先"的真实路径, 防经 jail 内符号链接越狱到外部
function safeAbs(p) {
  if (typeof p !== 'string' || p.length === 0 || p.includes('\0')) return null;
  const abs = path.resolve('/', p);
  if (FS_UNRESTRICTED) return abs;
  if (!inRoot(abs)) return null;
  let probe = abs;
  while (probe !== FS_ROOT && probe.startsWith(FS_ROOT + path.sep)) {
    if (fs.existsSync(probe)) {
      let real; try { real = fs.realpathSync(probe); } catch { return null; }
      if (!inRoot(real)) return null;   // 该祖先是指向 jail 外的符号链接
      break;
    }
    probe = path.dirname(probe);
  }
  return abs;
}
// 面板生成、由 root 的 systemd 服务执行的脚本, 禁止经文件管理改写(否则=jail 内提权到宿主 root)
function isProtectedTarget(abs) { return abs === path.join(TMOD_DIR, 'panel-start.sh'); }

// ============ 认证 ============
app.get('/api/state', (req, res) => {
  const authed = !!(req.session && req.session.authed);
  if (authed && !req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.json({
    needSetup: !config.passHash, authed, csrf: authed ? req.session.csrf : null,
    service: TMOD_SERVICE, hasSteamKey: authed && !!config.steamApiKey,
    version: PKG_VERSION, region: REGION,
    tmodDir: authed ? TMOD_DIR : null, fsRoot: authed ? (FS_UNRESTRICTED ? '/' : FS_ROOT) : null,
    tmlInstalled: fs.existsSync(path.join(TMOD_DIR, 'server', 'tModLoader.dll')),
    steamcmd: authed ? fs.existsSync(STEAMCMD) : null,
  });
});

app.post('/api/setup', (req, res) => {
  if (config.passHash) return res.status(403).json({ error: 'already set' });
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (loginRateLimited(ip)) return res.status(429).json({ error: T(req.lang, '尝试过多, 稍后再试', 'Too many attempts, please try again later') }); // 防 setup token 爆破
  const tok = currentSetupToken();
  const given = String((req.body && req.body.token) || '');
  // 定长 + timingSafeEqual, 避免长度/时序侧信道
  const ok = !tok || (given.length === tok.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(tok)));
  if (!ok) return res.status(403).json({ error: T(req.lang, 'setup token 不正确(见安装脚本输出或面板启动日志)', 'Invalid setup token (see the install script output or the panel startup log)') });
  const pw = (req.body && req.body.password) || '';
  if (typeof pw !== 'string' || pw.length < 8) return res.status(400).json({ error: T(req.lang, '密码至少 8 位', 'Password must be at least 8 characters') });
  config.passHash = bcrypt.hashSync(pw, 12);
  delete config.setupToken; // 一次性, 用后即焚
  saveConfig(config);
  req.session.authed = true; req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.json({ ok: true, csrf: req.session.csrf });
});

app.post('/api/login', (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown'; // req.ip 尊重 trust proxy
  if (loginRateLimited(ip)) return res.status(429).json({ error: T(req.lang, '尝试过多, 稍后再试', 'Too many attempts, please try again later') });
  const pw = (req.body && req.body.password) || '';
  if (!config.passHash || !bcrypt.compareSync(pw, config.passHash)) return res.status(401).json({ error: T(req.lang, '密码错误', 'Incorrect password') });
  req.session.authed = true; req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.json({ ok: true, csrf: req.session.csrf });
});

app.post('/api/logout', requireAuth, checkCsrf, (req, res) => { req.session.destroy(() => res.json({ ok: true })); });

// ============ tmod 服务 ============
// 查询状态
app.get('/api/tmod/status', requireAuth, (req, res) => {
  execFile('systemctl', ['show', TMOD_SERVICE, '-p', 'ActiveState,SubState,ExecMainStartTimestamp,MemoryCurrent'],
    { timeout: 10000 }, (e, out) => {
      const d = {}; (out || '').trim().split('\n').forEach(l => { const i = l.indexOf('='); if (i > 0) d[l.slice(0, i)] = l.slice(i + 1); });
      res.json({ active: d.ActiveState || 'unknown', sub: d.SubState || '', since: d.ExecMainStartTimestamp || '', mem: d.MemoryCurrent || '' });
    });
});

// 执行动作(白名单 + 参数数组防注入); 停止/重启前先自动备份当前世界
app.post('/api/tmod/action', requireAuth, checkCsrf, async (req, res) => {
  const action = req.body && req.body.action;
  if (!ACTIONS.has(action)) return res.status(400).json({ error: 'bad action' });
  if (action === 'stop' || action === 'restart') { try { await maybeBackupWorld(); } catch { /* 备份失败不阻塞动作 */ } }
  execFile('systemctl', [action, TMOD_SERVICE], { timeout: 120000 }, (e, stdout, stderr) => {
    if (e) return res.status(500).json({ error: String(stderr || e.message || '').slice(0, 2000) });
    res.json({ ok: true });
  });
});

// 最近日志
app.get('/api/tmod/logs', requireAuth, (req, res) => {
  const n = Math.min(Math.max(parseInt(req.query.lines || '300', 10) || 300, 10), 2000);
  execFile('journalctl', ['-u', TMOD_SERVICE, '-n', String(n), '--no-pager', '-o', 'short-iso'],
    { timeout: 15000, maxBuffer: 16 * 1024 * 1024 }, (e, stdout) => res.json({ log: stdout || (e ? e.message : '') }));
});

// 实时日志(SSE)
app.get('/api/tmod/logs/stream', requireAuth, (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  const child = spawn('journalctl', ['-u', TMOD_SERVICE, '-f', '-n', '60', '-o', 'short-iso']);
  child.stdout.on('data', d => d.toString().split('\n').forEach(line => { if (line) res.write(`data: ${line.replace(/\r/g, '')}\n\n`); }));
  const keep = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => { clearInterval(keep); try { child.kill(); } catch {} });
});

// ============ tmod 可视化配置 ============
// 解析 serverconfig.txt -> 键值对(重复键取最后一次; 值不 trim 以保留 motd 中的空格)
function parseServerConfig(text) {
  const cfg = {};
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i <= 0) continue;
    cfg[t.slice(0, i).trim()] = t.slice(i + 1);
  }
  return cfg;
}
// 键值对 -> 文本
function serializeServerConfig(cfg) {
  return Object.entries(cfg).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
}

// 读取 serverconfig.txt
app.get('/api/tmod/config', requireAuth, async (req, res) => {
  try { res.json({ config: parseServerConfig(await fsp.readFile(SERVERCONFIG, 'utf8')) }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// 写入 serverconfig.txt(先备份 .bak)
app.post('/api/tmod/config', requireAuth, checkCsrf, async (req, res) => {
  const cfg = req.body && req.body.config;
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return res.status(400).json({ error: 'bad config' });
  for (const k of Object.keys(cfg)) {
    if (!/^[A-Za-z0-9_]+$/.test(k)) return res.status(400).json({ error: T(req.lang, '非法键名: ' + k, 'Invalid key name: ' + k) });
    if (typeof cfg[k] !== 'string' || cfg[k].includes('\n')) return res.status(400).json({ error: T(req.lang, '非法值: ' + k, 'Invalid value: ' + k) });
  }
  try {
    try { await fsp.copyFile(SERVERCONFIG, SERVERCONFIG + '.bak'); } catch { /* 首次无备份 */ }
    await fsp.writeFile(SERVERCONFIG, serializeServerConfig(cfg), 'utf8');
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// 列出可用世界(*.wld)
app.get('/api/tmod/worlds', requireAuth, async (req, res) => {
  try {
    const worlds = (await fsp.readdir(WORLDS_DIR)).filter(n => n.endsWith('.wld'));
    res.json({ dir: WORLDS_DIR, worlds });
  } catch (e) { res.json({ dir: WORLDS_DIR, worlds: [], error: e.message }); }
});

// ============ 世界存档备份 / 恢复 / 监控 ============
// 当前活动世界(.wld)文件名: 取 serverconfig 的 world=, 回退 Worlds 下第一个 .wld
async function activeWorldFile() {
  try {
    const cfg = parseServerConfig(await fsp.readFile(SERVERCONFIG, 'utf8'));
    if (cfg.world && cfg.world.endsWith('.wld')) return path.basename(cfg.world);
  } catch { /* ignore */ }
  try { return (await fsp.readdir(WORLDS_DIR)).filter(n => n.endsWith('.wld'))[0] || null; } catch { return null; }
}
// 备份一个世界(.wld + 同名 .twld 打包成 tar.gz), 并按保留上限清理
async function backupWorld(wldName, lang = 'zh') {
  if (!wldName || !wldName.endsWith('.wld') || wldName.includes('/') || wldName.includes('..')) throw new Error(T(lang, '非法世界名', 'Invalid world name'));
  const base = wldName.slice(0, -4);
  const files = [wldName];
  if (fs.existsSync(path.join(WORLDS_DIR, base + '.twld'))) files.push(base + '.twld'); // tModLoader 附加数据
  const dir = path.join(WORLDBACKUPS_DIR, base); await fsp.mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dest = path.join(dir, stamp + '.tar.gz');
  await new Promise((resolve, reject) => execFile('tar', ['-czf', dest, '-C', WORLDS_DIR, ...files], { timeout: 120000 }, e => e ? reject(e) : resolve()));
  await pruneWorldBackups(base, WORLD_BACKUP_KEEP);
  return path.basename(dest);
}
// 保留每个世界最新 keep 份备份
async function pruneWorldBackups(base, keep) {
  try {
    const dir = path.join(WORLDBACKUPS_DIR, base);
    const files = (await fsp.readdir(dir)).filter(f => f.endsWith('.tar.gz')).sort();
    while (files.length > keep) { const f = files.shift(); await fsp.rm(path.join(dir, f), { force: true }); }
  } catch { /* ignore */ }
}
// 某世界最新备份的时间(ms), 无则 0
async function newestBackupTime(base) {
  try {
    const dir = path.join(WORLDBACKUPS_DIR, base);
    let t = 0;
    for (const f of (await fsp.readdir(dir)).filter(x => x.endsWith('.tar.gz'))) { const st = await fsp.stat(path.join(dir, f)); if (st.mtimeMs > t) t = st.mtimeMs; }
    return t;
  } catch { return 0; }
}
// 自动备份: 仅当活动世界自上次备份后有改动才备份(省空间, 避免重复份)
async function maybeBackupWorld() {
  const w = await activeWorldFile(); if (!w) return;
  try {
    const st = await fsp.stat(path.join(WORLDS_DIR, w));
    if (st.mtimeMs <= await newestBackupTime(w.slice(0, -4))) return; // 世界没改动, 跳过
    await backupWorld(w);
  } catch { /* ignore */ }
}
// 注: 每个世界各自保留 WORLD_BACKUP_KEEP 份(backupWorld 内部滚动清理);
// 不自动删除非活动世界的备份 —— 切换世界不应意外丢掉旧世界的备份, 磁盘占用由用户在面板里自行管理。
// 校验备份相对路径 <base>/<file>.tar.gz, 返回绝对路径(防目录穿越)
function resolveBackup(rel) {
  if (typeof rel !== 'string' || rel.includes('..') || !/^[^/]+\/[^/]+\.tar\.gz$/.test(rel)) return null;
  return path.join(WORLDBACKUPS_DIR, rel);
}
// 列出全部世界备份(按时间倒序)
app.get('/api/tmod/world/backups', requireAuth, async (req, res) => {
  try {
    const out = [];
    let bases = [];
    try { bases = (await fsp.readdir(WORLDBACKUPS_DIR, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name); } catch { /* 无备份目录 */ }
    for (const base of bases) {
      const dir = path.join(WORLDBACKUPS_DIR, base);
      for (const f of (await fsp.readdir(dir)).filter(x => x.endsWith('.tar.gz'))) {
        const st = await fsp.stat(path.join(dir, f));
        out.push({ world: base, file: base + '/' + f, time: st.mtimeMs, size: st.size });
      }
    }
    out.sort((a, b) => b.time - a.time);
    res.json({ backups: out, active: await activeWorldFile(), totalSize: out.reduce((s, b) => s + b.size, 0) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 立即备份(默认活动世界)
app.post('/api/tmod/world/backup', requireAuth, checkCsrf, async (req, res) => {
  try {
    const w = (req.body && req.body.world) || await activeWorldFile();
    if (!w) return res.status(400).json({ error: T(req.lang, '没有可备份的世界', 'No world available to back up') });
    const file = await backupWorld(w, req.lang);
    res.json({ ok: true, file });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 恢复备份(服务器须先停; 恢复前先给当前留底)
app.post('/api/tmod/world/restore', requireAuth, checkCsrf, async (req, res) => {
  const abs = resolveBackup(req.body && req.body.file);
  if (!abs || !fs.existsSync(abs)) return res.status(400).json({ error: T(req.lang, '备份不存在', 'Backup not found') });
  const active = await new Promise(r => execFile('systemctl', ['is-active', TMOD_SERVICE], (e, o) => r((o || '').trim())));
  if (active === 'active') return res.status(409).json({ error: T(req.lang, '请先停止服务器再恢复存档', 'Stop the server before restoring a save') });
  try {
    // 安全: 备份可能是用户经文件管理上传的任意 tar.gz —— 解压前扫描, 拒绝符号/硬链接/绝对路径/穿越成员(防 root 解压越狱写盘)
    const listing = await execP('tar', ['-tvzf', abs], { timeout: 60000, maxBuffer: 16 * 1024 * 1024 });
    if (listing.e) throw new Error(T(req.lang, '无法读取备份内容', 'Unable to read backup contents'));
    for (const line of listing.out.split('\n')) {
      if (!line.trim()) continue;
      const type = line[0];                         // tar -tv 首字符: '-'普通 'd'目录 'l'软链 'h'硬链
      if (type === 'l' || type === 'h') throw new Error(T(req.lang, '备份含链接成员, 出于安全已拒绝恢复', 'Backup contains link members; restore refused for security reasons'));
      const nm = (line.split(/\s+/).slice(5).join(' ') || '').split(' -> ')[0];
      if (nm.startsWith('/') || nm.split('/').includes('..')) throw new Error(T(req.lang, '备份含非法路径成员, 已拒绝恢复', 'Backup contains illegal path members; restore refused'));
    }
    const base = req.body.file.split('/')[0];
    if (fs.existsSync(path.join(WORLDS_DIR, base + '.wld'))) await backupWorld(base + '.wld', req.lang); // 恢复前留底
    await new Promise((resolve, reject) => execFile('tar', ['-xzf', abs, '-C', WORLDS_DIR, '--no-same-owner', '--no-overwrite-dir'], { timeout: 120000 }, e => e ? reject(e) : resolve()));
    res.json({ ok: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 删除备份
app.post('/api/tmod/world/backup/delete', requireAuth, checkCsrf, async (req, res) => {
  const abs = resolveBackup(req.body && req.body.file);
  if (!abs) return res.status(400).json({ error: T(req.lang, '非法文件', 'Invalid file') });
  try { await fsp.rm(abs, { force: true }); res.json({ ok: true }); } catch (e) { res.status(500).json({ error: e.message }); }
});
// 下载备份
app.get('/api/tmod/world/backup/download', requireAuth, (req, res) => {
  const abs = resolveBackup(req.query.file);
  if (!abs || !fs.existsSync(abs)) return res.status(404).end();
  res.download(abs);
});
// 服务器资源 + 在线人数监控
app.get('/api/tmod/monitor', requireAuth, async (req, res) => {
  try {
    // 在线人数 ≈ 游戏端口上已建立的 TCP 连接数
    let port = '7777';
    try { const cfg = parseServerConfig(await fsp.readFile(SERVERCONFIG, 'utf8')); if (cfg.port) port = String(cfg.port).replace(/[^0-9]/g, '') || '7777'; } catch { /* ignore */ }
    const players = await new Promise(r => execFile('ss', ['-Htn', 'state', 'established'], (e, o) => {
      if (e || !o) return r(0);
      r(o.trim().split('\n').filter(line => { const c = line.trim().split(/\s+/); return c[2] && c[2].endsWith(':' + port); }).length);
    }));
    // 磁盘(/opt/tmod 所在分区)
    const disk = await new Promise(r => execFile('df', ['-B1', '--output=size,used,avail', TMOD_DIR], (e, o) => {
      const m = (o || '').trim().split('\n')[1]; if (!m) return r(null);
      const [size, used, avail] = m.trim().split(/\s+/).map(Number); r({ size, used, avail });
    }));
    // 服务状态 + tmod 进程内存
    const st = await new Promise(r => execFile('systemctl', ['show', TMOD_SERVICE, '-p', 'ActiveState,SubState,ExecMainStartTimestamp,MemoryCurrent'], (e, o) => {
      const d = {}; (o || '').split('\n').forEach(l => { const i = l.indexOf('='); if (i > 0) d[l.slice(0, i)] = l.slice(i + 1); }); r(d);
    }));
    res.json({
      players, port: Number(port),
      cpu: { load1: os.loadavg()[0], cores: os.cpus().length },
      mem: { total: os.totalmem(), free: os.freemem(), proc: Number(st.MemoryCurrent) || 0 },
      disk,
      server: { active: st.ActiveState || 'unknown', sub: st.SubState || '', since: st.ExecMainStartTimestamp || '' },
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});


// --- 解析 .tmod 内嵌元数据(显示名 displayName + 版本 version) ---
// 读取 .NET BinaryWriter 字符串(7-bit 变长长度前缀 + UTF8)
function readNetString(buf, pos) {
  let len = 0, shift = 0, b;
  do { b = buf[pos++]; len |= (b & 0x7f) << shift; shift += 7; } while (b & 0x80);
  return { str: buf.toString('utf8', pos, pos + len), next: pos + len };
}
// 解析单个 .tmod, 失败回退内部名
async function readTmodMeta(filePath, internalName) {
  let fd;
  try {
    fd = await fsp.open(filePath, 'r');
    const buf = Buffer.alloc(4 * 1024 * 1024); // 头+文件表 4MB 足够
    const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
    const b = buf.subarray(0, bytesRead);
    if (b.toString('ascii', 0, 4) !== 'TMOD') return { displayName: internalName, version: '' };
    let pos = 4, r = readNetString(b, pos); pos = r.next;   // tModLoader 版本
    pos += 20 + 256 + 4;                                    // hash + signature + dataLength
    r = readNetString(b, pos); pos = r.next;               // 内部名
    r = readNetString(b, pos); const version = r.str; pos = r.next; // 版本
    const fileCount = b.readInt32LE(pos); pos += 4;
    let off = 0, info = null;
    for (let i = 0; i < fileCount; i++) {
      r = readNetString(b, pos); const fn = r.str; pos = r.next;
      const ul = b.readInt32LE(pos); pos += 4; const cl = b.readInt32LE(pos); pos += 4;
      if (fn === 'Info') info = { off, ul, cl };
      off += cl;
    }
    let displayName = internalName; const deps = [];
    if (info) {
      const cb = Buffer.alloc(info.cl);
      await fd.read(cb, 0, info.cl, pos + info.off);
      let raw = cb;
      if (info.cl !== info.ul) { try { raw = zlib.inflateRawSync(cb); } catch { try { raw = zlib.inflateSync(cb); } catch { /* 用原始 */ } } }
      // Info 是 (标签,值) 序列: 列表型标签(modReferences 等)= 标签+各项+空串结尾; 单值标签= 标签+值
      const LIST_TAGS = new Set(['dllReferences', 'modReferences', 'weakReferences', 'sortAfter', 'sortBefore']);
      let p = 0, done = false;
      while (p < raw.length && !done) {
        const kr = readNetString(raw, p); p = kr.next; const tag = kr.str;
        if (!tag) continue;
        if (LIST_TAGS.has(tag)) {
          const items = [];
          while (p < raw.length) { const it = readNetString(raw, p); p = it.next; if (it.str === '') break; items.push(it.str); }
          if (tag === 'modReferences') for (const it of items) deps.push(it.split('@')[0]); // 取硬前置(去掉@version)
        } else {
          const vr = readNetString(raw, p); p = vr.next;
          if (tag === 'displayName') displayName = vr.str;
          if (tag === 'displayName' || tag === 'description' || tag === 'homepage' || tag === 'buildVersion') done = true; // 前置在这些之前, 取到即停
        }
      }
    }
    if (!displayName || displayName.length > 80 || [...displayName].some(c => c.charCodeAt(0) < 32)) displayName = internalName;
    return { displayName, version, deps };
  } catch { return { displayName: internalName, version: '', deps: [] }; }
  finally { if (fd) try { await fd.close(); } catch { /* ignore */ } }
}
// 按 mtime 缓存, 避免每次重复解析大文件
const tmodCache = new Map();
async function getTmodMeta(filePath, internalName) {
  try {
    const st = await fsp.stat(filePath);
    const c = tmodCache.get(filePath);
    if (c && c.mtime === st.mtimeMs) return { displayName: c.displayName, version: c.version, deps: c.deps || [] };
    const meta = await readTmodMeta(filePath, internalName);
    tmodCache.set(filePath, { mtime: st.mtimeMs, ...meta });
    return meta;
  } catch { return { displayName: internalName, version: '', deps: [] }; }
}

// 收集所有可用 mod 的 .tmod 路径(本地 Mods/ 上传 + 方式A 工坊目录), name -> 路径
async function collectModFiles() {
  const map = new Map();
  try { for (const f of (await fsp.readdir(MODS_DIR)).filter(n => n.endsWith('.tmod'))) map.set(f.slice(0, -5), path.join(MODS_DIR, f)); } catch { /* ignore */ }
  const installed = loadInstalled();
  for (const name of Object.keys(installed)) {
    if (map.has(name)) continue; // 本地 Mods/ 优先
    try {
      const base = path.join(WORKSHOP_DIR, String(installed[name]));
      const subs = (await fsp.readdir(base, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name);
      const vers = subs.filter(s => /^[0-9]{4}\./.test(s)).sort(verCmp);
      const dir = vers[vers.length - 1] || subs[0];
      if (!dir) continue;
      const tmods = (await fsp.readdir(path.join(base, dir))).filter(f => f.endsWith('.tmod'));
      const t = tmods.find(f => f.slice(0, -5) === name) || tmods[0];
      if (t) map.set(name, path.join(base, dir, t));
    } catch { /* ignore */ }
  }
  return map;
}

// 列出全部 mod(含显示名/版本/前置 deps)及启用状态
app.get('/api/tmod/mods', requireAuth, async (req, res) => {
  try {
    const files = await collectModFiles();
    const available = [];
    for (const [name, p] of files) {
      const meta = await getTmodMeta(p, name);
      available.push({ name, displayName: meta.displayName, version: meta.version, deps: meta.deps || [] });
    }
    available.sort((a, b) => a.displayName.localeCompare(b.displayName));
    let enabled = [];
    try { enabled = JSON.parse(await fsp.readFile(ENABLED_JSON, 'utf8')); if (!Array.isArray(enabled)) enabled = []; } catch { /* 无 enabled.json */ }
    res.json({ available, enabled });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

const previewCache = new Map(); // 工坊ID -> preview_url(预览图很少变, 进程内缓存)
// 批量取工坊预览图 URL(免 key, 带缓存, 取不到不阻塞)
async function remotePreviews(ids) {
  const miss = ids.filter(id => !previewCache.has(id));
  if (miss.length) {
    try {
      const body = new URLSearchParams(); body.set('itemcount', String(miss.length));
      miss.forEach((id, i) => body.set('publishedfileids[' + i + ']', id));
      const ac = new AbortController(); const to = setTimeout(() => ac.abort(), 12000);
      const r = await fetch(STEAM_API_BASE + '/ISteamRemoteStorage/GetPublishedFileDetails/v1/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, signal: ac.signal });
      clearTimeout(to);
      const data = await r.json();
      for (const d of ((data.response && data.response.publishedfiledetails) || [])) if (d.publishedfileid) previewCache.set(String(d.publishedfileid), d.preview_url || '');
    } catch { /* 取不到预览图不阻塞列表 */ }
  }
  const map = {}; ids.forEach(id => { if (previewCache.has(id)) map[id] = previewCache.get(id); }); return map;
}
// 已订阅(从工坊装的)mod 列表: 工坊ID + 显示名 + 版本 + 预览图; 供"已订阅列表"和搜索结果打标
app.get('/api/workshop/installed', requireAuth, async (req, res) => {
  try {
    const map = loadInstalled();           // 内部名 -> 工坊ID
    const files = await collectModFiles();  // 内部名 -> .tmod 路径
    const list = [];
    for (const [name, id] of Object.entries(map)) {
      let displayName = name, version = '';
      const p = files.get(name);
      if (p) { try { const meta = await getTmodMeta(p, name); displayName = meta.displayName || name; version = meta.version || ''; } catch { /* 读不到元数据则用内部名 */ } }
      list.push({ id: String(id), name, displayName, version, preview: '' });
    }
    list.sort((a, b) => a.displayName.localeCompare(b.displayName));
    const previews = await remotePreviews(list.map(x => x.id)); // 附预览图(best-effort)
    list.forEach(x => { x.preview = previews[x.id] || ''; });
    res.json({ installed: list, ids: list.map(x => x.id) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// 写入 enabled.json(先备份 .bak)
app.post('/api/tmod/mods', requireAuth, checkCsrf, async (req, res) => {
  const enabled = req.body && req.body.enabled;
  if (!Array.isArray(enabled)) return res.status(400).json({ error: 'bad list' });
  const list = enabled.filter(x => typeof x === 'string' && /^[A-Za-z0-9_.\- ]+$/.test(x));
  try {
    try { await fsp.copyFile(ENABLED_JSON, ENABLED_JSON + '.bak'); } catch { /* 首次无备份 */ }
    await fsp.writeFile(ENABLED_JSON, JSON.stringify(list, null, 2) + '\n', 'utf8');
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ============ 开服档案(profiles): 世界 + 服务器设置 + 模组列表 的预设 ============
const PROFILES_PATH = path.join(DATA_DIR, 'profiles.json');
function loadProfiles() { try { return JSON.parse(fs.readFileSync(PROFILES_PATH, 'utf8')).profiles || []; } catch { return []; } }
function saveProfiles(list) { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(PROFILES_PATH, JSON.stringify({ profiles: list }, null, 2), { mode: 0o600 }); }
// 校验档案结构与键名
function validProfile(p) {
  if (!p || typeof p !== 'object' || typeof p.name !== 'string' || !p.name.trim()) return false;
  if (!p.config || typeof p.config !== 'object' || Array.isArray(p.config) || !Array.isArray(p.mods)) return false;
  for (const k of Object.keys(p.config)) if (!/^[A-Za-z0-9_]+$/.test(k)) return false;
  return true;
}

// 列出全部档案
app.get('/api/profiles', requireAuth, (req, res) => res.json({ profiles: loadProfiles() }));

// 新建/更新档案
app.post('/api/profiles', requireAuth, checkCsrf, (req, res) => {
  const p = req.body && req.body.profile;
  if (!validProfile(p)) return res.status(400).json({ error: 'bad profile' });
  const list = loadProfiles();
  const clean = { id: p.id, name: p.name.trim(), config: p.config, mods: p.mods.filter(x => typeof x === 'string') };
  const i = clean.id ? list.findIndex(x => x.id === clean.id) : -1;
  if (i >= 0) list[i] = clean;
  else { clean.id = crypto.randomBytes(8).toString('hex'); list.push(clean); }
  saveProfiles(list);
  res.json({ ok: true, id: clean.id });
});

// 删除档案
app.post('/api/profiles/delete', requireAuth, checkCsrf, (req, res) => {
  saveProfiles(loadProfiles().filter(x => x.id !== (req.body && req.body.id)));
  res.json({ ok: true });
});

// 应用档案 -> 写 serverconfig.txt + enabled.json(均先备份 .bak), 可选重启 tmod
app.post('/api/profiles/apply', requireAuth, checkCsrf, async (req, res) => {
  const p = loadProfiles().find(x => x.id === (req.body && req.body.id));
  if (!p) return res.status(404).json({ error: T(req.lang, '未找到档案', 'Profile not found') });
  for (const k of Object.keys(p.config)) if (!/^[A-Za-z0-9_]+$/.test(k)) return res.status(400).json({ error: T(req.lang, '非法键名', 'Invalid key name') });
  try {
    try { await fsp.copyFile(SERVERCONFIG, SERVERCONFIG + '.bak'); } catch { /* 首次无备份 */ }
    await fsp.writeFile(SERVERCONFIG, serializeServerConfig(p.config), 'utf8');
    const mods = (p.mods || []).filter(x => typeof x === 'string' && /^[A-Za-z0-9_.\- ]+$/.test(x));
    try { await fsp.copyFile(ENABLED_JSON, ENABLED_JSON + '.bak'); } catch { /* 首次无备份 */ }
    await fsp.writeFile(ENABLED_JSON, JSON.stringify(mods, null, 2) + '\n', 'utf8');
    if (req.body && req.body.restart) execFile('systemctl', ['restart', TMOD_SERVICE], { timeout: 120000 }, () => {});
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ============ 模组预设(modpresets): 仅一组 mod 列表 ============
const MODPRESETS_PATH = path.join(DATA_DIR, 'modpresets.json');
function loadModPresets() { try { return JSON.parse(fs.readFileSync(MODPRESETS_PATH, 'utf8')).presets || []; } catch { return []; } }
function saveModPresets(list) { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(MODPRESETS_PATH, JSON.stringify({ presets: list }, null, 2), { mode: 0o600 }); }

// 列出模组预设
app.get('/api/modpresets', requireAuth, (req, res) => res.json({ presets: loadModPresets() }));

// 新建/更新模组预设
app.post('/api/modpresets', requireAuth, checkCsrf, (req, res) => {
  const p = req.body && req.body.preset;
  if (!p || typeof p.name !== 'string' || !p.name.trim() || !Array.isArray(p.mods)) return res.status(400).json({ error: 'bad preset' });
  const list = loadModPresets();
  const clean = { id: p.id, name: p.name.trim(), mods: p.mods.filter(x => typeof x === 'string') };
  const i = clean.id ? list.findIndex(x => x.id === clean.id) : -1;
  if (i >= 0) list[i] = clean;
  else { clean.id = crypto.randomBytes(8).toString('hex'); list.push(clean); }
  saveModPresets(list);
  res.json({ ok: true, id: clean.id });
});

// 删除模组预设
app.post('/api/modpresets/delete', requireAuth, checkCsrf, (req, res) => {
  saveModPresets(loadModPresets().filter(x => x.id !== (req.body && req.body.id)));
  res.json({ ok: true });
});

// ============ Steam Web API Key 设置 ============
// 保存 key(只写不回显, 仅存后端)
app.post('/api/settings/steamkey', requireAuth, checkCsrf, (req, res) => {
  const key = ((req.body && req.body.key) || '').trim();
  if (!/^[A-Fa-f0-9]{32}$/.test(key)) return res.status(400).json({ error: T(req.lang, 'key 应为 32 位十六进制', 'Key must be 32 hexadecimal characters') });
  config.steamApiKey = key; saveConfig(config);
  res.json({ ok: true });
});

// ============ 工坊安装: 搜索(QueryFiles) + 匿名下载(steamcmd) ============
// 搜索工坊 mod(代理 Steam Web API; 有名字按相关度 query_type=12, 空则按热度 9)
app.get('/api/workshop/search', requireAuth, async (req, res) => {
  if (!config.steamApiKey) return res.status(400).json({ error: T(req.lang, '未配置 Steam API Key', 'Steam API Key not configured') });
  const q = String(req.query.q || '').slice(0, 100);
  const cursor = String(req.query.cursor || '*').slice(0, 300);
  const params = new URLSearchParams({
    key: config.steamApiKey, appid: TML_APPID, query_type: q ? '12' : '9', search_text: q,
    numperpage: '20', cursor, return_metadata: 'true', return_short_description: 'true', return_previews: 'true',
  });
  try {
    const ac = new AbortController(); const to = setTimeout(() => ac.abort(), 12000);
    const r = await fetch(STEAM_API_BASE + '/IPublishedFileService/QueryFiles/v1/?' + params.toString(), { signal: ac.signal });
    clearTimeout(to);
    if (!r.ok) return res.status(502).json({ error: T(req.lang, 'Steam API ' + r.status + (r.status === 403 ? '（key 无效?）' : ''), 'Steam API ' + r.status + (r.status === 403 ? ' (invalid key?)' : '')) });
    const data = await r.json();
    const resp = (data && data.response) || {};
    const items = (resp.publishedfiledetails || []).filter(x => x && x.publishedfileid).map(x => ({
      id: x.publishedfileid, title: x.title || T(req.lang, '(无题)', '(untitled)'), desc: x.short_description || '',
      preview: x.preview_url || '', subs: x.lifetime_subscriptions || 0, updated: x.time_updated || 0,
    }));
    res.json({ items, next_cursor: resp.next_cursor || null, total: resp.total || items.length });
  } catch (e) { res.status(502).json({ error: T(req.lang, 'Steam API 调用失败: ' + (e.name === 'AbortError' ? '超时' : e.message), 'Steam API call failed: ' + (e.name === 'AbortError' ? 'timeout' : e.message)) }); }
});

// --- 下载工坊 mod: 异步任务串行队列 ---
const wsTasks = new Map();
let wsChain = Promise.resolve();
// 数值版本比较(如 2026.4.1)
function verCmp(a, b) { const pa = a.split('.').map(Number), pb = b.split('.').map(Number); for (let i = 0; i < Math.max(pa.length, pb.length); i++) { const x = pa[i] || 0, y = pb[i] || 0; if (x !== y) return x - y; } return 0; }
// 下载后(方式A): 解析工坊目录 .tmod 取内部名/版本/前置, 登记 installed.json + 归档(不复制到 Mods)
async function registerDownloaded(id, lang = 'zh') {
  const base = path.join(WORKSHOP_DIR, id);
  const subs = (await fsp.readdir(base, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name);
  const vers = subs.filter(s => /^[0-9]{4}\./.test(s)).sort(verCmp);
  const chosen = vers[vers.length - 1] || subs[0];
  if (!chosen) throw new Error(T(lang, '未找到下载内容', 'Downloaded content not found'));
  const dir = path.join(base, chosen);
  const tmods = (await fsp.readdir(dir)).filter(f => f.endsWith('.tmod'));
  if (!tmods.length) throw new Error(T(lang, '版本目录内无 .tmod', 'No .tmod file in the version directory'));
  const tmod = tmods[0]; const name = tmod.slice(0, -5);
  const meta = await readTmodMeta(path.join(dir, tmod), name);
  const inst = loadInstalled(); inst[name] = id; fs.writeFileSync(INSTALLED_JSON, JSON.stringify(inst, null, 2));
  const adir = path.join(MODVERSIONS_DIR, name); await fsp.mkdir(adir, { recursive: true });
  const dest = path.join(adir, (meta.version || 'unknown') + '.tmod');
  if (!fs.existsSync(dest)) await fsp.copyFile(path.join(dir, tmod), dest);
  return { name, displayName: meta.displayName, deps: meta.deps || [] };
}
// steamcmd 匿名下载(参数数组, 禁拼 shell)
// 下载工坊 item; onProgress 解析 steamcmd 的 "progress: 42.3 (done / total)" 行回报进度
function steamcmdDownload(id, onProgress) {
  return new Promise(resolve => {
    const child = spawn(STEAMCMD, ['+force_install_dir', path.join(TMOD_DIR, 'server'), '+login', 'anonymous', '+workshop_download_item', TML_APPID, id, '+quit'], { timeout: 300000 });
    let out = '';
    child.stdout.on('data', d => {
      const s = d.toString(); out += s;
      if (onProgress) {
        const all = [...s.matchAll(/progress:\s*([\d.]+)\s*\(\s*(\d+)\s*\/\s*(\d+)\s*\)/g)];
        if (all.length) { const m = all[all.length - 1]; onProgress({ pct: parseFloat(m[1]), done: Number(m[2]), total: Number(m[3]) }); }
      }
    });
    child.on('close', () => resolve(/Success\. Downloaded item/.test(out)));
    child.on('error', () => resolve(false));
  });
}
// 按名字搜一个工坊ID(给依赖名解析; 需 key)
async function searchWorkshopId(name) {
  if (!config.steamApiKey) return null;
  try {
    const params = new URLSearchParams({ key: config.steamApiKey, appid: TML_APPID, query_type: '12', search_text: name, numperpage: '3', cursor: '*' });
    const ac = new AbortController(); const to = setTimeout(() => ac.abort(), 10000);
    const r = await fetch(STEAM_API_BASE + '/IPublishedFileService/QueryFiles/v1/?' + params.toString(), { signal: ac.signal });
    clearTimeout(to);
    if (!r.ok) return null;
    const data = await r.json();
    const list = (data.response && data.response.publishedfiledetails) || [];
    return list[0] && list[0].publishedfileid ? list[0].publishedfileid : null;
  } catch { return null; }
}
// 已安装 mod 内部名集合(本地Mods + installed.json)
async function installedNames() {
  const set = new Set(Object.keys(loadInstalled()));
  try { for (const f of (await fsp.readdir(MODS_DIR)).filter(n => n.endsWith('.tmod'))) set.add(f.slice(0, -5)); } catch { /* ignore */ }
  return set;
}

// 提交下载(校验纯数字 id), 立即返回 taskId; 方式A 登记 + 自动补前置(递归)
app.post('/api/workshop/download', requireAuth, checkCsrf, (req, res) => {
  const lang = req.lang;
  const id = String((req.body && req.body.id) || '');
  if (!/^[0-9]{1,20}$/.test(id)) return res.status(400).json({ error: T(lang, 'id 必须是纯数字工坊ID', 'id must be a numeric Workshop ID') });
  const autodeps = (req.body && req.body.autodeps) !== false;
  const taskId = crypto.randomBytes(8).toString('hex');
  wsTasks.set(taskId, { id, state: 'queued', error: null, mod: null, installed: [], unresolved: [] });
  wsChain = wsChain.then(async () => {
    const t = wsTasks.get(taskId);
    const queue = [{ id, depth: 0 }]; const seen = new Set();
    const have = await installedNames();
    t.state = 'downloading';
    while (queue.length) {
      const { id: cur, depth } = queue.shift();
      if (seen.has(cur)) continue; seen.add(cur);
      t.progress = { pct: 0, done: 0, total: 0, id: cur };
      const ok = await steamcmdDownload(cur, p => { t.progress = { ...p, id: cur }; });
      if (!ok) { if (cur === id) { t.state = 'failed'; t.error = T(lang, 'steamcmd 下载失败', 'steamcmd download failed'); return; } t.unresolved.push(T(lang, '下载失败:' + cur, 'Download failed: ' + cur)); continue; }
      let info;
      try { info = await registerDownloaded(cur, lang); } catch (e) { if (cur === id) { t.state = 'failed'; t.error = e.message; return; } continue; }
      t.installed.push(info.displayName || info.name); have.add(info.name); tmodCache.clear();
      if (autodeps && depth < 4) {
        for (const dep of info.deps) {
          if (have.has(dep)) continue;
          const depId = await searchWorkshopId(dep);
          if (depId) queue.push({ id: depId, depth: depth + 1 });
          else t.unresolved.push(dep + (config.steamApiKey ? T(lang, '(未搜到)', ' (not found)') : T(lang, '(需配Key才能自动补)', ' (Steam API Key required for auto-resolve)')));
        }
      }
    }
    t.mod = t.installed.join(', '); t.progress = null; t.state = 'done';
  }).catch(e => { const t = wsTasks.get(taskId); t.state = 'failed'; t.error = e.message; });
  res.json({ taskId });
});

// 轮询任务状态
app.get('/api/workshop/task/:id', requireAuth, (req, res) => {
  const t = wsTasks.get(req.params.id);
  if (!t) return res.status(404).json({ error: T(req.lang, '任务不存在', 'Task not found') });
  res.json(t);
});

// ============ 工坊 mod 自动更新(检测/更新/备份回滚/健康检查) ============
const ACF_PATH = path.join(TMOD_DIR, 'server', 'steamapps', 'workshop', `appworkshop_${TML_APPID}.acf`);
// 读 acf 里各 id 的本地 timeupdated(已装版本时间)
function localTimeUpdated() {
  const map = {};
  try {
    const txt = fs.readFileSync(ACF_PATH, 'utf8');
    const re = /"(\d+)"\s*\{[^{}]*?"timeupdated"\s*"(\d+)"/g; let m;
    while ((m = re.exec(txt))) map[m[1]] = parseInt(m[2], 10);
  } catch { /* ignore */ }
  return map;
}
// 批量查工坊最新 time_updated(免 key)
async function remoteTimeUpdated(ids) {
  const body = new URLSearchParams(); body.set('itemcount', String(ids.length));
  ids.forEach((id, i) => body.set('publishedfileids[' + i + ']', id));
  const ac = new AbortController(); const to = setTimeout(() => ac.abort(), 15000);
  const r = await fetch(STEAM_API_BASE + '/ISteamRemoteStorage/GetPublishedFileDetails/v1/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, signal: ac.signal });
  clearTimeout(to);
  const data = await r.json();
  const map = {};
  for (const d of ((data.response && data.response.publishedfiledetails) || [])) if (d.publishedfileid && d.time_updated) map[d.publishedfileid] = d.time_updated;
  return map;
}
// 检查更新: 本地 timeupdated vs 远端 time_updated
app.get('/api/workshop/updates', requireAuth, async (req, res) => {
  try {
    const entries = Object.entries(loadInstalled());
    if (!entries.length) return res.json({ updates: [] });
    const local = localTimeUpdated();
    const remote = await remoteTimeUpdated(entries.map(e => String(e[1])));
    const updates = entries.map(([mod, id]) => {
      const lt = local[String(id)] || 0, rt = remote[String(id)] || 0;
      return { mod, id: String(id), localTime: lt, remoteTime: rt, hasUpdate: rt > 0 && lt > 0 && rt > lt };
    });
    res.json({ updates });
  } catch (e) { res.status(502).json({ error: T(req.lang, '检查更新失败: ' + (e.name === 'AbortError' ? '超时' : e.message), 'Update check failed: ' + (e.name === 'AbortError' ? 'timeout' : e.message)) }); }
});
// 归档某 mod 当前工坊版本
async function archiveCurrent(modName, lang = 'zh') {
  const dir = await workshopActiveDir(modName, lang);
  const tmods = (await fsp.readdir(dir)).filter(f => f.endsWith('.tmod'));
  const t = tmods.find(f => f.slice(0, -5) === modName) || tmods[0];
  if (!t) return null;
  const meta = await readTmodMeta(path.join(dir, t), modName);
  const adir = path.join(MODVERSIONS_DIR, modName); await fsp.mkdir(adir, { recursive: true });
  const dest = path.join(adir, (meta.version || 'unknown') + '.tmod');
  if (!fs.existsSync(dest)) await fsp.copyFile(path.join(dir, t), dest);
  return meta.version;
}
// 归档保留上限(留最新 keep 份)
async function pruneArchive(modName, keep) {
  try {
    const adir = path.join(MODVERSIONS_DIR, modName);
    const files = (await fsp.readdir(adir)).filter(f => f.endsWith('.tmod'));
    files.sort((a, b) => verCmp(a.slice(0, -5), b.slice(0, -5)));
    while (files.length > keep) { const f = files.shift(); await fsp.rm(path.join(adir, f), { force: true }); }
  } catch { /* ignore */ }
}
// 从 serverconfig.txt 读游戏端口(用户可改 port=, 健康检查/监控须跟随, 否则会误判)
async function gamePort() {
  try {
    const cfg = parseServerConfig(await fsp.readFile(SERVERCONFIG, 'utf8'));
    const p = parseInt(String(cfg.port || '').replace(/[^0-9]/g, ''), 10);
    if (p >= 1 && p <= 65535) return p;
  } catch { /* 无配置则用默认 */ }
  return 7777;
}
// 启动健康检查: active + 游戏端口监听; rounds 可调(首次安装启动要下 .NET+建图, 需要更长窗口)
async function healthCheck(rounds = 15) {
  const port = await gamePort();
  const portRe = new RegExp(':' + port + '\\b');
  for (let i = 0; i < rounds; i++) {
    await new Promise(r => setTimeout(r, 4000));
    const active = await new Promise(r => execFile('systemctl', ['is-active', TMOD_SERVICE], (e, o) => r((o || '').trim())));
    if (active === 'failed') return false;
    const listening = await new Promise(r => execFile('ss', ['-tln'], (e, o) => r(portRe.test(o || ''))));
    if (active === 'active' && listening) return true;
  }
  return false;
}
// 回滚: 把归档版本放回工坊子目录
async function restoreArchived(modName, version, lang = 'zh') {
  const src = path.join(MODVERSIONS_DIR, modName, version + '.tmod');
  if (!fs.existsSync(src)) return;
  const dir = await workshopActiveDir(modName, lang);
  await fsp.copyFile(src, path.join(dir, modName + '.tmod'));
}
// 一键更新(异步): 逐个 归档旧→下载新→归档新→(可选)重启+健康检查→失败回滚
app.post('/api/workshop/update', requireAuth, checkCsrf, (req, res) => {
  const lang = req.lang;
  const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.filter(x => /^[0-9]{1,20}$/.test(String(x))).map(String) : [];
  const restart = !!(req.body && req.body.restart);
  if (!ids.length) return res.status(400).json({ error: T(lang, '无有效 id', 'No valid id') });
  const id2name = {}; for (const [n, i] of Object.entries(loadInstalled())) id2name[String(i)] = n;
  const taskId = crypto.randomBytes(8).toString('hex');
  const task = { kind: 'update', state: 'queued', items: ids.map(id => ({ id, mod: id2name[id] || id, step: 'queued', prevVersion: null, ok: null, err: null })), error: null };
  wsTasks.set(taskId, task);
  wsChain = wsChain.then(async () => {
    task.state = 'running';
    for (const it of task.items) {
      const mod = id2name[it.id]; if (!mod) { it.ok = false; it.err = T(lang, '未知mod', 'Unknown mod'); continue; }
      try {
        it.step = 'archiving'; it.prevVersion = await archiveCurrent(mod, lang);
        it.step = 'downloading'; it.progress = { pct: 0, done: 0, total: 0 };
        const ok = await steamcmdDownload(it.id, p => { it.progress = p; });
        it.progress = null;
        if (!ok) { it.ok = false; it.err = T(lang, '下载失败', 'Download failed'); continue; }
        tmodCache.clear(); it.step = 'archiving-new'; await archiveCurrent(mod, lang); await pruneArchive(mod, 3);
        it.ok = true; it.step = 'done';
      } catch (e) { it.ok = false; it.err = e.message; }
    }
    if (restart) {
      task.state = 'restarting';
      await new Promise(r => execFile('systemctl', ['restart', TMOD_SERVICE], { timeout: 120000 }, () => r()));
      task.state = 'healthcheck';
      if (!(await healthCheck(75))) { // 5分钟窗口: 大 mod 加载慢, 避免误判回滚
        task.state = 'rolling-back';
        for (const it of task.items) if (it.ok && it.prevVersion) { try { await restoreArchived(it.mod, it.prevVersion, lang); } catch { /* ignore */ } }
        await new Promise(r => execFile('systemctl', ['restart', TMOD_SERVICE], { timeout: 120000 }, () => r()));
        task.error = T(lang, '更新后启动异常, 已自动回滚到更新前版本', 'Startup failed after update; automatically rolled back to the pre-update version'); task.state = 'rolled-back'; return;
      }
    }
    task.state = 'done';
  }).catch(e => { task.state = 'failed'; task.error = e.message; });
  res.json({ taskId });
});

// ============ tModLoader 本体(引擎)更新: 检测 + 一键升级(下载→停服→覆盖→重启→健康检查→失败回滚) ============
const TML_SERVER_DIR = path.join(TMOD_DIR, 'server');          // 本体安装目录
const TML_VER_FILE = path.join(TML_SERVER_DIR, '.ver');        // 记录已装本体版本 tag(每次升级写入)
const TML_RELEASE_LATEST = 'https://api.github.com/repos/tModLoader/tModLoader/releases/latest';

// GitHub release 下载候选源(按区域排序):
//   intl(默认): 直连 GitHub 优先, 加速镜像仅作故障回退
//   cn: 大陆直连 objects.githubusercontent.com 常见 ~KB/s, 镜像优先, 直连兜底
// 可用 config.ghProxy 或 TML_GH_PROXY 追加自定义镜像(排最前)
function ghDownloadUrls(rel) {
  const direct = 'https://github.com' + rel;
  const custom = String(config.ghProxy || process.env.TML_GH_PROXY || '').replace(/\/+$/, '');
  const mirrors = ['https://gh-proxy.com', 'https://ghfast.top']
    .filter(m => m !== custom)
    .map(m => `${m}/${direct}`);
  const viaCustom = custom ? [`${custom}/${direct}`] : [];
  return REGION === 'cn' ? [...viaCustom, ...mirrors, direct] : [...viaCustom, direct, ...mirrors];
}
// 去掉 tag 前导 v, 便于 verCmp 数字比较
function normVer(v) { return String(v || '').replace(/^v/i, ''); }

// 读已装本体版本: 优先 .ver 文件; 回退从最近启动日志的横幅解析
async function getLocalTmlVersion() {
  try { const v = (await fsp.readFile(TML_VER_FILE, 'utf8')).trim(); if (v) return v; } catch { /* 无 .ver */ }
  const out = await new Promise(r => execFile('journalctl', ['-u', TMOD_SERVICE, '-n', '3000', '--no-pager'],
    { timeout: 8000, maxBuffer: 16 * 1024 * 1024 }, (e, o) => r(o || '')));
  const ms = [...out.matchAll(/Starting tModLoader server [0-9.]+\+([0-9.]+)/g)];
  return ms.length ? 'v' + ms[ms.length - 1][1] : '';
}

// 取 GitHub 最新 release(直连 api 优先, 失败走镜像; api 请求小, 直连通常可用); 返回 {tag,name,publishedAt,size}
async function fetchLatestRelease(lang = 'zh') {
  const custom = String(config.ghProxy || process.env.TML_GH_PROXY || '').replace(/\/+$/, '');
  const mirrors = ['https://gh-proxy.com', 'https://ghfast.top'].filter(m => m !== custom);
  const urls = [...(custom ? [custom + '/' + TML_RELEASE_LATEST] : []), TML_RELEASE_LATEST, ...mirrors.map(m => m + '/' + TML_RELEASE_LATEST)];
  let lastErr;
  for (const u of urls) {
    const ac = new AbortController(); const to = setTimeout(() => ac.abort(), 15000);
    try {
      const r = await fetch(u, { headers: { 'User-Agent': 'tml-panel', Accept: 'application/vnd.github+json' }, signal: ac.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      const asset = (d.assets || []).find(a => a.name === 'tModLoader.zip');
      return { tag: d.tag_name, name: d.name, publishedAt: d.published_at, size: asset ? asset.size : 0 };
    } catch (e) { lastErr = e; } finally { clearTimeout(to); }
  }
  throw new Error(T(lang, '获取最新版本失败: ' + (lastErr ? (lastErr.name === 'AbortError' ? '超时' : lastErr.message) : ''), 'Failed to fetch the latest version: ' + (lastErr ? (lastErr.name === 'AbortError' ? 'timeout' : lastErr.message) : '')));
}

// fetch 流式下载到文件(pipeline 处理背压/错误 + 停滞超时 + 进度回调)
// 只用"停滞超时"(默认 90s 无新数据即判死链); 不设固定总时长上限, 以免慢但持续推进的大文件被误杀。
async function fetchToFile(url, dest, onProgress, lang = 'zh') {
  const STALL_MS = 90 * 1000;
  const ac = new AbortController();
  let stall = setTimeout(() => ac.abort(), STALL_MS);
  const resetStall = () => { clearTimeout(stall); stall = setTimeout(() => ac.abort(), STALL_MS); };
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'tml-panel' }, redirect: 'follow', signal: ac.signal });
    if (!r.ok || !r.body) throw new Error('HTTP ' + r.status);
    const total = parseInt(r.headers.get('content-length') || '0', 10);
    const reader = r.body.getReader();
    let done = 0;
    async function* gen() {
      for (;;) {
        const { done: fin, value } = await reader.read();
        if (fin) return;
        resetStall(); done += value.length;
        if (onProgress) onProgress({ pct: total ? Math.round(done / total * 100) : 0, done, total });
        yield value;
      }
    }
    await streamPipeline(gen(), fs.createWriteStream(dest), { signal: ac.signal });
    if (total && done < total) throw new Error(T(lang, '下载不完整', 'Incomplete download'));
  } finally { clearTimeout(stall); }
}

// 直连 GitHub API 取指定 tag 的 tModLoader.zip 资产字节数(用于下载后比对, 防镜像投毒/篡改); 取不到返回 0
async function getAssetSize(tag) {
  const url = `https://api.github.com/repos/tModLoader/tModLoader/releases/tags/${encodeURIComponent(tag)}`;
  const ac = new AbortController(); const to = setTimeout(() => ac.abort(), 15000);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'tml-panel', Accept: 'application/vnd.github+json' }, signal: ac.signal });
    if (!r.ok) return 0;
    const d = await r.json();
    const a = (d.assets || []).find(x => x.name === 'tModLoader.zip');
    return a && a.size ? a.size : 0;
  } catch { return 0; } finally { clearTimeout(to); }
}

// unzip -t 校验 zip 完整性
function verifyZip(file, lang = 'zh') {
  return new Promise((res, rej) => execFile('unzip', ['-tqq', file], { timeout: 60000, maxBuffer: 16 * 1024 * 1024 }, e => e ? rej(new Error(T(lang, 'zip 校验失败', 'zip verification failed'))) : res()));
}
// 依次尝试候选源下载 tModLoader.zip, 校验(zip 完整性 + 与 GitHub 官方资产字节数比对), 返回成功用的 URL
// 字节数比对是防"cn 区域优先走的第三方镜像被投毒/篡改"的最低保障: 期望大小直连 GitHub API 获取, 内容大小对不上即拒绝。
async function downloadTmlZip(tag, dest, onProgress, lang = 'zh') {
  const rel = `/tModLoader/tModLoader/releases/download/${tag}/tModLoader.zip`;
  const expectedSize = await getAssetSize(tag); // 0 表示取不到期望值(降级为仅完整性校验)
  let lastErr;
  for (const url of ghDownloadUrls(rel)) {
    try {
      await fetchToFile(url, dest, onProgress, lang);
      await verifyZip(dest, lang);
      if (expectedSize > 0) {
        const st = await fsp.stat(dest);
        if (st.size !== expectedSize) throw new Error(T(lang, `文件大小与官方不符(${st.size}≠${expectedSize}), 疑似镜像被篡改, 已拒绝`, `File size does not match the official release (${st.size}≠${expectedSize}); the mirror may be tampered with, refused`));
      }
      return url;
    } catch (e) { lastErr = e; await fsp.rm(dest, { force: true }).catch(() => {}); }
  }
  throw new Error(T(lang, '下载失败(所有源都不可用或校验不过): ' + (lastErr ? lastErr.message : ''), 'Download failed (all sources unavailable or verification failed): ' + (lastErr ? lastErr.message : '')));
}

// systemctl 动作(Promise 包装)
function sysctl(action, lang = 'zh') {
  return new Promise((res, rej) => execFile('systemctl', [action, TMOD_SERVICE], { timeout: 120000 }, e => e ? rej(new Error(T(lang, 'systemctl ' + action + ' 失败', 'systemctl ' + action + ' failed'))) : res()));
}
// 时间戳 YYYYMMDD-HHMM(备份文件名用)
function tsStamp() { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; }
// 备份/回滚本体(排除 mods 与日志, 便于快速回滚); 覆盖解压新版
function backupBody(dest, lang = 'zh') { return new Promise((res, rej) => execFile('tar', ['czf', dest, '--exclude=./steamapps', '--exclude=./tModLoader-Logs', '-C', TML_SERVER_DIR, '.'], { timeout: 300000 }, e => e ? rej(new Error(T(lang, '本体备份失败', 'Engine backup failed'))) : res())); }
function restoreBody(bak, lang = 'zh') { return new Promise((res, rej) => execFile('tar', ['xzf', bak, '-C', TML_SERVER_DIR], { timeout: 300000 }, e => e ? rej(new Error(T(lang, '本体回滚失败', 'Engine rollback failed'))) : res())); }
function extractZip(zip, dir, lang = 'zh') { return new Promise((res, rej) => execFile('unzip', ['-oq', zip, '-d', dir], { timeout: 300000, maxBuffer: 32 * 1024 * 1024 }, e => e ? rej(new Error(T(lang, '解压失败', 'Extraction failed'))) : res())); }
// 只保留最新 keep 份本体备份(文件名含时间戳, 字典序≈时间序)
async function pruneBodyBackups(keep) {
  try {
    const files = (await fsp.readdir(TMOD_DIR)).filter(f => /^server-bak-.*\.tgz$/.test(f)).sort();
    while (files.length > keep) { const f = files.shift(); await fsp.rm(path.join(TMOD_DIR, f), { force: true }); }
  } catch { /* ignore */ }
}

// 检测本体更新: 本地版本 vs GitHub 最新
app.get('/api/tmod/body/version', requireAuth, async (req, res) => {
  const local = await getLocalTmlVersion();
  let latest = null, error = null;
  try { latest = await fetchLatestRelease(req.lang); } catch (e) { error = e.message; }
  const hasUpdate = !!(latest && latest.tag) && (!local || verCmp(normVer(latest.tag), normVer(local)) > 0);
  res.json({ local: local || null, latest, hasUpdate, error });
});

// 一键升级本体(异步任务, 复用 wsTasks/轮询 /api/workshop/task/:id): 先下载(在线)→停服→覆盖→重启→健康检查→失败回滚
app.post('/api/tmod/body/update', requireAuth, checkCsrf, (req, res) => {
  const lang = req.lang;
  const reqTag = req.body && req.body.version ? String(req.body.version) : '';
  if (reqTag && !/^v?[0-9]{4}\.[0-9]{1,2}\.[0-9]+(\.[0-9]+)?$/.test(reqTag)) return res.status(400).json({ error: 'bad version' });
  const taskId = crypto.randomBytes(8).toString('hex');
  const task = { taskId, kind: 'body', state: 'queued', error: null, from: null, to: null, mirror: null, progress: null };
  if (!fs.existsSync(path.join(TML_SERVER_DIR, 'tModLoader.dll')))
    return res.status(400).json({ error: T(lang, '尚未安装 tModLoader, 请先用安装向导', 'tModLoader is not installed yet; please use the install wizard first') });
  wsTasks.set(taskId, task);
  let stopped = false, bak = null, local = '';
  wsChain = wsChain.then(async () => {
    task.state = 'running';
    // 1) 目标版本(未指定则取最新)
    local = await getLocalTmlVersion();
    let tag = reqTag || (await fetchLatestRelease(lang)).tag;
    task.from = local || T(lang, '未知', 'unknown'); task.to = tag;
    if (local && normVer(local) === normVer(tag)) { task.state = 'up-to-date'; return; }
    // 2) 下载(服务器保持在线, 尽量缩短停机)
    task.state = 'downloading'; task.progress = { pct: 0, done: 0, total: 0 };
    const tmpZip = path.join(os.tmpdir(), `tModLoader-${taskId}.zip`);
    task.mirror = await downloadTmlZip(tag, tmpZip, p => { task.progress = p; }, lang);
    task.progress = null;
    // 3) 备份本体(仍在线, 只读文件)
    task.state = 'backing-up';
    bak = path.join(TMOD_DIR, `server-bak-${tsStamp()}.tgz`);
    await backupBody(bak, lang); await pruneBodyBackups(3);
    // 4) 停服(先备份世界)
    task.state = 'stopping';
    try { await maybeBackupWorld(); } catch { /* 备份失败不阻塞停服 */ }
    await sysctl('stop', lang); stopped = true;
    // 5) 覆盖解压 + 写 .ver
    task.state = 'extracting';
    await extractZip(tmpZip, TML_SERVER_DIR, lang);
    await fsp.writeFile(TML_VER_FILE, tag + '\n');
    await fsp.rm(tmpZip, { force: true }).catch(() => {});
    // 6) 启动 + 健康检查(active + 端口监听, 5分钟窗口: 跨版本可能重下 .NET、大 mod 加载慢) + 失败自动回滚
    task.state = 'restarting'; await sysctl('start', lang);
    task.state = 'healthcheck';
    if (!(await healthCheck(75))) {
      task.state = 'rolling-back';
      await sysctl('stop', lang).catch(() => {});
      await restoreBody(bak, lang).catch(() => {});
      await fsp.writeFile(TML_VER_FILE, (local || '') + '\n').catch(() => {});
      await sysctl('start', lang).catch(() => {});
      task.error = T(lang, `升级到 ${tag} 后启动异常, 已回滚到 ${local || '旧版本'}`, `Startup failed after upgrading to ${tag}, rolled back to ${local || 'the previous version'}`);
      task.state = 'rolled-back'; return;
    }
    task.state = 'done';
  }).catch(async e => {
    task.state = 'failed'; task.progress = null;
    task.error = (e && e.message ? e.message : String(e));
    // 若已停服则尽力恢复: 有本体备份就回滚, 再起回旧版本, 避免留下停机状态
    try {
      if (stopped) {
        if (bak) { await restoreBody(bak, lang).catch(() => {}); await fsp.writeFile(TML_VER_FILE, (local || '') + '\n').catch(() => {}); }
        await sysctl('start', lang).catch(() => {});
        task.error += T(lang, '（已尝试恢复并重启旧版本）', ' (attempted to restore and restart the previous version)');
      }
    } catch { /* ignore */ }
  });
  res.json({ taskId });
});

// ============ 一键安装 tModLoader 服务端(安装向导) ============
const TMOD_UNIT = `/etc/systemd/system/${TMOD_SERVICE}.service`; // 面板生成的 systemd 单元
const START_SH = path.join(TMOD_DIR, 'panel-start.sh');          // 单元 ExecStart 指向的启动包装脚本
const CONSOLE_FIFO = path.join(TMOD_DIR, '.console.in');         // 启动脚本创建的 FIFO, 作为服务端 stdin
const INSTALL_MIN_DISK_KB = 3 * 1024 * 1024;                     // 安装至少需要 3GB(本体+.NET 运行时)
const STEAMCMD_URLS = [
  'https://media.steampowered.com/installer/steamcmd_linux.tar.gz',
  'https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz',
];

// promise 化 execFile(不抛, 返回 {e,out,err})
function execP(cmd, args, opts) {
  return new Promise(resolve => execFile(cmd, args, opts || {}, (e, out, err) => resolve({ e, out: out || '', err: err || '' })));
}

// 安装前置检查: root / 必要命令 / 磁盘空间; 返回问题列表(空=通过)
async function installPreflight(lang = 'zh') {
  const problems = [];
  if (typeof process.getuid === 'function' && process.getuid() !== 0) problems.push(T(lang, '面板需以 root 运行才能安装 systemd 服务', 'The panel must run as root to install the systemd service'));
  for (const bin of ['systemctl', 'journalctl', 'tar', 'unzip', 'ss', 'curl']) {
    const r = await execP('which', [bin], { timeout: 5000 });
    if (r.e) problems.push(T(lang, '缺少命令: ' + bin + '(请先用包管理器安装)', 'Missing command: ' + bin + ' (please install it with your package manager first)'));
  }
  // 磁盘余量: 依次尝试 TMOD_DIR → 其父目录 → /
  for (const p of [TMOD_DIR, path.dirname(TMOD_DIR), '/']) {
    const r = await execP('df', ['-k', p], { timeout: 5000 });
    if (r.e) continue;
    const cols = (r.out.trim().split('\n').pop() || '').trim().split(/\s+/);
    const availKb = parseInt(cols[3], 10);
    if (Number.isFinite(availKb) && availKb < INSTALL_MIN_DISK_KB) problems.push(T(lang, `磁盘剩余不足 3GB(当前约 ${(availKb / 1048576).toFixed(1)}GB)`, `Less than 3GB of disk space remaining (currently about ${(availKb / 1048576).toFixed(1)}GB)`));
    break;
  }
  return problems;
}

// 生成默认 serverconfig.txt(仅安装时且文件不存在才写; 后续用面板"配置"页可视化编辑)
function defaultServerConfig(o) {
  return [
    '# generated by tml-panel install wizard',
    `world=${path.join(WORLDS_DIR, o.worldname + '.wld')}`,
    `worldname=${o.worldname}`,
    `autocreate=${o.size}`,          // 1小 2中 3大: 世界不存在时首启自动生成
    `difficulty=${o.difficulty}`,    // 0经典 1专家 2大师 3旅行
    `maxplayers=${o.maxplayers}`,
    `port=${o.port}`,
    `password=${o.password}`,
    `motd=${o.motd}`,
    'secure=1',
    `language=${REGION === 'cn' ? 'zh-Hans' : 'en-US'}`,
    'npcstream=60',
  ].join('\n') + '\n';
}

// 生成启动包装脚本: FIFO 当 stdin(面板由此获得游戏控制台能力), 再 exec 官方 ScriptCaller
// -tmlsavedirectory 指到 TMOD_DIR → 世界落在 TMOD_DIR/Worlds, 与面板的世界列表/备份约定一致
// -steamworkshopfolder 指到 server/steamapps/workshop, 与面板 steamcmd 工坊下载目录一致
function startScriptContent() {
  return `#!/bin/bash
# generated by tml-panel: tModLoader 启动包装(勿手改; 重装会覆盖)
set -e
TMOD_DIR="${TMOD_DIR}"
FIFO="$TMOD_DIR/.console.in"
rm -f "$FIFO"; mkfifo -m 600 "$FIFO"
# fd3 读写两端常开: 保证 FIFO 始终有读端(面板写命令不阻塞), 且写端关闭不会给服务端 stdin 发 EOF
exec 3<>"$FIFO"
cd "$TMOD_DIR/server"
chmod +x LaunchUtils/ScriptCaller.sh start-tModLoaderServer.sh 2>/dev/null || true
exec ./LaunchUtils/ScriptCaller.sh -server \\
  -config "$TMOD_DIR/serverconfig.txt" \\
  -steamworkshopfolder "$TMOD_DIR/server/steamapps/workshop" \\
  -tmlsavedirectory "$TMOD_DIR" <&3
`;
}

// 生成 systemd 单元(tML 收 SIGTERM 会自动保存世界后退出, 无需额外 ExecStop)
function unitContent() {
  return `[Unit]
Description=tModLoader Dedicated Server (managed by tml-panel)
After=network-online.target
Wants=network-online.target
# 连续崩溃 3 次(120s 内)后进入 failed 态(而非无限重启), 让面板健康检查能快速判定失败
StartLimitIntervalSec=120
StartLimitBurst=3

[Service]
Type=simple
WorkingDirectory=${path.join(TMOD_DIR, 'server')}
ExecStart=/bin/bash ${START_SH}
Restart=on-failure
RestartSec=10
TimeoutStopSec=120

[Install]
WantedBy=multi-user.target
`;
}

// 安装 steamcmd(工坊模组功能需要; 可选): 装 32 位运行库 → 下载官方 tarball → 首跑自更新
async function installSteamcmd(lang = 'zh') {
  if (fs.existsSync(STEAMCMD)) return T(lang, '已存在, 跳过', 'Already installed, skipped');
  const dir = path.dirname(STEAMCMD);
  await fsp.mkdir(dir, { recursive: true });
  // steamcmd 是 32 位程序, 按包管理器尽力装运行库(失败不阻塞, 部分系统已自带)
  if (fs.existsSync('/usr/bin/apt-get')) {
    await execP('apt-get', ['update'], { timeout: 300000, env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' } });
    await execP('apt-get', ['install', '-y', 'lib32gcc-s1'], { timeout: 300000, env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' } });
  } else if (fs.existsSync('/usr/bin/dnf')) {
    await execP('dnf', ['install', '-y', 'glibc.i686', 'libstdc++.i686'], { timeout: 300000 });
  } else if (fs.existsSync('/usr/bin/yum')) {
    await execP('yum', ['install', '-y', 'glibc.i686', 'libstdc++.i686'], { timeout: 300000 });
  }
  const tmp = path.join(os.tmpdir(), 'steamcmd_linux.tar.gz');
  let lastErr = null, got = false;
  for (const u of STEAMCMD_URLS) { try { await fetchToFile(u, tmp, undefined, lang); got = true; break; } catch (e) { lastErr = e; } }
  if (!got) throw new Error(T(lang, 'steamcmd 下载失败: ' + (lastErr ? lastErr.message : ''), 'steamcmd download failed: ' + (lastErr ? lastErr.message : '')));
  const r = await execP('tar', ['xzf', tmp, '-C', dir], { timeout: 60000 });
  await fsp.rm(tmp, { force: true }).catch(() => {});
  if (r.e) throw new Error(T(lang, 'steamcmd 解压失败: ' + (r.err || r.e.message).slice(0, 200), 'steamcmd extraction failed: ' + (r.err || r.e.message).slice(0, 200)));
  await fsp.chmod(STEAMCMD, 0o755).catch(() => {});
  // 首跑自更新(拉取 linux32 运行时, 可能较久)
  const first = await execP(STEAMCMD, ['+quit'], { timeout: 600000 });
  if (first.e) throw new Error(T(lang, 'steamcmd 首次运行失败(常见原因: 缺 32 位运行库): ' + (first.err || first.e.message).slice(0, 300), 'steamcmd first run failed (common cause: missing 32-bit runtime libraries): ' + (first.err || first.e.message).slice(0, 300)));
  return 'ok';
}

// 安装状态检测: 前端据此决定显示安装向导还是控制台
app.get('/api/tmod/setup-status', requireAuth, async (req, res) => {
  res.json({
    tmlInstalled: fs.existsSync(path.join(TML_SERVER_DIR, 'tModLoader.dll')),
    unitExists: fs.existsSync(TMOD_UNIT),
    configExists: fs.existsSync(SERVERCONFIG),
    steamcmd: fs.existsSync(STEAMCMD),
    tmodDir: TMOD_DIR, service: TMOD_SERVICE, region: REGION,
    problems: await installPreflight(req.lang),
  });
});

// 一键安装(异步任务, 轮询走 /api/workshop/task/:id):
// preflight → 目录 → 取版本 → 下载 → 解压 → serverconfig → 启动脚本 → systemd 单元 → (可选)steamcmd → (可选)首启+长窗口健康检查
app.post('/api/tmod/install', requireAuth, checkCsrf, (req, res) => {
  const lang = req.lang;
  const b = req.body || {};
  // 幂等: 不硬性拒绝"已安装"。已装好本体的步骤会自动跳过, 从而支持"半安装态续跑"和"补装 steamcmd";
  // 想覆盖重装整体升级请用"本体一键升级"。
  const alreadyHasTml = fs.existsSync(path.join(TML_SERVER_DIR, 'tModLoader.dll'));
  // 参数校验(白名单, 全部有安全默认值)
  const worldname = String(b.worldname || 'World').trim();
  if (!/^[A-Za-z0-9_\- ]{1,40}$/.test(worldname)) return res.status(400).json({ error: T(lang, '世界名仅限字母/数字/空格/_-, 最长40', 'World name may contain only letters/digits/spaces/_-, max 40 characters') });
  const size = ['1', '2', '3'].includes(String(b.size)) ? String(b.size) : '2';
  const difficulty = ['0', '1', '2', '3'].includes(String(b.difficulty)) ? String(b.difficulty) : '0';
  let port = parseInt(b.port, 10); if (!(port >= 1 && port <= 65535)) port = 7777;
  let maxplayers = parseInt(b.maxplayers, 10); if (!(maxplayers >= 1 && maxplayers <= 255)) maxplayers = 8;
  const motd = (typeof b.motd === 'string' && !/[\r\n]/.test(b.motd)) ? b.motd.slice(0, 200) : '';
  const password = (typeof b.password === 'string' && !/[\r\n]/.test(b.password)) ? b.password.slice(0, 100) : '';
  const reqTag = b.version ? String(b.version) : '';
  if (reqTag && !/^v?[0-9]{4}\.[0-9]{1,2}\.[0-9]+(\.[0-9]+)?$/.test(reqTag)) return res.status(400).json({ error: 'bad version' });
  const withSteamcmd = b.steamcmd !== false;
  const startAfter = b.start !== false;

  const taskId = crypto.randomBytes(8).toString('hex');
  const mkStep = (key, label) => ({ key, label, state: 'pending', info: '' });
  const task = {
    taskId, kind: 'install', state: 'queued', error: null, warn: null, progress: null, version: null,
    steps: [
      mkStep('preflight', T(lang, '环境检查', 'Environment check')), mkStep('dirs', T(lang, '目录结构', 'Directory structure')), mkStep('download', T(lang, '下载 tModLoader', 'Download tModLoader')),
      mkStep('extract', T(lang, '解压安装', 'Extract and install')), mkStep('config', T(lang, '生成 serverconfig', 'Generate serverconfig')), mkStep('unit', T(lang, '注册 systemd 服务', 'Register systemd service')),
      mkStep('steamcmd', T(lang, '安装 steamcmd', 'Install steamcmd')), mkStep('start', T(lang, '首次启动', 'First startup')),
    ],
  };
  wsTasks.set(taskId, task);
  const step = key => task.steps.find(s => s.key === key);
  const run = (key, fn) => { const s = step(key); s.state = 'running'; return Promise.resolve(fn(s)).then(v => { if (s.state === 'running') s.state = 'ok'; return v; }, e => { s.state = 'fail'; s.info = e.message; throw e; }); };

  wsChain = wsChain.then(async () => {
    task.state = 'running';
    await run('preflight', async () => {
      const problems = await installPreflight(lang);
      if (problems.length) throw new Error(problems.join('; '));
    });
    await run('dirs', async () => {
      for (const d of [TML_SERVER_DIR, MODS_DIR, WORLDS_DIR]) await fsp.mkdir(d, { recursive: true });
      if (!fs.existsSync(ENABLED_JSON)) await fsp.writeFile(ENABLED_JSON, '[]\n');
      if (!fs.existsSync(INSTALLED_JSON)) await fsp.writeFile(INSTALLED_JSON, '{}\n');
    });
    if (alreadyHasTml) {
      // 本体已在: 跳过下载/解压(续跑或补装 steamcmd 场景)
      step('download').state = 'skip'; step('download').info = T(lang, '本体已安装, 跳过', 'Engine already installed, skipped');
      step('extract').state = 'skip'; step('extract').info = T(lang, '本体已安装, 跳过', 'Engine already installed, skipped');
    } else {
      const tag = reqTag || (await fetchLatestRelease(lang)).tag;
      task.version = tag;
      const tmpZip = path.join(os.tmpdir(), `tModLoader-install-${taskId}.zip`);
      try {
        await run('download', async s => {
          task.progress = { pct: 0, done: 0, total: 0 };
          const url = await downloadTmlZip(tag, tmpZip, p => { task.progress = p; }, lang);
          task.progress = null; s.info = tag + ' via ' + url.replace(/^https?:\/\/([^/]+).*/, '$1');
        });
        await run('extract', async () => {
          await extractZip(tmpZip, TML_SERVER_DIR, lang);
          await fsp.writeFile(TML_VER_FILE, tag + '\n');
        });
      } finally { await fsp.rm(tmpZip, { force: true }).catch(() => {}); }
    }
    await run('config', async s => {
      if (fs.existsSync(SERVERCONFIG)) { s.state = 'skip'; s.info = T(lang, '已存在, 未覆盖', 'Already exists, not overwritten'); return; }
      await fsp.writeFile(SERVERCONFIG, defaultServerConfig({ worldname, size, difficulty, port, maxplayers, motd, password }), 'utf8');
    });
    await run('unit', async () => {
      await fsp.writeFile(START_SH, startScriptContent(), { mode: 0o755 });
      await fsp.writeFile(TMOD_UNIT, unitContent(), 'utf8');
      const dr = await execP('systemctl', ['daemon-reload'], { timeout: 30000 });
      if (dr.e) throw new Error(T(lang, 'daemon-reload 失败', 'daemon-reload failed'));
      const en = await execP('systemctl', ['enable', TMOD_SERVICE], { timeout: 30000 });
      if (en.e) throw new Error(T(lang, 'enable 失败: ' + (en.err || '').slice(0, 200), 'enable failed: ' + (en.err || '').slice(0, 200)));
    });
    await run('steamcmd', async s => {
      if (!withSteamcmd) { s.state = 'skip'; s.info = T(lang, '未安装(工坊下载不可用; 之后可在"添加模组"页点补装)', 'Not installed (Workshop download unavailable; you can install it later from the "Add Mods" page)'); return; }
      s.info = await installSteamcmd(lang);
    });
    await run('start', async s => {
      if (!startAfter) { s.state = 'skip'; s.info = T(lang, '用户选择稍后手动启动', 'User chose to start manually later'); return; }
      await sysctl('start', lang);
      // 首启要下载 .NET 运行时 + 自动生成世界, 用 10 分钟长窗口(150 轮 × 4s)
      task.state = 'healthcheck';
      if (!(await healthCheck(150))) {
        task.warn = T(lang, '服务已启动但健康检查未在 10 分钟内通过(首启下载 .NET/建图可能更久), 请到控制台看实时日志确认', 'The service started but the health check did not pass within 10 minutes (first startup may take longer to download .NET/generate the world); please check the live logs in the console to confirm');
        s.info = task.warn;
      } else { s.info = T(lang, '服务器已就绪, 端口已监听', 'Server is ready and the port is listening'); }
    });
    task.state = 'done';
  }).catch(e => { task.state = 'failed'; task.progress = null; task.error = (e && e.message) ? e.message : String(e); });
  res.json({ taskId });
});

// 单独补装 steamcmd(已装好本体、但当初跳过 steamcmd 的用户用; 装完工坊下载功能即可用)
app.post('/api/tmod/install-steamcmd', requireAuth, checkCsrf, (req, res) => {
  const lang = req.lang;
  if (fs.existsSync(STEAMCMD)) return res.status(400).json({ error: T(lang, 'steamcmd 已安装', 'steamcmd is already installed') });
  const taskId = crypto.randomBytes(8).toString('hex');
  const task = { taskId, kind: 'steamcmd', state: 'queued', error: null, progress: null };
  wsTasks.set(taskId, task);
  wsChain = wsChain.then(async () => { task.state = 'installing'; await installSteamcmd(lang); task.state = 'done'; })
    .catch(e => { task.state = 'failed'; task.error = (e && e.message) ? e.message : String(e); });
  res.json({ taskId });
});

// 游戏内控制台: 把命令写进启动脚本创建的 FIFO(save/say/kick/exit 等, 输出见实时日志)
app.post('/api/tmod/console', requireAuth, checkCsrf, async (req, res) => {
  const cmd = req.body && req.body.command;
  if (typeof cmd !== 'string' || !cmd.trim() || cmd.length > 500 || /[\r\n]/.test(cmd)) return res.status(400).json({ error: 'bad command' });
  try {
    const st = await fsp.stat(CONSOLE_FIFO).catch(() => null);
    if (!st || !st.isFIFO()) return res.status(400).json({ error: T(req.lang, '控制台不可用: 需用面板安装向导生成的启动方式(panel-start.sh)运行服务', 'Console unavailable: the service must be run using the startup method generated by the install wizard (panel-start.sh)') });
    // O_NONBLOCK: 无读端(服务未运行)时立刻报 ENXIO 而不是挂起
    const fh = await fsp.open(CONSOLE_FIFO, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
    try { await fh.write(cmd.trim() + '\n'); } finally { await fh.close(); }
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.code === 'ENXIO' ? T(req.lang, '服务器未运行(或正在启动), FIFO 暂无读端', 'Server is not running (or is starting up); the FIFO currently has no reader') : e.message });
  }
});

// ============ mod 版本归档 / 选版本(pin) ============
const MODVERSIONS_DIR = path.join(TMOD_DIR, '.modversions');      // 归档: <mod>/<version>.tmod
const INSTALLED_JSON = path.join(TMOD_DIR, 'installed.json');     // {modName: workshopId}
const PINS_PATH = path.join(DATA_DIR, 'pins.json');               // {modName: pinnedVersion}
function loadInstalled() { try { return JSON.parse(fs.readFileSync(INSTALLED_JSON, 'utf8')); } catch { return {}; } }
function loadPins() { try { return JSON.parse(fs.readFileSync(PINS_PATH, 'utf8')); } catch { return {}; } }
function savePins(p) { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(PINS_PATH, JSON.stringify(p, null, 2), { mode: 0o600 }); }

// 列出每个 mod 的归档版本 + 当前 pin 状态
app.get('/api/tmod/modversions', requireAuth, async (req, res) => {
  const pins = loadPins();
  try {
    const out = {};
    let names = [];
    try { names = (await fsp.readdir(MODVERSIONS_DIR, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name); } catch { /* 无归档 */ }
    for (const name of names) {
      let vers = [];
      try { vers = (await fsp.readdir(path.join(MODVERSIONS_DIR, name))).filter(f => f.endsWith('.tmod')).map(f => f.slice(0, -5)); } catch { /* ignore */ }
      vers.sort(verCmp);
      out[name] = { versions: vers, pinned: pins[name] || null };
    }
    res.json({ mods: out });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// 找某 mod 在工坊目录里要覆盖的版本子目录(最高 tML 版本子目录)
async function workshopActiveDir(modName, lang = 'zh') {
  const id = loadInstalled()[modName];
  if (!id) throw new Error(T(lang, 'installed.json 缺少 ' + modName + ' 的工坊ID', 'installed.json is missing the Workshop ID for ' + modName));
  const base = path.join(WORKSHOP_DIR, id);
  const subs = (await fsp.readdir(base, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name);
  const vers = subs.filter(s => /^[0-9]{4}\./.test(s)).sort(verCmp);
  const chosen = vers[vers.length - 1] || subs[0];
  if (!chosen) throw new Error(T(lang, '工坊目录无版本子目录', 'No version subdirectory in the Workshop folder'));
  return path.join(base, chosen);
}

// 拒绝路径穿越段(点名允许在中间但不得是 . / .. 整段)
function noTraverse(s) { return !s.split('/').some(seg => seg === '.' || seg === '..') && !s.includes('/') && !s.includes('\\'); }
// pin 某 mod 到指定归档版本: 用归档 .tmod 覆盖工坊子目录里的 .tmod(需重启生效)
app.post('/api/tmod/pin', requireAuth, checkCsrf, async (req, res) => {
  const mod = String((req.body && req.body.mod) || '');
  const version = String((req.body && req.body.version) || '');
  if (!/^[A-Za-z0-9_.\- ]+$/.test(mod) || !/^[A-Za-z0-9_.\-]+$/.test(version) || !noTraverse(mod) || !noTraverse(version))
    return res.status(400).json({ error: 'bad params' });
  const src = path.join(MODVERSIONS_DIR, mod, version + '.tmod');
  try {
    if (!fs.existsSync(src)) return res.status(404).json({ error: T(req.lang, '归档里无此版本', 'This version is not in the archive') });
    const dir = await workshopActiveDir(mod, req.lang);
    await fsp.copyFile(src, path.join(dir, mod + '.tmod'));
    const pins = loadPins(); pins[mod] = version; savePins(pins);
    res.json({ ok: true, needRestart: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// 取消 pin: 放回最高归档版本(即最新), 需重启生效
app.post('/api/tmod/unpin', requireAuth, checkCsrf, async (req, res) => {
  const mod = String((req.body && req.body.mod) || '');
  if (!/^[A-Za-z0-9_.\- ]+$/.test(mod) || !noTraverse(mod)) return res.status(400).json({ error: 'bad mod' });
  try {
    const vers = (await fsp.readdir(path.join(MODVERSIONS_DIR, mod))).filter(f => f.endsWith('.tmod')).map(f => f.slice(0, -5)).sort(verCmp);
    const latest = vers[vers.length - 1];
    if (latest) { const dir = await workshopActiveDir(mod, req.lang); await fsp.copyFile(path.join(MODVERSIONS_DIR, mod, latest + '.tmod'), path.join(dir, mod + '.tmod')); }
    const pins = loadPins(); delete pins[mod]; savePins(pins);
    res.json({ ok: true, needRestart: true });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ============ 文件管理 ============
app.get('/api/fs/list', requireAuth, async (req, res) => {
  const dir = safeAbs(req.query.path || '/');
  if (!dir) return res.status(400).json({ error: 'bad path' });
  try {
    const names = await fsp.readdir(dir);
    const items = [];
    for (const name of names) {
      try {
        const st = await fsp.lstat(path.join(dir, name));
        items.push({ name, dir: st.isDirectory(), size: st.size, mtime: st.mtimeMs, link: st.isSymbolicLink() });
      } catch { items.push({ name, dir: false, size: 0, mtime: 0, err: true }); }
    }
    items.sort((a, b) => (Number(b.dir) - Number(a.dir)) || a.name.localeCompare(b.name));
    // parent 钳制在 jail 内: 已在根目录时 parent 仍为根(前端据此隐藏"上级"), 避免点出 jail 报错
    const parent = (!FS_UNRESTRICTED && dir === FS_ROOT) ? dir : path.dirname(dir);
    res.json({ path: dir, parent, root: FS_UNRESTRICTED ? '/' : FS_ROOT, items });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.get('/api/fs/download', requireAuth, async (req, res) => {
  const fp = safeAbs(req.query.path || '');
  if (!fp) return res.status(400).json({ error: 'bad path' });
  try {
    const st = await fsp.stat(fp);
    if (!st.isFile()) return res.status(400).json({ error: T(req.lang, '不是文件', 'Not a file') });
    res.download(fp, path.basename(fp));
  } catch (e) { res.status(404).json({ error: e.message }); }
});

app.get('/api/fs/read', requireAuth, async (req, res) => {
  const fp = safeAbs(req.query.path || '');
  if (!fp) return res.status(400).json({ error: 'bad path' });
  try {
    const st = await fsp.stat(fp);
    if (!st.isFile()) return res.status(400).json({ error: T(req.lang, '不是文件', 'Not a file') });
    if (st.size > MAX_EDIT_BYTES) return res.status(413).json({ error: T(req.lang, '文件过大, 不支持在线编辑(可直接下载)', 'File is too large for online editing (you can download it directly)') });
    res.json({ content: await fsp.readFile(fp, 'utf8') });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/fs/write', requireAuth, checkCsrf, async (req, res) => {
  const fp = safeAbs(req.body && req.body.path);
  const content = req.body && req.body.content;
  if (!fp) return res.status(400).json({ error: 'bad path' });
  if (isProtectedTarget(fp)) return res.status(403).json({ error: T(req.lang, '该文件受保护, 不可编辑', 'This file is protected and cannot be edited') });
  if (typeof content !== 'string') return res.status(400).json({ error: 'bad content' });
  try { await fsp.writeFile(fp, content, 'utf8'); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/fs/mkdir', requireAuth, checkCsrf, async (req, res) => {
  const dir = safeAbs(req.body && req.body.path);
  if (!dir) return res.status(400).json({ error: 'bad path' });
  try { await fsp.mkdir(dir, { recursive: true }); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/fs/delete', requireAuth, checkCsrf, async (req, res) => {
  const fp = safeAbs(req.body && req.body.path);
  if (!fp || fp === '/') return res.status(400).json({ error: 'bad path' });
  if (isProtectedTarget(fp)) return res.status(403).json({ error: T(req.lang, '该文件受保护, 不可删除', 'This file is protected and cannot be deleted') });
  try { await fsp.rm(fp, { recursive: true, force: true }); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

app.post('/api/fs/rename', requireAuth, checkCsrf, async (req, res) => {
  const from = safeAbs(req.body && req.body.from);
  const to = safeAbs(req.body && req.body.to);
  if (!from || !to || from === '/') return res.status(400).json({ error: 'bad path' });
  if (isProtectedTarget(from) || isProtectedTarget(to)) return res.status(403).json({ error: T(req.lang, '该文件受保护, 不可重命名/覆盖', 'This file is protected and cannot be renamed/overwritten') });
  try { await fsp.rename(from, to); res.json({ ok: true }); }
  catch (e) { res.status(400).json({ error: e.message }); }
});

// 上传(流式), 文件名只取 basename 防穿越
app.post('/api/fs/upload', requireAuth, checkCsrf, (req, res) => {
  const lang = req.lang;
  const dir = safeAbs(req.query.dir || '');
  if (!dir) return res.status(400).json({ error: 'bad dir' });
  let bb;
  try { bb = busboy({ headers: req.headers, limits: { fileSize: MAX_UPLOAD_BYTES } }); }
  catch (e) { return res.status(400).json({ error: e.message }); }
  let had = false, failed = null, pending = 0, finished = false;
  const done = () => {
    if (finished && pending === 0) {
      if (failed) res.status(400).json({ error: failed });
      else if (!had) res.status(400).json({ error: T(lang, '无文件', 'No file') });
      else res.json({ ok: true });
    }
  };
  bb.on('file', (field, file, info) => {
    had = true; pending++;
    const name = path.basename(info.filename || 'upload.bin');
    if (isProtectedTarget(path.join(dir, name))) { failed = T(lang, '目标文件受保护, 不可上传覆盖', 'Target file is protected and cannot be overwritten by upload'); file.resume(); pending--; done(); return; }
    const ws = fs.createWriteStream(path.join(dir, name), { mode: 0o644 });
    file.pipe(ws);
    file.on('limit', () => { failed = T(lang, '文件超过大小上限', 'File exceeds the size limit'); ws.destroy(); });
    ws.on('error', e => { failed = e.message; pending--; done(); });
    ws.on('close', () => { pending--; done(); });
  });
  bb.on('close', () => { finished = true; done(); });
  bb.on('error', e => { if (!res.headersSent) res.status(400).json({ error: e.message }); });
  req.pipe(bb);
});


// ---------- 静态前端 + SPA 回退 ----------
app.use(express.static(WEB_DIST));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(WEB_DIST, 'index.html'));
});

// 定时世界备份(每 1 小时; 仅当世界有改动才备份, 配合停止/重启前的自动备份)
setInterval(() => { maybeBackupWorld().catch(() => {}); }, 1 * 3600 * 1000);

app.listen(PORT, BIND_IP, () => {
  console.log(`[tml-panel] v${PKG_VERSION} listening on http://${BIND_IP}:${PORT} (service=${TMOD_SERVICE}, region=${REGION})`);
  // 首次运行提示 setup token(设好管理员密码后不再出现)
  const tok = !config.passHash && currentSetupToken();
  if (tok) console.log(`[tml-panel] 首次设置: 打开面板并输入 setup token: ${tok}`);
});
