import { useEffect, useState } from 'react'
import { getJSON, postJSON } from '../api'
import { useLang } from '../i18n'

interface ModInfo { name: string; displayName: string; version: string; deps?: string[] }
interface ModPreset { id: string; name: string; mods: string[] }

// 就近双语词表: 中文原文与英文翻译, key 完全一致
const M = {
  zh: {
    applyConfirm: (name: string, count: number, restart: boolean) => `应用模组预设「${name}」？将把启用模组设为这 ${count} 个` + (restart ? '，并立即重启服务器。' : '（重启后生效）。'),
    appliedRestart: (name: string) => `已应用「${name}」并重启`,
    appliedNoRestart: (name: string) => `已应用「${name}」（重启后生效）`,
    failPrefix: (m: string) => `失败: ${m}`,
    delConfirm: (name: string) => `删除预设「${name}」？（不影响服务器当前启用）`,
    needName: '请填预设名称',
    saved: '已保存预设',
    saveFailPrefix: (m: string) => `保存失败: ${m}`,
    back: '← 返回',
    namePlaceholder: '预设名称（如：灾厄全家桶）',
    selected: (a: number, b: number) => `已选 ${a}/${b}`,
    searchPlaceholder: '搜索模组…',
    selectAll: '全选',
    selectNone: '全不选',
    useCurrent: '用当前启用',
    depMissingTitle: '⚠️ 前置缺失：',
    depNeeds: (mod: string) => `「${mod}」需要 `,
    notChecked: '(未勾选)',
    notInstalled: '(未安装!)',
    depSep: '；',
    fixAll: (n: number) => `一键勾选前置（${n} 个）`,
    savePreset: '保存预设',
    cancel: '取消',
    newPreset: '+ 新建预设',
    fromCurrent: '从当前启用创建',
    listHint: '预设 = 一组启用的模组；点「应用」即把服务器启用模组设为该组。',
    empty: '还没有模组预设。点「+ 新建预设」勾选模组保存，或「从当前启用创建」。',
    deleteTitle: '删除',
    modCount: (n: number) => `🧩 ${n} 模组`,
    apply: '应用',
    applyRestart: '应用并重启',
    edit: '编辑',
    copyAsNew: '复制为新预设',
    copySuffix: (name: string) => `${name} 副本`,
  },
  en: {
    applyConfirm: (name: string, count: number, restart: boolean) => `Apply mod preset "${name}"? This will set the enabled mods to these ${count}` + (restart ? ' and restart the server now.' : ' (takes effect after restart).'),
    appliedRestart: (name: string) => `Applied "${name}" and restarted`,
    appliedNoRestart: (name: string) => `Applied "${name}" (takes effect after restart)`,
    failPrefix: (m: string) => `Failed: ${m}`,
    delConfirm: (name: string) => `Delete preset "${name}"? (does not affect the server's current enabled mods)`,
    needName: 'Please enter a preset name',
    saved: 'Preset saved',
    saveFailPrefix: (m: string) => `Save failed: ${m}`,
    back: '← Back',
    namePlaceholder: 'Preset name (e.g. Calamity full pack)',
    selected: (a: number, b: number) => `Selected ${a}/${b}`,
    searchPlaceholder: 'Search mods…',
    selectAll: 'Select all',
    selectNone: 'Deselect all',
    useCurrent: 'Use currently enabled',
    depMissingTitle: '⚠️ Missing dependencies: ',
    depNeeds: (mod: string) => `"${mod}" needs `,
    notChecked: '(not checked)',
    notInstalled: '(not installed!)',
    depSep: '; ',
    fixAll: (n: number) => `Auto-check dependencies (${n})`,
    savePreset: 'Save preset',
    cancel: 'Cancel',
    newPreset: '+ New preset',
    fromCurrent: 'Create from current',
    listHint: 'A preset is a set of enabled mods; click "Apply" to set the server\'s enabled mods to this set.',
    empty: 'No mod presets yet. Click "+ New preset" to pick mods and save, or "Create from current".',
    deleteTitle: 'Delete',
    modCount: (n: number) => `🧩 ${n} mods`,
    apply: 'Apply',
    applyRestart: 'Apply & restart',
    edit: 'Edit',
    copyAsNew: 'Duplicate',
    copySuffix: (name: string) => `${name} copy`,
  },
}

