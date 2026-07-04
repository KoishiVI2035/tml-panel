import { useEffect, useRef, useState } from 'react'
import { getJSON, postJSON, csrfHeader } from '../api'
import { useLang } from '../i18n'
import Select from './Select'

interface WsItem { id: string; title: string; desc: string; preview: string; subs: number; updated: number }
interface UpdItem { mod: string; id: string; hasUpdate: boolean; localTime: number; remoteTime: number }
interface SubItem { id: string; name: string; displayName: string; version: string; preview: string }
interface Progress { pct: number; done: number; total: number; id?: string }
interface TaskItem { mod: string; step: string; ok: boolean | null; err: string | null; progress?: Progress | null }
interface Task { taskId: string; label: string; kind: 'download' | 'update'; state: string; error: string | null; mod?: string | null; installed?: string[]; unresolved?: string[]; items?: TaskItem[]; progress?: Progress | null; _speed?: number }

// 就近双语词表: key 完全一致, 值分别是中文原文与地道英文
const M = {
  zh: {
    // 任务状态码 -> 显示文案(key 是后端状态码, 不可改)
    STATE: {
      queued: '排队中', downloading: '下载中…', installing: '安装中…', running: '处理中…',
      archiving: '归档中…', 'archiving-new': '归档中…', restarting: '重启中…', healthcheck: '健康检查…',
      'rolling-back': '回滚中…', 'rolled-back': '⚠️ 已回滚', done: '✅ 完成', failed: '❌ 失败',
    } as Record<string, string>,
    pinned: (mod: string) => '已切换「' + mod + '」版本，重启 tmod 后生效',
    pinFail: (e: string) => '切换失败: ' + e,
    keySaved: 'Key 已保存',
    saveFail: (e: string) => '保存失败: ' + e,
    lostBackend: '与后台失去联系',
    noIdFound: '没识别到工坊ID，请粘贴工坊链接或纯数字ID',
    workshopLabel: (id: string) => '工坊 ' + id,
    uploading: '上传中…',
    uploadFailErr: '上传失败',
    uploaded: '已上传到 Mods',
    uploadFail: (e: string) => '上传失败: ' + e,
    confirmRestart: '更新后会重启服务器(踢掉在线玩家)，并做健康检查，失败自动回滚。继续？',
    installSteamcmdLabel: '安装 steamcmd',
    steamcmdMissing: '⚠️ 未安装 steamcmd —— 工坊搜索/订阅下载不可用（仍可上传 .tmod 或粘贴链接手动装）。',
    installSteamcmdBtn: '补装 steamcmd',
    checkUpdTitle: '检查 / 更新 mod',
    checking: '检查中…',
    checkUpd: '检查更新',
    restartAfter: '更新后重启(健康检查+失败自动回滚)',
    updateAllLabel: (n: number) => '更新全部(' + n + ')',
    updateAllBtn: (n: number) => '更新全部有新版（' + n + '）',
    allLatest: '全部已是最新 ✅',
    updateOneLabel: (mod: string) => '更新 ' + mod,
    updateThis: '更新这个',
    subscribedTitle: (n: number) => '已订阅的 mod（' + n + '）',
    collapse: '收起',
    expand: '展开',
    filterSubs: '筛选已订阅…',
    versionHint: '有历史版本的 mod 右侧可切换版本（更新会自动归档旧版，重启后生效）。',
    modTitle: (name: string, id: string) => name + ' · 工坊ID ' + id,
    latest: '最新',
    steamKeyTitle: 'Steam API Key（站内搜索 / 自动补前置需要）',
    keyConfigured: '✓ 已配置 Key',
    keyUsable: '搜索与自动补前置可用',
    noKeyHintPre: '没 Key 也能粘链接订阅/上传(但不自动补前置)。开搜索请到 ',
    noKeyHintPost: '（需墙外+账号消费过≥$5）申请。',
    keyPlaceholder: '粘贴 32 位 Steam Web API Key',
    saveKey: '保存 Key',
    searchTitle: '搜索工坊 mod',
    searchPlaceholder: '输入 mod 名搜索…',
    searchPlaceholderNoKey: '（先配置上面的 Key 才能搜索）',
    subscribedBadge: '✓ 已订阅',
    download: '下载',
    searchingText: '搜索中…',
    loadMore: '加载更多',
    pasteTitle: '粘贴工坊链接 / ID 订阅（自动补前置）',
    pastePlaceholder: '粘贴 steamcommunity 工坊链接 或 纯数字ID',
    uploadTitle: '上传 .tmod 到 Mods',
    tasksTitle: (n: number) => '任务（' + n + '）',
    clearDone: '清除已完成',
    activeMod: (mod: string) => '：' + mod,
    succeeded: (ok: number, total: number) => ok + '/' + total + ' 成功',
    installedList: (names: string[]) => '已装：' + names.join('、'),
    unresolvedList: (names: string[]) => '未补前置：' + names.join('、'),
  },
  en: {
    STATE: {
      queued: 'Queued', downloading: 'Downloading…', installing: 'Installing…', running: 'Processing…',
      archiving: 'Archiving…', 'archiving-new': 'Archiving…', restarting: 'Restarting…', healthcheck: 'Health check…',
      'rolling-back': 'Rolling back…', 'rolled-back': '⚠️ Rolled back', done: '✅ Done', failed: '❌ Failed',
    } as Record<string, string>,
    pinned: (mod: string) => 'Switched "' + mod + '" version; takes effect after restarting tmod',
    pinFail: (e: string) => 'Switch failed: ' + e,
    keySaved: 'Key saved',
    saveFail: (e: string) => 'Save failed: ' + e,
    lostBackend: 'Lost connection to the backend',
    noIdFound: 'No workshop ID detected. Paste a workshop link or a numeric ID.',
    workshopLabel: (id: string) => 'Workshop ' + id,
    uploading: 'Uploading…',
    uploadFailErr: 'Upload failed',
    uploaded: 'Uploaded to Mods',
    uploadFail: (e: string) => 'Upload failed: ' + e,
    confirmRestart: 'Updating will restart the server (kicking online players), run a health check, and auto-rollback on failure. Continue?',
    installSteamcmdLabel: 'Install steamcmd',
    steamcmdMissing: '⚠️ steamcmd is not installed — workshop search / subscription download unavailable (you can still upload .tmod files or paste links to install manually).',
    installSteamcmdBtn: 'Install steamcmd',
    checkUpdTitle: 'Check / Update mods',
    checking: 'Checking…',
    checkUpd: 'Check for updates',
    restartAfter: 'Restart after update (health check + auto-rollback on failure)',
    updateAllLabel: (n: number) => 'Update all (' + n + ')',
    updateAllBtn: (n: number) => 'Update all with new versions (' + n + ')',
    allLatest: 'All up to date ✅',
    updateOneLabel: (mod: string) => 'Update ' + mod,
    updateThis: 'Update this',
    subscribedTitle: (n: number) => 'Subscribed mods (' + n + ')',
    collapse: 'Collapse',
    expand: 'Expand',
    filterSubs: 'Filter subscribed…',
    versionHint: 'Mods with previous versions can switch versions on the right (updating auto-archives the old version; takes effect after restart).',
    modTitle: (name: string, id: string) => name + ' · Workshop ID ' + id,
    latest: 'Latest',
    steamKeyTitle: 'Steam API Key (required for in-panel search / auto-resolving dependencies)',
    keyConfigured: '✓ Key configured',
    keyUsable: 'Search and auto dependency resolution available',
    noKeyHintPre: 'Without a Key you can still paste links to subscribe/upload (but dependencies are not auto-resolved). To enable search, apply at ',
    noKeyHintPost: ' (requires access outside the GFW + an account that has spent ≥$5).',
    keyPlaceholder: 'Paste your 32-character Steam Web API Key',
    saveKey: 'Save Key',
    searchTitle: 'Search workshop mods',
    searchPlaceholder: 'Enter a mod name to search…',
    searchPlaceholderNoKey: '(Configure the Key above first to search)',
    subscribedBadge: '✓ Subscribed',
    download: 'Download',
    searchingText: 'Searching…',
    loadMore: 'Load more',
    pasteTitle: 'Paste workshop link / ID to subscribe (auto-resolves dependencies)',
    pastePlaceholder: 'Paste a steamcommunity workshop link or a numeric ID',
    uploadTitle: 'Upload .tmod to Mods',
    tasksTitle: (n: number) => 'Tasks (' + n + ')',
    clearDone: 'Clear completed',
    activeMod: (mod: string) => ': ' + mod,
    succeeded: (ok: number, total: number) => ok + '/' + total + ' succeeded',
    installedList: (names: string[]) => 'Installed: ' + names.join(', '),
    unresolvedList: (names: string[]) => 'Unresolved dependencies: ' + names.join(', '),
  },
}

