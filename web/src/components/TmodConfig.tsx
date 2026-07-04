import { useEffect, useState } from 'react'
import { getJSON, postJSON } from '../api'
import Select from './Select'

interface ModInfo { name: string; displayName: string; version: string; deps?: string[] }
interface Mods { available: ModInfo[]; enabled: string[] }
interface ModPreset { id: string; name: string; mods: string[] }
interface Worlds { dir: string; worlds: string[] }
interface Status { active: string }

// 下拉型字段元数据
const SELECTS: Record<string, { label: string; opts: [string, string][]; def?: string }> = {
  autocreate: { label: '自动建图(仅当世界文件不存在时新建)', opts: [['0', '不自动'], ['1', '小世界'], ['2', '中世界'], ['3', '大世界']] },
  difficulty: { label: '难度', opts: [['0', '普通(经典)'], ['1', '专家'], ['2', '大师'], ['3', '旅途']] },
  worldevil: { label: '世界邪恶类型(仅新建世界时生效)', opts: [['random', '随机'], ['corrupt', '腐化'], ['crimson', '猩红']], def: 'random' },
  language: { label: '语言', opts: [['zh-Hans', '简体中文'], ['en-US', 'English']] },
}
const TEXTS: [string, string][] = [['worldname', '世界名'], ['seed', '世界种子(可选)'], ['password', '加服密码'], ['motd', '欢迎语 motd']]
const NUMS: [string, string][] = [['maxplayers', '最大人数'], ['port', '端口'], ['npcstream', 'NPC流 npcstream'], ['priority', '优先级 priority']]
const TOGGLES: [string, string][] = [['secure', '防作弊 secure']]
const KNOWN = new Set<string>(['world', ...Object.keys(SELECTS), ...TEXTS.map(x => x[0]), ...NUMS.map(x => x[0]), ...TOGGLES.map(x => x[0])])
const DIFF_LABEL: Record<string, string> = { '0': '普通', '1': '专家', '2': '大师', '3': '旅途' }

