import { useEffect, useRef, useState } from 'react'
import { getJSON, postJSON } from '../api'
import type { TmodStatus } from '../types'
import { useLang } from '../i18n'

interface Monitor { players: number; port: number; cpu: { load1: number; cores: number }; mem: { total: number; free: number; proc: number }; disk: { size: number; used: number; avail: number } | null; server: { active: string; sub: string; since: string } }
interface Backup { world: string; file: string; time: number; size: number }
interface BodyLatest { tag: string; name: string; publishedAt: string; size: number }
interface BodyVer { local: string | null; latest: BodyLatest | null; hasUpdate: boolean; error: string | null }
interface BodyProgress { pct: number; done: number; total: number }
interface BodyTask { state: string; error: string | null; from?: string; to?: string; mirror?: string | null; progress?: BodyProgress | null }

// 就近双语词表: BODY_STATE 为后端状态码 -> 显示文案(key 不变, 只翻译值)
const M = {
  zh: {
    // 本体升级任务各状态的中文标签
    BODY_STATE: {
      queued: '排队中', running: '准备中…', downloading: '下载中…', 'backing-up': '备份本体…',
      stopping: '停服中…', extracting: '解压覆盖…', restarting: '启动中…', healthcheck: '健康检查…',
      'rolling-back': '回滚中…', 'rolled-back': '⚠️ 已回滚', 'up-to-date': '已是最新', done: '✅ 完成', failed: '❌ 失败',
    } as Record<string, string>,
    actionFailed: (m: string) => '操作失败: ' + m,
    backupFailed: (m: string) => '备份失败: ' + m,
    restoreConfirm: (w: string, t: string) => `恢复存档「${w}」到 ${t}？\n恢复前会自动给当前存档留底，服务器需先停止。`,
    restored: '已恢复',
    restoreFailed: (m: string) => '恢复失败: ' + m,
    delConfirm: '删除这个备份？',
    lostContact: '与后台失去联系，请刷新页面确认升级结果',
    upgradeConfirm: (to: string) => `升级 tModLoader 本体到 ${to}？\n先下载(服务器保持在线)，随后停服覆盖并重启+健康检查，失败自动回滚。停服期间(约 1-3 分钟)会踢下线玩家。`,
    running: '● 运行中',
    start: '启动',
    restart: '重启',
    stop: '停止',
    bodyVersionTitle: 'tModLoader 本体版本',
    checking: '检查中…',
    checkUpdate: '检查更新',
    currentLabel: '当前：',
    unknown: '未知',
    latestLabel: '最新：',
    datePar: (d: string) => '（' + d + '）',
    upToDate: '已是最新',
    upgradeTo: (tag?: string) => '🆕 一键升级到 ' + tag,
    bodyUpgradeHint: '升级走 GitHub release（按区域自动选择可用下载源）。流程：先下载(服务器保持在线)→自动备份本体+世界→停服覆盖→重启并健康检查，失败自动回滚。升级后记得去「添加模组」同步更新模组。',
    checkFailed: (e: string) => '检查失败：' + e + '（网络/镜像波动，可稍后重试）',
    bodyUpgrade: '本体升级',
    mirrorLabel: '镜像：',
    upgradedTo: (to?: string) => '✅ 已升级到 ' + to + '，建议去「添加/更新模组」同步更新模组。',
    onlinePlayers: (port: number) => '在线玩家(端口 ' + port + ')',
    cpuLoad: (cores: number) => 'CPU 负载 / ' + cores + ' 核',
    memTotal: '内存(整机)',
    procMem: 'tmod 进程内存',
    disk: (avail: string) => '磁盘(剩 ' + avail + ')',
    worldBackupTitle: '世界存档备份',
    currentWorld: (w: string) => '（当前：' + w + '）',
    backingUp: '备份中…',
    backupNow: '立即备份',
    collapse: '收起',
    expandList: (n: number) => '展开列表(' + n + ')',
    backupHint: (size: string) => '停止/重启前会自动备份；每 1 小时一次（仅当世界有改动才备份）；每个世界各自最多留几份（新的替换旧的），切换世界不会删旧世界的备份。当前备份共占 ' + size + '。',
    thWorld: '世界',
    thTime: '时间',
    thSize: '大小',
    thAction: '操作',
    download: '下载',
    restore: '恢复',
    delete: '删除',
    noBackups: '还没有备份。点「立即备份」或停止/重启时会自动生成。',
    consoleTitle: '控制台',
    cmdPlaceholder: '输入服务器命令, 如 save / say 内容 / playing / kick 玩家名',
    sending: '发送中…',
    send: '发送',
    waitingLog: '（等待日志…）',
  },
  en: {
    BODY_STATE: {
      queued: 'Queued', running: 'Preparing…', downloading: 'Downloading…', 'backing-up': 'Backing up engine…',
      stopping: 'Stopping…', extracting: 'Extracting…', restarting: 'Starting…', healthcheck: 'Health check…',
      'rolling-back': 'Rolling back…', 'rolled-back': '⚠️ Rolled back', 'up-to-date': 'Up to date', done: '✅ Done', failed: '❌ Failed',
    } as Record<string, string>,
    actionFailed: (m: string) => 'Action failed: ' + m,
    backupFailed: (m: string) => 'Backup failed: ' + m,
    restoreConfirm: (w: string, t: string) => `Restore world "${w}" to ${t}?\nThe current save will be backed up first, and the server must be stopped.`,
    restored: 'Restored',
    restoreFailed: (m: string) => 'Restore failed: ' + m,
    delConfirm: 'Delete this backup?',
    lostContact: 'Lost contact with the backend. Refresh the page to confirm the upgrade result.',
    upgradeConfirm: (to: string) => `Upgrade the tModLoader engine to ${to}?\nDownload first (server stays online), then stop, overwrite, restart and health-check, with automatic rollback on failure. Players will be kicked during the downtime (about 1-3 minutes).`,
    running: '● Running',
    start: 'Start',
    restart: 'Restart',
    stop: 'Stop',
    bodyVersionTitle: 'tModLoader Engine Version',
    checking: 'Checking…',
    checkUpdate: 'Check for updates',
    currentLabel: 'Current: ',
    unknown: 'Unknown',
    latestLabel: 'Latest: ',
    datePar: (d: string) => ' (' + d + ')',
    upToDate: 'Up to date',
    upgradeTo: (tag?: string) => '🆕 Upgrade to ' + tag,
    bodyUpgradeHint: 'Upgrades pull from GitHub releases (an available download source is chosen automatically by region). Flow: download first (server stays online) → auto-backup engine + worlds → stop and overwrite → restart and health-check, with automatic rollback on failure. After upgrading, remember to sync mods via "Add Mods".',
    checkFailed: (e: string) => 'Check failed: ' + e + ' (network/mirror hiccup, try again later)',
    bodyUpgrade: 'Engine upgrade',
    mirrorLabel: 'Mirror: ',
    upgradedTo: (to?: string) => '✅ Upgraded to ' + to + '. Consider syncing mods via "Add/Update Mods".',
    onlinePlayers: (port: number) => 'Online players (port ' + port + ')',
    cpuLoad: (cores: number) => 'CPU load / ' + cores + ' cores',
    memTotal: 'Memory (system)',
    procMem: 'tmod process memory',
    disk: (avail: string) => 'Disk (' + avail + ' free)',
    worldBackupTitle: 'World Save Backups',
    currentWorld: (w: string) => ' (current: ' + w + ')',
    backingUp: 'Backing up…',
    backupNow: 'Back up now',
    collapse: 'Collapse',
    expandList: (n: number) => 'Show list (' + n + ')',
    backupHint: (size: string) => "Auto-backup before stop/restart; hourly (only when the world has changed); each world keeps a few copies (new replaces old), and switching worlds won't delete other worlds' backups. Backups currently use " + size + '.',
    thWorld: 'World',
    thTime: 'Time',
    thSize: 'Size',
    thAction: 'Actions',
    download: 'Download',
    restore: 'Restore',
    delete: 'Delete',
    noBackups: 'No backups yet. Click "Back up now", or one is created automatically on stop/restart.',
    consoleTitle: 'Console',
    cmdPlaceholder: 'Enter a server command, e.g. save / say <text> / playing / kick <player>',
    sending: 'Sending…',
    send: 'Send',
    waitingLog: '(waiting for logs…)',
  },
}

