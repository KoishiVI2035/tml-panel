import { useEffect, useRef, useState } from 'react'
import { getJSON, postJSON, csrfHeader } from '../api'
import Select from './Select'

interface WsItem { id: string; title: string; desc: string; preview: string; subs: number; updated: number }
interface UpdItem { mod: string; id: string; hasUpdate: boolean; localTime: number; remoteTime: number }
interface SubItem { id: string; name: string; displayName: string; version: string; preview: string }
interface Progress { pct: number; done: number; total: number; id?: string }
interface TaskItem { mod: string; step: string; ok: boolean | null; err: string | null; progress?: Progress | null }
interface Task { taskId: string; label: string; kind: 'download' | 'update'; state: string; error: string | null; mod?: string | null; installed?: string[]; unresolved?: string[]; items?: TaskItem[]; progress?: Progress | null; _speed?: number }

const STATE_LABEL: Record<string, string> = {
  queued: '排队中', downloading: '下载中…', installing: '安装中…', running: '处理中…',
  archiving: '归档中…', 'archiving-new': '归档中…', restarting: '重启中…', healthcheck: '健康检查…',
  'rolling-back': '回滚中…', 'rolled-back': '⚠️ 已回滚', done: '✅ 完成', failed: '❌ 失败',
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
      setMsg('已切换「' + mod + '」版本，重启 tmod 后生效')
    } catch (e) { setMsg('切换失败: ' + (e as Error).message) }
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
    const t = setTimeout(() => doSearch('*', false), 400)
    return () => clearTimeout(t)
  }, [query, hasSteamKey]) // eslint-disable-line react-hooks/exhaustive-deps

  async function saveKey() {
    try { await postJSON('/api/settings/steamkey', { key: keyInput.trim() }); setKeyInput(''); setMsg('Key 已保存'); onChanged() }
    catch (e) { setMsg('保存失败: ' + (e as Error).message) }
  }

  // 轮询任务(下载/更新通用), 顺带按进度增量算下载速度; 容忍瞬时错误, 任务丢失或连续失败才停
  function poll(taskId: string) {
    let fails = 0
    const timer = setInterval(async () => {
      try {
        const t = await getJSON<Task>('/api/workshop/task/' + taskId)
        fails = 0
        const prog = curProgress(t)
        let speed = 0
        if (prog && prog.done) {
          const prev = speedRef.current[taskId], now = Date.now()
          if (prev && now > prev.time && prog.done >= prev.done) speed = (prog.done - prev.done) / ((now - prev.time) / 1000)
          speedRef.current[taskId] = { done: prog.done, time: now }
        }
        setTasks(list => list.map(x => (x.taskId === taskId ? { ...x, ...t, _speed: speed || x._speed } : x)))
        if (t.state === 'done' || t.state === 'failed' || t.state === 'rolled-back') { clearInterval(timer); delete speedRef.current[taskId]; if (t.state === 'done') loadSubscribed() }
      } catch (e) {
        if ((e as Error).message.includes('任务不存在') || ++fails >= 5) {
          clearInterval(timer); delete speedRef.current[taskId]
          setTasks(list => list.map(x => (x.taskId === taskId && !['done', 'failed', 'rolled-back'].includes(x.state) ? { ...x, state: 'failed', error: '与后台失去联系' } : x)))
        }
      }
    }, 2000)
  }
  // 下载(订阅): 后端会自动补前置
  async function download(id: string, label: string) {
    try {
      const r = await postJSON<{ taskId: string }>('/api/workshop/download', { id })
      setTasks(t => [{ taskId: r.taskId, label, kind: 'download', state: 'queued', error: null }, ...t])
      poll(r.taskId)
    } catch (e) { alert((e as Error).message) }
  }
  function pasteDownload() {
    const m = paste.match(/[?&]id=(\d+)/) || paste.match(/(\d{6,})/)
    if (!m) { alert('没识别到工坊ID，请粘贴工坊链接或纯数字ID'); return }
    download(m[1], '工坊 ' + m[1]); setPaste('')
  }
  async function uploadTmod(files: FileList) {
    const fd = new FormData(); Array.from(files).forEach(f => fd.append('file', f))
    setMsg('上传中…')
    try {
      const r = await fetch('/api/fs/upload?dir=' + encodeURIComponent(modsDir), { method: 'POST', headers: csrfHeader(), body: fd })
      if (!r.ok) throw new Error((await r.json().catch(() => ({} as { error?: string }))).error || '上传失败')
      setMsg('已上传到 Mods')
    } catch (e) { setMsg('上传失败: ' + (e as Error).message) }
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
    if (restart && !confirm('更新后会重启服务器(踢掉在线玩家)，并做健康检查，失败自动回滚。继续？')) return
    try {
      const r = await postJSON<{ taskId: string }>('/api/workshop/update', { ids, restart })
      setTasks(t => [{ taskId: r.taskId, label, kind: 'update', state: 'queued', error: null }, ...t])
      poll(r.taskId)
    } catch (e) { alert((e as Error).message) }
  }

  const upd = updates ? updates.filter(u => u.hasUpdate) : []

  // 补装 steamcmd(当初安装向导跳过了它): 提交任务并轮询, 完成后刷新
  async function installSteamcmd() {
    try {
      const r = await postJSON<{ taskId: string }>('/api/tmod/install-steamcmd', {})
      setTasks(t => [{ taskId: r.taskId, label: '安装 steamcmd', kind: 'download', state: 'queued', error: null }, ...t])
      poll(r.taskId)
    } catch (e) { alert((e as Error).message) }
  }

  return (
    <div>
      {steamcmdMissing && (
        <div className="depwarn" style={{ marginBottom: 10 }}>
          ⚠️ 未安装 steamcmd —— 工坊搜索/订阅下载不可用（仍可上传 .tmod 或粘贴链接手动装）。
          <button className="btn" style={{ marginLeft: 10 }} onClick={installSteamcmd}>补装 steamcmd</button>
        </div>
      )}
      {/* 检查更新 */}
      <div className="section-title">检查 / 更新 mod</div>
      <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
        <button className="btn" disabled={checking} onClick={checkUpdates}>{checking ? '检查中…' : '检查更新'}</button>
        <label className="switch"><input type="checkbox" checked={restart} onChange={e => setRestart(e.target.checked)} />更新后重启(健康检查+失败自动回滚)</label>
        {upd.length > 0 && <button className="btn yellow" onClick={() => doUpdate(upd.map(u => u.id), '更新全部(' + upd.length + ')')}>更新全部有新版（{upd.length}）</button>}
      </div>
      {updates && (upd.length === 0
        ? <div className="meta" style={{ marginTop: 6 }}>全部已是最新 ✅</div>
        : <div className="cfg-grid">{upd.map(u => (
            <div className="field" key={u.id}>
              <label>🆕 {u.mod}</label>
              <button className="btn ghost" onClick={() => doUpdate([u.id], '更新 ' + u.mod)}>更新这个</button>
            </div>))}</div>)}

      {/* 已订阅列表 */}
      <div className="section-title">已订阅的 mod（{subscribed.length}）
        <button className="btn ghost" style={{ marginLeft: 10, padding: '2px 10px', fontSize: 12 }} onClick={() => setShowSubs(s => !s)}>{showSubs ? '收起' : '展开'}</button>
      </div>
      {showSubs && (<>
        <input placeholder="筛选已订阅…" value={subFilter} onChange={e => setSubFilter(e.target.value)} style={{ maxWidth: 260, marginTop: 6 }} />
        <div className="meta" style={{ marginTop: 4 }}>有历史版本的 mod 右侧可切换版本（更新会自动归档旧版，重启后生效）。</div>
        <div className="mod-list">
          {subscribed.filter(m => (m.displayName + m.name).toLowerCase().includes(subFilter.toLowerCase())).map(m => {
            const vinfo = mv[m.name]
            const canSwitch = vinfo && (vinfo.versions.length > 1 || vinfo.pinned)
            return (
              <div className="mod-item" key={m.id} title={m.name + ' · 工坊ID ' + m.id} style={{ cursor: 'default' }}>
                {m.preview
                  ? <img className="mi-icon" src={m.preview} alt="" onError={e => { (e.target as HTMLImageElement).style.visibility = 'hidden' }} />
                  : <span className="mi-icon mi-icon-ph">🧩</span>}
                <span className="mi-name">{vinfo && vinfo.pinned ? '📌' : ''}{m.displayName}</span>
                {canSwitch
                  ? <Select compact value={vinfo.pinned || '__latest__'} style={{ minWidth: 86, flexShrink: 0 }}
                      options={[{ value: '__latest__', label: '最新' }, ...vinfo.versions.map(v => ({ value: v, label: 'v' + v }))]}
                      onChange={v => pinVersion(m.name, v)} />
                  : (m.version && <span className="mi-ver">v{m.version}</span>)}
              </div>
            )
          })}
        </div>
      </>)}

      {/* Steam Key */}
      <div className="section-title">Steam API Key（站内搜索 / 自动补前置需要）</div>
      {hasSteamKey
        ? <div className="row"><span className="badge on">✓ 已配置 Key</span><span className="meta">搜索与自动补前置可用</span></div>
        : <div className="meta" style={{ marginBottom: 4 }}>没 Key 也能粘链接订阅/上传(但不自动补前置)。开搜索请到 <a href="https://steamcommunity.com/dev/apikey" target="_blank" rel="noreferrer">steamcommunity.com/dev/apikey</a>（需墙外+账号消费过≥$5）申请。</div>}
      <div className="row" style={{ marginTop: 6 }}>
        <input placeholder="粘贴 32 位 Steam Web API Key" value={keyInput} onChange={e => setKeyInput(e.target.value)} style={{ maxWidth: 380 }} />
        <button className="btn" disabled={!keyInput.trim()} onClick={saveKey}>保存 Key</button>
      </div>

      {/* 搜索 */}
      <div className="section-title">搜索工坊 mod</div>
      <input placeholder={hasSteamKey ? '输入 mod 名搜索…' : '（先配置上面的 Key 才能搜索）'} disabled={!hasSteamKey}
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
              ? <span className="badge on" style={{ whiteSpace: 'nowrap' }}>✓ 已订阅</span>
              : <button className="btn" onClick={() => download(it.id, it.title)}>下载</button>}
          </div>
        ))}
      </div>
      {searching && <div className="meta">搜索中…</div>}
      {cursor && !searching && <button className="btn ghost" style={{ marginTop: 8 }} onClick={() => doSearch(cursor, true)}>加载更多</button>}

      {/* 粘贴链接 */}
      <div className="section-title">粘贴工坊链接 / ID 订阅（自动补前置）</div>
      <div className="row">
        <input placeholder="粘贴 steamcommunity 工坊链接 或 纯数字ID" value={paste} onChange={e => setPaste(e.target.value)} style={{ maxWidth: 420 }} />
        <button className="btn" disabled={!paste.trim()} onClick={pasteDownload}>下载</button>
      </div>

      {/* 上传 */}
      <div className="section-title">上传 .tmod 到 Mods</div>
      <input type="file" multiple accept=".tmod" onChange={e => { if (e.target.files?.length) uploadTmod(e.target.files); e.target.value = '' }} />

      <div className="meta" style={{ marginTop: 12 }}>{msg}</div>

      {/* 任务: 右下角悬浮面板, 不用滚到底就能看到进度/速度 */}
      {tasks.length > 0 && (
        <div className="taskdock">
          <div className="taskdock-h">任务（{tasks.length}）
            <button className="btn ghost" style={{ padding: '2px 8px', fontSize: 11 }}
              onClick={() => setTasks(ts => ts.filter(t => !['done', 'failed', 'rolled-back'].includes(t.state)))}>清除已完成</button>
          </div>
          {tasks.map(t => {
            const prog = curProgress(t)
            const active = t.kind === 'update' && t.items ? t.items.find(i => i.step === 'downloading') : null
            const failed = t.state === 'failed' || t.state === 'rolled-back'
            return (
              <div className="tk" key={t.taskId}>
                <div className="tk-row">
                  <span className="tk-label">{t.label}{active ? '：' + active.mod : ''}</span>
                  <span className={'badge ' + (t.state === 'done' ? 'on' : failed ? 'off' : '')}>{STATE_LABEL[t.state] || t.state}</span>
                </div>
                {prog && prog.total > 0 && (<>
                  <div className="tk-bar"><div className="tk-fill" style={{ width: Math.min(100, prog.pct || 0) + '%' }} /></div>
                  <div className="tk-info">{(prog.pct || 0).toFixed(0)}% · {fmtMB(prog.done)}/{fmtMB(prog.total)}{t._speed ? ' · ' + fmtMB(t._speed) + '/s' : ''}</div>
                </>)}
                {!prog && !failed && t.state !== 'done' && <div className="tk-bar indet"><div className="tk-fill" /></div>}
                {t.kind === 'update' && t.items && <div className="tk-info">{t.items.filter(i => i.ok).length}/{t.items.length} 成功</div>}
                {t.installed && t.installed.length > 0 && <div className="tk-info">已装：{t.installed.join('、')}</div>}
                {t.unresolved && t.unresolved.length > 0 && <div className="tk-info err">未补前置：{t.unresolved.join('、')}</div>}
                {t.error && <div className="tk-info err">{t.error}</div>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