// tmod 可视化配置: 当前概览 + serverconfig 表单 + 模组开关(含预设) + 另存为档案
export default function TmodConfig({ onRestart }: { onRestart: () => void }) {
  const [cfg, setCfg] = useState<Record<string, string> | null>(null)
  const [worlds, setWorlds] = useState<Worlds>({ dir: '/opt/tmod/Worlds', worlds: [] })
  const [mods, setMods] = useState<Mods>({ available: [], enabled: [] })
  const [enabled, setEnabled] = useState<Set<string>>(new Set())
  const [presets, setPresets] = useState<ModPreset[]>([])
  const [presetSel, setPresetSel] = useState('')
  const [status, setStatus] = useState('')
  const [newWorld, setNewWorld] = useState('')
  const [worldMode, setWorldMode] = useState<'existing' | 'new'>('existing') // 用已有世界 / 新建世界(二选一)
  const [filter, setFilter] = useState('')
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)

  async function loadAll() {
    const [c, w, m, s, pr] = await Promise.all([
      getJSON<{ config: Record<string, string> }>('/api/tmod/config'),
      getJSON<Worlds>('/api/tmod/worlds'),
      getJSON<Mods>('/api/tmod/mods'),
      getJSON<Status>('/api/tmod/status').catch(() => ({ active: '' } as Status)),
      getJSON<{ presets: ModPreset[] }>('/api/modpresets').catch(() => ({ presets: [] })),
    ])
    setCfg(c.config); setWorlds(w); setMods(m); setEnabled(new Set(m.enabled)); setStatus(s.active); setPresets(pr.presets)
  }
  useEffect(() => { loadAll().catch(e => setMsg((e as Error).message)) }, [])

  function setField(k: string, v: string) { setCfg(p => ({ ...(p || {}), [k]: v })) }
  // 切换"用已有世界 / 新建世界": 切到已有则清掉新建名并回选一个现有世界; 切到新建则把 world 指向新文件名
  function switchWorldMode(mode: 'existing' | 'new') {
    setWorldMode(mode)
    const cur = (cfg?.world || '').split('/').pop() || ''
    if (mode === 'existing') {
      setNewWorld('')
      if (!worlds.worlds.includes(cur) && worlds.worlds[0]) setField('world', worlds.dir + '/' + worlds.worlds[0])
    } else {
      setField('world', newWorld ? worlds.dir + '/' + newWorld + '.wld' : '')
    }
  }
  function toggle(name: string) { setEnabled(p => { const n = new Set(p); if (n.has(name)) n.delete(name); else n.add(name); return n }) }
  // 当前勾选的、且存在于可用模组中的内部名列表
  function enabledList() { return mods.available.map(m => m.name).filter(n => enabled.has(n)) }

  // 保存配置 + 模组(可选保存后重启)
  async function save(restart: boolean) {
    if (!cfg) return
    if (worldMode === 'new' && !newWorld) { setMsg('请先填写新世界的文件名'); return }
    setBusy(true); setMsg('保存中…')
    try {
      await postJSON('/api/tmod/config', { config: cfg })
      await postJSON('/api/tmod/mods', { enabled: enabledList() })
      if (restart) { await postJSON('/api/tmod/action', { action: 'restart' }); setMsg('已保存并重启服务器'); onRestart() }
      else setMsg('已保存（重启 tmod 后生效）')
    } catch (e) { setMsg('失败: ' + (e as Error).message) } finally { setBusy(false) }
  }

  // 把当前表单另存为开服档案
  async function saveAsProfile() {
    if (!cfg) return
    const name = prompt('档案名称（如：灾厄世界）：'); if (!name) return
    setBusy(true); setMsg('保存档案中…')
    try {
      await postJSON('/api/profiles', { profile: { name, config: cfg, mods: enabledList() } })
      setMsg('已另存为开服档案「' + name + '」，可在「开服档案」页一键切换')
    } catch (e) { setMsg('保存档案失败: ' + (e as Error).message) } finally { setBusy(false) }
  }

  // 模组预设: 加载 / 保存 / 删除
  function applyPreset(id: string) {
    setPresetSel(id)
    const p = presets.find(x => x.id === id)
    if (p) { setEnabled(new Set(p.mods)); setMsg('已加载模组预设「' + p.name + '」，记得点保存生效') }
  }
  async function savePreset() {
    const name = prompt('模组预设名称（如：灾厄全家桶）：'); if (!name) return
    try {
      const r = await postJSON<{ id: string }>('/api/modpresets', { preset: { name, mods: enabledList() } })
      const pr = await getJSON<{ presets: ModPreset[] }>('/api/modpresets'); setPresets(pr.presets); setPresetSel(r.id)
      setMsg('已保存模组预设「' + name + '」')
    } catch (e) { setMsg('保存预设失败: ' + (e as Error).message) }
  }
  async function deletePreset() {
    const p = presets.find(x => x.id === presetSel); if (!p) return
    if (!confirm(`删除模组预设「${p.name}」？`)) return
    try { await postJSON('/api/modpresets/delete', { id: p.id }); setPresets(presets.filter(x => x.id !== p.id)); setPresetSel('') } catch (e) { setMsg((e as Error).message) }
  }

  if (!cfg) return <div className="meta">{msg || '加载中…'}</div>

  const curWorld = (cfg.world || '').split('/').pop() || '(未设置)'
  const extras = Object.keys(cfg).filter(k => !KNOWN.has(k))
  const f = filter.toLowerCase()
  const shown = mods.available.filter(m => m.displayName.toLowerCase().includes(f) || m.name.toLowerCase().includes(f))
  // 前置检查: 已启用 mod 缺哪些硬前置
  const availNames = new Set(mods.available.map(m => m.name))
  const dn = (n: string) => { const x = mods.available.find(m => m.name === n); return x ? x.displayName : n }
  const depIssues = mods.available.filter(m => enabled.has(m.name)).flatMap(m => (m.deps || []).filter(d => !enabled.has(d)).map(d => ({ mod: m.displayName, dep: d, installed: availNames.has(d) })))
  const fixableDeps = [...new Set(depIssues.filter(d => d.installed).map(d => d.dep))]

  return (
    <div>
      {/* 当前配置概览 */}
      <div className="overview">
        <div className="ov"><b className={'badge ' + (status === 'active' ? 'on' : 'off')}>{status === 'active' ? '● 运行中' : '○ 已停止'}</b><span>当前状态</span></div>
        <div className="ov"><b>{curWorld}</b><span>世界文件</span></div>
        <div className="ov"><b>{cfg.worldname || '-'}</b><span>世界名</span></div>
        <div className="ov"><b>{DIFF_LABEL[cfg.difficulty] || cfg.difficulty || '-'}</b><span>难度</span></div>
        <div className="ov"><b>{cfg.maxplayers || '-'}</b><span>最大人数</span></div>
        <div className="ov"><b>{cfg.port || '-'}</b><span>端口</span></div>
        <div className="ov"><b>{cfg.password || '(无)'}</b><span>加服密码</span></div>
        <div className="ov"><b>{cfg.secure === '1' ? '开' : '关'}</b><span>防作弊</span></div>
        <div className="ov"><b>{enabled.size}/{mods.available.length}</b><span>启用模组</span></div>
      </div>

      {/* 世界与服务器设置 */}
      <div className="section-title">世界与服务器设置</div>
      {/* 世界: 用已有 / 新建 二选一 */}
      <div className="worldpick">
        <label>世界（二选一）</label>
        <div className="seg">
          <button type="button" className={'segbtn' + (worldMode === 'existing' ? ' on' : '')} onClick={() => switchWorldMode('existing')}>用已有世界</button>
          <button type="button" className={'segbtn' + (worldMode === 'new' ? ' on' : '')} onClick={() => switchWorldMode('new')}>新建世界</button>
        </div>
        {worldMode === 'existing'
          ? <Select value={worlds.worlds.includes(curWorld) ? curWorld : ''} placeholder="请选择已有世界"
              options={worlds.worlds.map(w => ({ value: w, label: w }))}
              onChange={v => setField('world', worlds.dir + '/' + v)} />
          : <input placeholder="新世界文件名(不含 .wld)，如 summer" value={newWorld}
              onChange={e => { const v = e.target.value.replace(/[^A-Za-z0-9_\-]/g, ''); setNewWorld(v); setField('world', v ? worlds.dir + '/' + v + '.wld' : '') }} />}
        <span className="meta">{worldMode === 'new'
          ? '将按下方「自动建图 / 难度 / 世界邪恶类型」在首次启动时生成（文件名要和现有的不同）'
          : '从下面已有的存档里选一个加载'}</span>
      </div>
      <div className="cfg-grid">
        {TEXTS.map(([k, label]) => (
          <div className="field" key={k}><label>{label}</label><input value={cfg[k] || ''} onChange={e => setField(k, e.target.value)} /></div>
        ))}
        {Object.entries(SELECTS).map(([k, m]) => {
          const val = (cfg[k] ?? '') || m.def || ''   // 未设置且有默认值时显示默认值
          const known = m.opts.some(o => o[0] === val)
          return (
            <div className="field" key={k}>
              <label>{m.label}</label>
              <Select value={val} onChange={v => setField(k, v)}
                options={[
                  ...(!known ? [{ value: val, label: val || '(未设置)' }] : []),
                  ...m.opts.map(([v, t]) => ({ value: v, label: t })),
                ]} />
            </div>
          )
        })}
        {NUMS.map(([k, label]) => (
          <div className="field" key={k}><label>{label}</label><input type="number" value={cfg[k] || ''} onChange={e => setField(k, e.target.value)} /></div>
        ))}
        {TOGGLES.map(([k, label]) => (
          <div className="field" key={k}>
            <label>{label}</label>
            <label className="switch"><input type="checkbox" checked={cfg[k] === '1'} onChange={e => setField(k, e.target.checked ? '1' : '0')} />{cfg[k] === '1' ? '开启' : '关闭'}</label>
          </div>
        ))}
      </div>

      {extras.length > 0 && (
        <>
          <div className="section-title">高级（其它自定义项，原样保留）</div>
          <div className="cfg-grid">
            {extras.map(k => (<div className="field" key={k}><label>{k}</label><input value={cfg[k]} onChange={e => setField(k, e.target.value)} /></div>))}
          </div>
        </>
      )}

      {/* 模组管理 */}
      <div className="section-title">模组管理（{enabled.size}/{mods.available.length} 启用）</div>
      <div className="row" style={{ margin: '6px 0', gap: 8, flexWrap: 'wrap' }}>
        <input placeholder="搜索模组…" value={filter} onChange={e => setFilter(e.target.value)} style={{ maxWidth: 200 }} />
        <button className="btn ghost" onClick={() => setEnabled(new Set(mods.available.map(m => m.name)))}>全选</button>
        <button className="btn ghost" onClick={() => setEnabled(new Set())}>全不选</button>
        <span className="meta">｜模组预设：</span>
        <Select value={presetSel} placeholder="选择预设加载…" compact style={{ minWidth: 170 }}
          options={presets.map(p => ({ value: p.id, label: p.name + '（' + p.mods.length + '）' }))}
          onChange={v => applyPreset(v)} />
        <button className="btn ghost" onClick={savePreset}>存为预设</button>
        {presetSel && <button className="btn ghost" onClick={deletePreset}>删除预设</button>}
      </div>
      {depIssues.length > 0 && (
        <div className="depwarn">
          ⚠️ 前置缺失：{depIssues.map((d, i) => <span key={i}>「{d.mod}」需要 <b>{dn(d.dep)}</b>{d.installed ? '(未启用)' : '(未安装!)'}{i < depIssues.length - 1 ? '；' : ''}</span>)}
          {fixableDeps.length > 0 && <button className="btn" style={{ marginLeft: 10 }} onClick={() => setEnabled(p => { const n = new Set(p); fixableDeps.forEach(d => n.add(d)); return n })}>一键补齐前置（勾上 {fixableDeps.length} 个）</button>}
        </div>
      )}
      <div className="mod-list">
        {shown.map(m => (
          <label className="mod-item" key={m.name} title={m.name + (m.version ? ' v' + m.version : '')}>
            <input type="checkbox" checked={enabled.has(m.name)} onChange={() => toggle(m.name)} />
            <span className="mi-name">{m.displayName}</span>
            {m.version && <span className="mi-ver">v{m.version}</span>}
          </label>
        ))}
      </div>

      {/* 保存 / 存档案 */}
      <div className="row" style={{ marginTop: 18 }}>
        <button className="btn" disabled={busy} onClick={() => save(false)}>保存</button>
        <button className="btn yellow" disabled={busy} onClick={() => save(true)}>保存并重启服务器</button>
        <button className="btn ghost" disabled={busy} onClick={saveAsProfile}>另存为开服档案</button>
        <span className="meta">{msg}</span>
      </div>
    </div>
  )
}