// 从镜像完整 URL 取主机名展示
function mirrorHost(u: string) { try { return new URL(u).host } catch { return u } }

// 字节 -> 易读
function fmtSize(b: number) {
  if (!b) return '0'; const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, n = b
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++ }
  return n.toFixed(n < 10 && i > 0 ? 1 : 0) + u[i]
}

// tmod 管理: 状态 + 启停重启 + 资源/在线监控 + 世界存档备份 + 实时日志(SSE)
export default function Tmod({ service }: { service: string }) {
  const { lang } = useLang(); const t = M[lang]
  const [st, setSt] = useState<TmodStatus | null>(null)
  const [mon, setMon] = useState<Monitor | null>(null)
  const [backups, setBackups] = useState<Backup[]>([])
  const [bakTotal, setBakTotal] = useState(0)
  const [activeWorld, setActiveWorld] = useState<string | null>(null)
  const [showBak, setShowBak] = useState(false)
  const [bakBusy, setBakBusy] = useState('')
  const [busy, setBusy] = useState('')
  const [log, setLog] = useState('')
  const logRef = useRef<HTMLDivElement>(null)
  const [bodyVer, setBodyVer] = useState<BodyVer | null>(null)   // 本体版本检测结果
  const [bodyChecking, setBodyChecking] = useState(false)
  const [bodyTask, setBodyTask] = useState<BodyTask | null>(null) // 本体升级任务进度
  const [cmd, setCmd] = useState('')            // 控制台命令输入
  const [sending, setSending] = useState(false)
  const [consoleMsg, setConsoleMsg] = useState('')

  // 轮询服务状态 + 监控
  async function loadStatus() { try { setSt(await getJSON<TmodStatus>('/api/tmod/status')) } catch { /* 忽略 */ } }
  async function loadMonitor() { try { setMon(await getJSON<Monitor>('/api/tmod/monitor')) } catch { /* 忽略 */ } }
  async function loadBackups() {
    try { const r = await getJSON<{ backups: Backup[]; active: string | null; totalSize: number }>('/api/tmod/world/backups'); setBackups(r.backups); setActiveWorld(r.active); setBakTotal(r.totalSize || 0) } catch { /* 忽略 */ }
  }
  // 检测本体版本(本地 vs GitHub 最新); 挂载时拉一次, 也可手动「检查更新」
  async function loadBodyVer() { try { setBodyVer(await getJSON<BodyVer>('/api/tmod/body/version')) } catch { /* 忽略 */ } }
  useEffect(() => {
    loadStatus(); loadMonitor(); loadBackups(); loadBodyVer()
    const t = setInterval(() => { loadStatus(); loadMonitor() }, 5000)
    return () => clearInterval(t)
  }, [])

  // 订阅实时日志(只保留最近 600 行)
  useEffect(() => {
    const es = new EventSource('/api/tmod/logs/stream')
    es.onmessage = ev => setLog(prev => (prev + ev.data + '\n').split('\n').slice(-600).join('\n'))
    return () => es.close()
  }, [])
  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight }, [log])

  // 执行服务动作(停止/重启后端会自动先备份世界)
  async function act(action: string) {
    setBusy(action)
    try { await postJSON('/api/tmod/action', { action }); await loadStatus(); loadBackups() }
    catch (e) { alert(t.actionFailed((e as Error).message)) } finally { setBusy('') }
  }
  // 立即备份当前世界
  async function doBackup() {
    setBakBusy('backup')
    try { await postJSON('/api/tmod/world/backup', {}); await loadBackups(); setShowBak(true) }
    catch (e) { alert(t.backupFailed((e as Error).message)) } finally { setBakBusy('') }
  }
  // 恢复某备份(后端要求服务器先停, 并会给当前存档留底)
  async function restoreBackup(b: Backup) {
    if (!confirm(t.restoreConfirm(b.world, new Date(b.time).toLocaleString()))) return
    setBakBusy(b.file)
    try { await postJSON('/api/tmod/world/restore', { file: b.file }); alert(t.restored); await loadBackups() }
    catch (e) { alert(t.restoreFailed((e as Error).message)) } finally { setBakBusy('') }
  }
  async function delBackup(b: Backup) {
    if (!confirm(t.delConfirm)) return
    try { await postJSON('/api/tmod/world/backup/delete', { file: b.file }); await loadBackups() } catch (e) { alert((e as Error).message) }
  }

  // 手动检查本体更新
  async function checkBody() { setBodyChecking(true); try { await loadBodyVer() } finally { setBodyChecking(false) } }
  // 发送控制台命令(输出显示在实时日志里)
  async function sendCmd() {
    const c = cmd.trim(); if (!c || sending) return
    setSending(true); setConsoleMsg('')
    try { await postJSON('/api/tmod/console', { command: c }); setCmd('') }
    catch (e) { setConsoleMsg((e as Error).message) }
    finally { setSending(false) }
  }
  // 轮询本体升级任务(复用工坊任务轮询接口), 结束后刷新状态/备份/版本; 容忍瞬时错误
  function pollBody(taskId: string) {
    let fails = 0
    const timer = setInterval(async () => {
      try {
        const t = await getJSON<BodyTask>('/api/workshop/task/' + taskId)
        fails = 0; setBodyTask(t)
        if (['done', 'failed', 'rolled-back', 'up-to-date'].includes(t.state)) { clearInterval(timer); loadStatus(); loadBackups(); loadBodyVer() }
      } catch (e) {
        if ((e as Error).message.includes('任务不存在') || ++fails >= 5) {
          clearInterval(timer)
          setBodyTask(prev => prev ? { ...prev, state: 'failed', error: t.lostContact } : prev)
        }
      }
    }, 2000)
  }
  // 一键升级本体: 先下载(在线)→停服覆盖→重启+健康检查→失败自动回滚
  async function upgradeBody(tag?: string) {
    const to = tag || bodyVer?.latest?.tag
    if (!to) return
    if (!confirm(t.upgradeConfirm(to))) return
    try {
      const r = await postJSON<{ taskId: string }>('/api/tmod/body/update', tag ? { version: tag } : {})
      setBodyTask({ state: 'queued', error: null })
      pollBody(r.taskId)
    } catch (e) { alert((e as Error).message) }
  }

  const on = st?.active === 'active'
  // 本体升级任务是否进行中(用于禁用升级按钮)
  const bodyRunning = !!bodyTask && !['done', 'failed', 'rolled-back', 'up-to-date'].includes(bodyTask.state)
  return (
    <div>
      <div className="row">
        <span className={'badge ' + (on ? 'on' : 'off')}>{on ? t.running : '○ ' + (st?.active || '...')}</span>
        <span className="meta">{service}{st?.sub ? ' · ' + st.sub : ''}</span>
        <div className="spacer" />
        <button className="btn green" disabled={!!busy} onClick={() => act('start')}>{t.start}</button>
        <button className="btn yellow" disabled={!!busy} onClick={() => act('restart')}>{t.restart}</button>
        <button className="btn red" disabled={!!busy} onClick={() => act('stop')}>{t.stop}</button>
      </div>

      {/* tModLoader 本体(引擎)版本 + 一键升级 */}
      <div className="section-title">{t.bodyVersionTitle}
        <button className="btn ghost" style={{ marginLeft: 10, padding: '2px 10px', fontSize: 12 }} disabled={bodyChecking || bodyRunning} onClick={checkBody}>{bodyChecking ? t.checking : t.checkUpdate}</button>
      </div>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <span className="meta">{t.currentLabel}<b>{bodyVer?.local || t.unknown}</b></span>
        {bodyVer?.latest && <span className="meta">{t.latestLabel}{bodyVer.latest.tag}{bodyVer.latest.publishedAt ? t.datePar(new Date(bodyVer.latest.publishedAt).toLocaleDateString()) : ''}</span>}
        {bodyVer && !bodyVer.hasUpdate && !bodyVer.error && <span className="badge on">{t.upToDate}</span>}
        {bodyVer?.hasUpdate && !bodyRunning && <button className="btn yellow" onClick={() => upgradeBody()}>{t.upgradeTo(bodyVer.latest?.tag)}</button>}
      </div>
      <div className="meta">{t.bodyUpgradeHint}</div>
      {bodyVer?.error && <div className="err">{t.checkFailed(bodyVer.error)}</div>}
      {bodyTask && (() => {
        const p = bodyTask.progress
        const failed = bodyTask.state === 'failed' || bodyTask.state === 'rolled-back'
        const done = bodyTask.state === 'done' || bodyTask.state === 'up-to-date'
        return (
          <div className="tk" style={{ maxWidth: 480, marginTop: 8 }}>
            <div className="tk-row">
              <span className="tk-label">{t.bodyUpgrade}{bodyTask.from ? ' ' + bodyTask.from + ' → ' + bodyTask.to : ''}</span>
              <span className={'badge ' + (done ? 'on' : failed ? 'off' : '')}>{t.BODY_STATE[bodyTask.state] || bodyTask.state}</span>
            </div>
            {p && p.total > 0 && (<>
              <div className="tk-bar"><div className="tk-fill" style={{ width: Math.min(100, p.pct || 0) + '%' }} /></div>
              <div className="tk-info">{(p.pct || 0).toFixed(0)}% · {fmtSize(p.done)}/{fmtSize(p.total)}</div>
            </>)}
            {!p && !failed && !done && <div className="tk-bar indet"><div className="tk-fill" /></div>}
            {bodyTask.mirror && <div className="tk-info">{t.mirrorLabel}{mirrorHost(bodyTask.mirror)}</div>}
            {bodyTask.error && <div className="tk-info err">{bodyTask.error}</div>}
            {bodyTask.state === 'done' && <div className="tk-info">{t.upgradedTo(bodyTask.to)}</div>}
          </div>
        )
      })()}

      {/* 资源 / 在线监控 */}
      {mon && (
        <div className="overview" style={{ marginTop: 12 }}>
          <div className="ov"><b>{mon.players}</b><span>{t.onlinePlayers(mon.port)}</span></div>
          <div className="ov"><b>{mon.cpu.load1.toFixed(2)}</b><span>{t.cpuLoad(mon.cpu.cores)}</span></div>
          <div className="ov"><b>{fmtSize(mon.mem.total - mon.mem.free)} / {fmtSize(mon.mem.total)}</b><span>{t.memTotal}</span></div>
          <div className="ov"><b>{mon.mem.proc ? fmtSize(mon.mem.proc) : '-'}</b><span>{t.procMem}</span></div>
          {mon.disk && <div className="ov"><b>{fmtSize(mon.disk.used)} / {fmtSize(mon.disk.size)}</b><span>{t.disk(fmtSize(mon.disk.avail))}</span></div>}
        </div>
      )}

      {/* 世界存档备份 */}
      <div className="section-title">{t.worldBackupTitle}{activeWorld ? t.currentWorld(activeWorld) : ''}
        <button className="btn" style={{ marginLeft: 10, padding: '2px 12px', fontSize: 12 }} disabled={!!bakBusy} onClick={doBackup}>{bakBusy === 'backup' ? t.backingUp : t.backupNow}</button>
        <button className="btn ghost" style={{ marginLeft: 6, padding: '2px 10px', fontSize: 12 }} onClick={() => setShowBak(s => !s)}>{showBak ? t.collapse : t.expandList(backups.length)}</button>
      </div>
      <div className="meta">{t.backupHint(fmtSize(bakTotal))}</div>
      {showBak && (
        <table>
          <thead><tr><th>{t.thWorld}</th><th>{t.thTime}</th><th>{t.thSize}</th><th style={{ textAlign: 'right' }}>{t.thAction}</th></tr></thead>
          <tbody>
            {backups.map(b => (
              <tr key={b.file}>
                <td>{b.world}</td>
                <td className="sz">{new Date(b.time).toLocaleString()}</td>
                <td className="sz">{fmtSize(b.size)}</td>
                <td className="act">
                  <a href={'/api/tmod/world/backup/download?file=' + encodeURIComponent(b.file)}><button>{t.download}</button></a>
                  <button disabled={!!bakBusy} onClick={() => restoreBackup(b)}>{t.restore}</button>
                  <button onClick={() => delBackup(b)}>{t.delete}</button>
                </td>
              </tr>
            ))}
            {backups.length === 0 && <tr><td colSpan={4} className="meta">{t.noBackups}</td></tr>}
          </tbody>
        </table>
      )}

      {/* 游戏控制台: 命令经 FIFO 送入服务端 stdin(需面板安装向导生成的启动方式), 输出看下方实时日志 */}
      <div className="section-title">{t.consoleTitle}</div>
      <div className="row">
        <input placeholder={t.cmdPlaceholder} value={cmd}
          onChange={e => setCmd(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') sendCmd() }}
          style={{ flex: 1, maxWidth: 480 }} />
        <button className="btn" disabled={!cmd.trim() || sending} onClick={sendCmd}>{sending ? t.sending : t.send}</button>
        {consoleMsg && <span className="meta err">{consoleMsg}</span>}
      </div>

      <div className="logbox" ref={logRef}>{log || t.waitingLog}</div>
    </div>
  )
}
