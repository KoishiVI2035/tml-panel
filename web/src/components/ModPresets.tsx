import { useEffect, useState } from 'react'
import { getJSON, postJSON } from '../api'

interface ModInfo { name: string; displayName: string; version: string; deps?: string[] }
interface ModPreset { id: string; name: string; mods: string[] }

// 模组预设: 独立管理(新建/编辑/应用/删除); 预设 = 一组启用模组
export default function ModPresets({ onApplied }: { onApplied: () => void }) {
  const [presets, setPresets] = useState<ModPreset[]>([])
  const [mods, setMods] = useState<ModInfo[]>([])
  const [enabledNow, setEnabledNow] = useState<string[]>([])
  const [editing, setEditing] = useState<{ id?: string; name: string; mods: Set<string> } | null>(null)
  const [filter, setFilter] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState('')

  async function load() {
    const [pr, m] = await Promise.all([
      getJSON<{ presets: ModPreset[] }>('/api/modpresets'),
      getJSON<{ available: ModInfo[]; enabled: string[] }>('/api/tmod/mods'),
    ])
    setPresets(pr.presets); setMods(m.available); setEnabledNow(m.enabled)
  }
  useEffect(() => { load().catch(e => setMsg((e as Error).message)) }, [])

  // 应用预设: 把启用模组(enabled.json)设为该预设(可选重启)
  async function apply(p: ModPreset, restart: boolean) {
    if (!confirm(`应用模组预设「${p.name}」？将把启用模组设为这 ${p.mods.length} 个` + (restart ? '，并立即重启服务器。' : '（重启后生效）。'))) return
    setBusy(p.id); setMsg('')
    try {
      await postJSON('/api/tmod/mods', { enabled: p.mods })
      if (restart) { await postJSON('/api/tmod/action', { action: 'restart' }); onApplied() }
      setEnabledNow(p.mods)
      setMsg(restart ? `已应用「${p.name}」并重启` : `已应用「${p.name}」（重启后生效）`)
    } catch (e) { setMsg('失败: ' + (e as Error).message) } finally { setBusy('') }
  }
  async function del(p: ModPreset) {
    if (!confirm(`删除预设「${p.name}」？（不影响服务器当前启用）`)) return
    try { await postJSON('/api/modpresets/delete', { id: p.id }); load() } catch (e) { setMsg((e as Error).message) }
  }
  async function saveEditing() {
    if (!editing) return
    if (!editing.name.trim()) { setMsg('请填预设名称'); return }
    try {
      await postJSON('/api/modpresets', { preset: { id: editing.id, name: editing.name.trim(), mods: mods.map(m => m.name).filter(n => editing.mods.has(n)) } })
      setEditing(null); await load(); setMsg('已保存预设')
    } catch (e) { setMsg('保存失败: ' + (e as Error).message) }
  }

  // ---- 编辑/新建视图 ----
  if (editing) {
    const f = filter.toLowerCase()
    const shown = mods.filter(m => m.displayName.toLowerCase().includes(f) || m.name.toLowerCase().includes(f))
    // 前置检查: 已勾选 mod 的 deps 若没被勾上则提示(installed=是否已装可一键补)
    const availNames = new Set(mods.map(m => m.name))
    const dn = (n: string) => mods.find(m => m.name === n)?.displayName || n
    const depIssues = mods.filter(m => editing.mods.has(m.name)).flatMap(m => (m.deps || []).filter(d => !editing.mods.has(d)).map(d => ({ mod: m.displayName, dep: d, installed: availNames.has(d) })))
    const fixableDeps = [...new Set(depIssues.filter(d => d.installed).map(d => d.dep))]
    const toggle = (name: string) => setEditing(ed => {
      if (!ed) return ed
      const n = new Set(ed.mods); if (n.has(name)) n.delete(name); else n.add(name)
      return { ...ed, mods: n }
    })
    return (
      <div>
        <div className="row" style={{ marginBottom: 10, flexWrap: 'wrap' }}>
          <button className="btn ghost" onClick={() => setEditing(null)}>← 返回</button>
          <input placeholder="预设名称（如：灾厄全家桶）" value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} style={{ maxWidth: 280 }} />
          <span className="meta">已选 {editing.mods.size}/{mods.length}</span>
        </div>
        <div className="row" style={{ margin: '6px 0', flexWrap: 'wrap' }}>
          <input placeholder="搜索模组…" value={filter} onChange={e => setFilter(e.target.value)} style={{ maxWidth: 220 }} />
          <button className="btn ghost" onClick={() => setEditing({ ...editing, mods: new Set(mods.map(m => m.name)) })}>全选</button>
          <button className="btn ghost" onClick={() => setEditing({ ...editing, mods: new Set() })}>全不选</button>
          <button className="btn ghost" onClick={() => setEditing({ ...editing, mods: new Set(enabledNow) })}>用当前启用</button>
        </div>
        {depIssues.length > 0 && (
          <div className="depwarn">
            ⚠️ 前置缺失：{depIssues.map((d, i) => <span key={i}>「{d.mod}」需要 <b>{dn(d.dep)}</b>{d.installed ? '(未勾选)' : '(未安装!)'}{i < depIssues.length - 1 ? '；' : ''}</span>)}
            {fixableDeps.length > 0 && <button className="btn" style={{ marginLeft: 10 }} onClick={() => setEditing(ed => { if (!ed) return ed; const n = new Set(ed.mods); fixableDeps.forEach(d => n.add(d)); return { ...ed, mods: n } })}>一键勾选前置（{fixableDeps.length} 个）</button>}
          </div>
        )}
        <div className="mod-list">
          {shown.map(m => (
            <label className="mod-item" key={m.name} title={m.name}>
              <input type="checkbox" checked={editing.mods.has(m.name)} onChange={() => toggle(m.name)} />
              <span className="mi-name">{m.displayName}</span>{m.version && <span className="mi-ver">v{m.version}</span>}
            </label>
          ))}
        </div>
        <div className="row" style={{ marginTop: 16 }}>
          <button className="btn" onClick={saveEditing}>保存预设</button>
          <button className="btn ghost" onClick={() => setEditing(null)}>取消</button>
          <span className="meta">{msg}</span>
        </div>
      </div>
    )
  }

  // ---- 列表视图 ----
  return (
    <div>
      <div className="row" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        <button className="btn" onClick={() => setEditing({ name: '', mods: new Set() })}>+ 新建预设</button>
        <button className="btn ghost" onClick={() => setEditing({ name: '', mods: new Set(enabledNow) })}>从当前启用创建</button>
        <span className="meta">预设 = 一组启用的模组；点「应用」即把服务器启用模组设为该组。</span>
      </div>
      {presets.length === 0 && <div className="drop">还没有模组预设。点「+ 新建预设」勾选模组保存，或「从当前启用创建」。</div>}
      <div className="profile-grid">
        {presets.map(p => (
          <div className="profile-card" key={p.id}>
            <div className="pc-head"><b>{p.name}</b><button className="pc-del" title="删除" onClick={() => del(p)}>✕</button></div>
            <div className="pc-meta"><span>🧩 {p.mods.length} 模组</span></div>
            <div className="row" style={{ marginTop: 10, flexWrap: 'wrap' }}>
              <button className="btn" disabled={!!busy} onClick={() => apply(p, false)}>应用</button>
              <button className="btn yellow" disabled={!!busy} onClick={() => apply(p, true)}>应用并重启</button>
              <button className="btn ghost" onClick={() => setEditing({ id: p.id, name: p.name, mods: new Set(p.mods) })}>编辑</button>
              <button className="btn ghost" onClick={() => setEditing({ name: p.name + ' 副本', mods: new Set(p.mods) })}>复制为新预设</button>
            </div>
          </div>
        ))}
      </div>
      <div className="meta" style={{ marginTop: 12 }}>{msg}</div>
    </div>
  )
}