// 模组预设: 独立管理(新建/编辑/应用/删除); 预设 = 一组启用模组
export default function ModPresets({ onApplied }: { onApplied: () => void }) {
  const { lang } = useLang(); const t = M[lang]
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
    if (!confirm(t.applyConfirm(p.name, p.mods.length, restart))) return
    setBusy(p.id); setMsg('')
    try {
      await postJSON('/api/tmod/mods', { enabled: p.mods })
      if (restart) { await postJSON('/api/tmod/action', { action: 'restart' }); onApplied() }
      setEnabledNow(p.mods)
      setMsg(restart ? t.appliedRestart(p.name) : t.appliedNoRestart(p.name))
    } catch (e) { setMsg(t.failPrefix((e as Error).message)) } finally { setBusy('') }
  }
  async function del(p: ModPreset) {
    if (!confirm(t.delConfirm(p.name))) return
    try { await postJSON('/api/modpresets/delete', { id: p.id }); load() } catch (e) { setMsg((e as Error).message) }
  }
  async function saveEditing() {
    if (!editing) return
    if (!editing.name.trim()) { setMsg(t.needName); return }
    try {
      await postJSON('/api/modpresets', { preset: { id: editing.id, name: editing.name.trim(), mods: mods.map(m => m.name).filter(n => editing.mods.has(n)) } })
      setEditing(null); await load(); setMsg(t.saved)
    } catch (e) { setMsg(t.saveFailPrefix((e as Error).message)) }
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
          <button className="btn ghost" onClick={() => setEditing(null)}>{t.back}</button>
          <input placeholder={t.namePlaceholder} value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} style={{ maxWidth: 280 }} />
          <span className="meta">{t.selected(editing.mods.size, mods.length)}</span>
        </div>
        <div className="row" style={{ margin: '6px 0', flexWrap: 'wrap' }}>
          <input placeholder={t.searchPlaceholder} value={filter} onChange={e => setFilter(e.target.value)} style={{ maxWidth: 220 }} />
          <button className="btn ghost" onClick={() => setEditing({ ...editing, mods: new Set(mods.map(m => m.name)) })}>{t.selectAll}</button>
          <button className="btn ghost" onClick={() => setEditing({ ...editing, mods: new Set() })}>{t.selectNone}</button>
          <button className="btn ghost" onClick={() => setEditing({ ...editing, mods: new Set(enabledNow) })}>{t.useCurrent}</button>
        </div>
        {depIssues.length > 0 && (
          <div className="depwarn">
            {t.depMissingTitle}{depIssues.map((d, i) => <span key={i}>{t.depNeeds(d.mod)}<b>{dn(d.dep)}</b>{d.installed ? t.notChecked : t.notInstalled}{i < depIssues.length - 1 ? t.depSep : ''}</span>)}
            {fixableDeps.length > 0 && <button className="btn" style={{ marginLeft: 10 }} onClick={() => setEditing(ed => { if (!ed) return ed; const n = new Set(ed.mods); fixableDeps.forEach(d => n.add(d)); return { ...ed, mods: n } })}>{t.fixAll(fixableDeps.length)}</button>}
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
          <button className="btn" onClick={saveEditing}>{t.savePreset}</button>
          <button className="btn ghost" onClick={() => setEditing(null)}>{t.cancel}</button>
          <span className="meta">{msg}</span>
        </div>
      </div>
    )
  }

  // ---- 列表视图 ----
  return (
    <div>
      <div className="row" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
        <button className="btn" onClick={() => setEditing({ name: '', mods: new Set() })}>{t.newPreset}</button>
        <button className="btn ghost" onClick={() => setEditing({ name: '', mods: new Set(enabledNow) })}>{t.fromCurrent}</button>
        <span className="meta">{t.listHint}</span>
      </div>
      {presets.length === 0 && <div className="drop">{t.empty}</div>}
      <div className="profile-grid">
        {presets.map(p => (
          <div className="profile-card" key={p.id}>
            <div className="pc-head"><b>{p.name}</b><button className="pc-del" title={t.deleteTitle} onClick={() => del(p)}>✕</button></div>
            <div className="pc-meta"><span>{t.modCount(p.mods.length)}</span></div>
            <div className="row" style={{ marginTop: 10, flexWrap: 'wrap' }}>
              <button className="btn" disabled={!!busy} onClick={() => apply(p, false)}>{t.apply}</button>
              <button className="btn yellow" disabled={!!busy} onClick={() => apply(p, true)}>{t.applyRestart}</button>
              <button className="btn ghost" onClick={() => setEditing({ id: p.id, name: p.name, mods: new Set(p.mods) })}>{t.edit}</button>
              <button className="btn ghost" onClick={() => setEditing({ name: t.copySuffix(p.name), mods: new Set(p.mods) })}>{t.copyAsNew}</button>
            </div>
          </div>
        ))}
      </div>
      <div className="meta" style={{ marginTop: 12 }}>{msg}</div>
    </div>
  )
}