// 字节 -> MB 文本
function fmtMB(b: number) { return (b / 1048576).toFixed(b < 10485760 ? 1 : 0) + ' MB' }
// 取任务当前下载进度(更新任务取正在下载的那个 item)
function curProgress(t: Task): Progress | null {
  if (t.kind === 'update') return (t.items && t.items.find(i => i.step === 'downloading') || {}).progress || null
  return t.progress || null
}

// 添加模组 + 检查更新: Key / 搜索 / 粘贴订阅(自动补前置) / 上传 / 检查更新一键更新(备份回滚)
// modsDir: 本地 .tmod 上传目标目录(由后端 /api/state 下发, 跟随 TMOD_DIR 配置)
// steamcmdMissing: 当初安装时跳过了 steamcmd, 工坊搜索/下载不可用, 提供补装入口
export default function AddMods({ hasSteamKey, onChanged, modsDir = '/opt/tmod/Mods', steamcmdMissing = false }: { hasSteamKey: boolean; onChanged: () => void; modsDir?: string; steamcmdMissing?: boolean }) {
  const { lang } = useLang(); const t = M[lang]
  const [keyInput, setKeyInput] = useState('')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<WsItem[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchErr, setSearchErr] = useState('')
  const [paste, setPaste] = useState('')
  const [tasks, setTasks] = useState<Task[]>([])
  const [updates, setUpdates] = useState<UpdItem[] | null>(null)
  const [checking, setChecking] = useState(false)
  const [restart, setRestart] = useState(false)
  const [subscribed, setSubscribed] = useState<SubItem[]>([])
  const [subIds, setSubIds] = useState<Set<string>>(new Set())
  const [showSubs, setShowSubs] = useState(false)
  const [subFilter, setSubFilter] = useState('')
  const [mv, setMv] = useState<Record<string, { versions: string[]; pinned: string | null }>>({}) // 各mod归档版本
  const [msg, setMsg] = useState('')
  const speedRef = useRef<Record<string, { done: number; time: number }>>({}) // 任务下载测速

  // 加载已订阅(已装)mod 列表 + 工坊ID集合(用于搜索结果打标)
  async function loadSubscribed() {
    try { const r = await getJSON<{ installed: SubItem[]; ids: string[] }>('/api/workshop/installed'); setSubscribed(r.installed); setSubIds(new Set(r.ids)) }
    catch { /* 忽略 */ }
  }
  // 加载各 mod 的归档版本(用于行内版本切换)
  async function loadMv() {
    try { setMv((await getJSON<{ mods: Record<string, { versions: string[]; pinned: string | null }> }>('/api/tmod/modversions')).mods) }
    catch { /* 忽略 */ }
  }
  useEffect(() => { loadSubscribed(); loadMv() }, [])

  // 切换某 mod 启用版本(pin 旧版 / 回最新), 重启生效
  async function pinVersion(mod: string, version: string) {
    try {
      if (version === '__latest__') await postJSON('/api/tmod/unpin', { mod })
      else await postJSON('/api/tmod/pin', { mod, version })
      await Promise.all([loadMv(), loadSubscribed()])
      setMsg(t.pinned(mod))
    } catch (e) { setMsg(t.pinFail((e as Error).message)) }
  }

  // 搜索(防抖)
  async function doSearch(cur: string, append: boolean) {
    setSearching(true); setSearchErr('')
    try {
      const r = await getJSON<{ items: WsItem[]; next_cursor: string | null }>('/api/workshop/search?q=' + encodeURIComponent(query) + '&cursor=' + encodeURIComponent(cur))
      setResults(prev => (append ? [...prev, ...r.items] : r.items)); setCursor(r.next_cursor)
    } catch (e) { setSearchErr((e as Error).message); if (!append) setResults([]) } finally { setSearching(false) }
  }
  useEffect(() => {
    if (!hasSteamKey) return
    const timer = setTimeout(() => doSearch('*', false), 400)
    return () => clearTimeout(timer)
  }, [query, hasSteamKey]) // eslint-disable-line react-hooks/exhaustive-deps

  async function saveKey() {
    try { await postJSON('/api/settings/steamkey', { key: keyInput.trim() }); setKeyInput(''); setMsg(t.keySaved); onChanged() }
    catch (e) { setMsg(t.saveFail((e as Error).message)) }
  }

  // 轮询任务(下载/更新通用), 顺带按进度增量算下载速度; 容忍瞬时错误, 任务丢失或连续失败才停
  function poll(taskId: string) {
    let fails = 0
    const timer = setInterval(async () => {
      try {
        const task = await getJSON<Task>('/api/workshop/task/' + taskId)
        fails = 0
        const prog = curProgress(task)
        let speed = 0
        if (prog && prog.done) {
          const prev = speedRef.current[taskId], now = Date.now()
          if (prev && now > prev.time && prog.done >= prev.done) speed = (prog.done - prev.done) / ((now - prev.time) / 1000)
          speedRef.current[taskId] = { done: prog.done, time: now }
        }
        setTasks(list => list.map(x => (x.taskId === taskId ? { ...x, ...task, _speed: speed || x._speed } : x)))
        if (task.state === 'done' || task.state === 'failed' || task.state === 'rolled-back') { clearInterval(timer); delete speedRef.current[taskId]; if (task.state === 'done') loadSubscribed() }
      } catch (e) {
        if ((e as Error).message.includes('任务不存在') || ++fails >= 5) {
          clearInterval(timer); delete speedRef.current[taskId]
          setTasks(list => list.map(x => (x.taskId === taskId && !['done', 'failed', 'rolled-back'].includes(x.state) ? { ...x, state: 'failed', error: t.lostBackend } : x)))
        }
      }
    }, 2000)
  }
  // 下载(订阅): 后端会自动补前置
  async function download(id: string, label: string) {
    try {
      const r = await postJSON<{ taskId: string }>('/api/workshop/download', { id })
      setTasks(ts => [{ taskId: r.taskId, label, kind: 'download', state: 'queued', error: null }, ...ts])
      poll(r.taskId)
    } catch (e) { alert((e as Error).message) }
  }
  function pasteDownload() {
    const m = paste.match(/[?&]id=(\d+)/) || paste.match(/(\d{6,})/)
    if (!m) { alert(t.noIdFound); return }
    download(m[1], t.workshopLabel(m[1])); setPaste('')
  }
  async function uploadTmod(files: FileList) {
    const fd = new FormData(); Array.from(files).forEach(f => fd.append('file', f))
    setMsg(t.uploading)
    try {
      const r = await fetch('/api/fs/upload?dir=' + encodeURIComponent(modsDir), { method: 'POST', headers: csrfHeader(), body: fd })
      if (!r.ok) throw new Error((await r.json().catch(() => ({} as { error?: string }))).error || t.uploadFailErr)
      setMsg(t.uploaded)
    } catch (e) { setMsg(t.uploadFail((e as Error).message)) }
  }

  // 检查更新(只比对时间, 不下载)
  async function checkUpdates() {
    setChecking(true)
    try { setUpdates((await getJSON<{ updates: UpdItem[] }>('/api/workshop/updates')).updates) }
    catch (e) { alert((e as Error).message) } finally { setChecking(false) }
  }
  // 一键更新(备份+下载+可选重启+失败回滚)
  async function doUpdate(ids: string[], label: string) {
    if (!ids.length) return
    if (restart && !confirm(t.confirmRestart)) return
    try {
      const r = await postJSON<{ taskId: string }>('/api/workshop/update', { ids, restart })
      setTasks(ts => [{ taskId: r.taskId, label, kind: 'update', state: 'queued', error: null }, ...ts])
      poll(r.taskId)
    } catch (e) { alert((e as Error).message) }
  }

  const upd = updates ? updates.filter(u => u.hasUpdate) : []

  // 补装 steamcmd(当初安装向导跳过了它): 提交任务并轮询, 完成后刷新
  async function installSteamcmd() {
    try {
      const r = await postJSON<{ taskId: string }>('/api/tmod/install-steamcmd', {})
      setTasks(ts => [{ taskId: r.taskId, label: t.installSteamcmdLabel, kind: 'download', state: 'queued', error: null }, ...ts])
      poll(r.taskId)
    } catch (e) { alert((e as Error).message) }
  }

  return (
    <div>
      {steamcmdMissing && (
        <div className="depwarn" style={{ marginBottom: 10 }}>
          {t.steamcmdMissing}
          <button className="btn" style={{ marginLeft: 10 }} onClick={installSteamcmd}>{t.installSteamcmdBtn}</button>
        </div>
      )}
      {/* 检查更新 */}
      <div className="section-title">{t.checkUpdTitle}</div>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <button className="btn" disabled={checking} onClick={checkUpdates}>{checking ? t.checking : t.checkUpd}</button>
        <label className="switch"><input type="checkbox" checked={restart} onChange={e => setRestart(e.target.checked)} />{t.restartAfter}</label>
        {upd.length > 0 && <button className="btn yellow" onClick={() => doUpdate(upd.map(u => u.id), t.updateAllLabel(upd.length))}>{t.updateAllBtn(upd.length)}</button>}
      </div>
      {updates && (upd.length === 0
        ? <div className="meta" style={{ marginTop: 6 }}>{t.allLatest}</div>
        : <div className="cfg-grid">{upd.map(u => (
            <div className="field" key={u.id}>
              <label>🆕 {u.mod}</label>
              <button className="btn ghost" onClick={() => doUpdate([u.id], t.updateOneLabel(u.mod))}>{t.updateThis}</button>
            </div>))}</div>)}

      {/* 已订阅列表 */}
      <div className="section-title">{t.subscribedTitle(subscribed.length)}
        <button className="btn ghost" style={{ marginLeft: 10, padding: '2px 10px', fontSize: 12 }} onClick={() => setShowSubs(s => !s)}>{showSubs ? t.collapse : t.expand}</button>
      </div>
      {showSubs && (<>
        <input placeholder={t.filterSubs} value={subFilter} onChange={e => setSubFilter(e.target.value)} style={{ maxWidth: 260, marginTop: 6 }} />
        <div className="meta" style={{ marginTop: 4 }}>{t.versionHint}</div>
        <div className="mod-list">
          {subscribed.filter(m => (m.displayName + m.name).toLowerCase().includes(subFilter.toLowerCase())).map(m => {
            const vinfo = mv[m.name]
            const canSwitch = vinfo && (vinfo.versions.length > 1 || vinfo.pinned)
            return (
              <div className="mod-item" key={m.id} title={t.modTitle(m.name, m.id)} style={{ cursor: 'default' }}>
                {m.preview
                  ? <img className="mi-icon" src={m.preview} alt="" onError={e => { (e.target as HTMLImageElement).style.visibility = 'hidden' }} />
                  : <span className="mi-icon mi-icon-ph">🧩</span>}
                <span className="mi-name">{vinfo && vinfo.pinned ? '📌' : ''}{m.displayName}</span>
                {canSwitch
                  ? <Select compact value={vinfo.pinned || '__latest__'} style={{ minWidth: 86, flexShrink: 0 }}
                      options={[{ value: '__latest__', label: t.latest }, ...vinfo.versions.map(v => ({ value: v, label: 'v' + v }))]}
                      onChange={v => pinVersion(m.name, v)} />
                  : (m.version && <span className="mi-ver">v{m.version}</span>)}
              </div>
            )
          })}
        </div>
      </>)}

      {/* Steam Key */}
      <div className="section-title">{t.steamKeyTitle}</div>
      {hasSteamKey
        ? <div className="row"><span className="badge on">{t.keyConfigured}</span><span className="meta">{t.keyUsable}</span></div>
        : <div className="meta" style={{ marginBottom: 4 }}>{t.noKeyHintPre}<a href="https://steamcommunity.com/dev/apikey" target="_blank" rel="noreferrer">steamcommunity.com/dev/apikey</a>{t.noKeyHintPost}</div>}
      <div className="row" style={{ marginTop: 6 }}>
        <input placeholder={t.keyPlaceholder} value={keyInput} onChange={e => setKeyInput(e.target.value)} style={{ maxWidth: 380 }} />
        <button className="btn" disabled={!keyInput.trim()} onClick={saveKey}>{t.saveKey}</button>
      </div>

      {/* 搜索 */}
      <div className="section-title">{t.searchTitle}</div>
      <input placeholder={hasSteamKey ? t.searchPlaceholder : t.searchPlaceholderNoKey} disabled={!hasSteamKey}
        value={query} onChange={e => setQuery(e.target.value)} style={{ maxWidth: 360 }} />
      {searchErr && <div className="err">{searchErr}</div>}
      <div className="ws-grid">
        {results.map(it => (
          <div className="ws-card" key={it.id}>
            <img className="ws-img" src={it.preview} alt="" onError={e => { (e.target as HTMLImageElement).style.visibility = 'hidden' }} />
            <div className="ws-body">
              <div className="ws-title" title={it.title}>{it.title}</div>
              <div className="ws-desc">{it.desc}</div>
              <div className="ws-meta">👥 {it.subs.toLocaleString()}{it.updated ? ' · ' + new Date(it.updated * 1000).toLocaleDateString() : ''}</div>
            </div>
            {subIds.has(it.id)
              ? <span className="badge on" style={{ whiteSpace: 'nowrap' }}>{t.subscribedBadge}</span>
              : <button className="btn" onClick={() => download(it.id, it.title)}>{t.download}</button>}
          </div>
        ))}
      </div>
      {searching && <div className="meta">{t.searchingText}</div>}
      {cursor && !searching && <button className="btn ghost" style={{ marginTop: 8 }} onClick={() => doSearch(cursor, true)}>{t.loadMore}</button>}

      {/* 粘贴链接 */}
      <div className="section-title">{t.pasteTitle}</div>
      <div className="row">
        <input placeholder={t.pastePlaceholder} value={paste} onChange={e => setPaste(e.target.value)} style={{ maxWidth: 420 }} />
        <button className="btn" disabled={!paste.trim()} onClick={pasteDownload}>{t.download}</button>
      </div>

      {/* 上传 */}
      <div className="section-title">{t.uploadTitle}</div>
      <input type="file" multiple accept=".tmod" onChange={e => { if (e.target.files?.length) uploadTmod(e.target.files); e.target.value = '' }} />

      <div className="meta" style={{ marginTop: 12 }}>{msg}</div>

      {/* 任务: 右下角悬浮面板, 不用滚到底就能看到进度/速度 */}
      {tasks.length > 0 && (
        <div className="taskdock">
          <div className="taskdock-h">{t.tasksTitle(tasks.length)}
            <button className="btn ghost" style={{ padding: '2px 8px', fontSize: 11 }}
              onClick={() => setTasks(ts => ts.filter(x => !['done', 'failed', 'rolled-back'].includes(x.state)))}>{t.clearDone}</button>
          </div>
          {tasks.map(tk => {
            const prog = curProgress(tk)
            const active = tk.kind === 'update' && tk.items ? tk.items.find(i => i.step === 'downloading') : null
            const failed = tk.state === 'failed' || tk.state === 'rolled-back'
            return (
              <div className="tk" key={tk.taskId}>
                <div className="tk-row">
                  <span className="tk-label">{tk.label}{active ? t.activeMod(active.mod) : ''}</span>
                  <span className={'badge ' + (tk.state === 'done' ? 'on' : failed ? 'off' : '')}>{t.STATE[tk.state] || tk.state}</span>
                </div>
                {prog && prog.total > 0 && (<>
                  <div className="tk-bar"><div className="tk-fill" style={{ width: Math.min(100, prog.pct || 0) + '%' }} /></div>
                  <div className="tk-info">{(prog.pct || 0).toFixed(0)}% · {fmtMB(prog.done)}/{fmtMB(prog.total)}{tk._speed ? ' · ' + fmtMB(tk._speed) + '/s' : ''}</div>
                </>)}
                {!prog && !failed && tk.state !== 'done' && <div className="tk-bar indet"><div className="tk-fill" /></div>}
                {tk.kind === 'update' && tk.items && <div className="tk-info">{t.succeeded(tk.items.filter(i => i.ok).length, tk.items.length)}</div>}
                {tk.installed && tk.installed.length > 0 && <div className="tk-info">{t.installedList(tk.installed)}</div>}
                {tk.unresolved && tk.unresolved.length > 0 && <div className="tk-info err">{t.unresolvedList(tk.unresolved)}</div>}
                {tk.error && <div className="tk-info err">{tk.error}</div>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
