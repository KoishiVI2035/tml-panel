import { useEffect, useState } from 'react'
import { getJSON, postJSON } from '../api'
import { useLang } from '../i18n'
import Select from './Select'

interface ModInfo { name: string; displayName: string; version: string; deps?: string[] }
interface Mods { available: ModInfo[]; enabled: string[] }
interface ModPreset { id: string; name: string; mods: string[] }
interface Worlds { dir: string; worlds: string[] }
interface Status { active: string }

// 就近双语词表: 显示文案 + 下拉/字段元数据(对象 key 均为后端字段名/状态码, 两种语言保持一致, 只翻译展示文案)
const M = {
  zh: {
    // 下拉型字段元数据
    SELECTS: {
      autocreate: { label: '自动建图(仅当世界文件不存在时新建)', opts: [['0', '不自动'], ['1', '小世界'], ['2', '中世界'], ['3', '大世界']] },
      difficulty: { label: '难度', opts: [['0', '普通(经典)'], ['1', '专家'], ['2', '大师'], ['3', '旅途']] },
      worldevil: { label: '世界邪恶类型(仅新建世界时生效)', opts: [['random', '随机'], ['corrupt', '腐化'], ['crimson', '猩红']], def: 'random' },
      language: { label: '语言', opts: [['zh-Hans', '简体中文'], ['en-US', 'English']] },
    } as Record<string, { label: string; opts: [string, string][]; def?: string }>,
    TEXTS: [['worldname', '世界名'], ['seed', '世界种子(可选)'], ['password', '加服密码'], ['motd', '欢迎语 motd']] as [string, string][],
    NUMS: [['maxplayers', '最大人数'], ['port', '端口'], ['npcstream', 'NPC流 npcstream'], ['priority', '优先级 priority']] as [string, string][],
    TOGGLES: [['secure', '防作弊 secure']] as [string, string][],
    DIFF_LABEL: { '0': '普通', '1': '专家', '2': '大师', '3': '旅途' } as Record<string, string>,
    newWorldNameFirst: '请先填写新世界的文件名',
    saving: '保存中…',
    savedRestarted: '已保存并重启服务器',
    savedPending: '已保存（重启 tmod 后生效）',
    fail: (m: string) => '失败: ' + m,
    profileNamePrompt: '档案名称（如：灾厄世界）：',
    savingProfile: '保存档案中…',
    savedProfile: (name: string) => '已另存为开服档案「' + name + '」，可在「开服档案」页一键切换',
    saveProfileFail: (m: string) => '保存档案失败: ' + m,
    presetLoaded: (name: string) => '已加载模组预设「' + name + '」，记得点保存生效',
    presetNamePrompt: '模组预设名称（如：灾厄全家桶）：',
    presetSaved: (name: string) => '已保存模组预设「' + name + '」',
    presetSaveFail: (m: string) => '保存预设失败: ' + m,
    presetDeleteConfirm: (name: string) => `删除模组预设「${name}」？`,
    loading: '加载中…',
    notSet: '(未设置)',
    running: '● 运行中',
    stopped: '○ 已停止',
    statusLabel: '当前状态',
    worldFile: '世界文件',
    worldName: '世界名',
    difficultyLabel: '难度',
    maxPlayers: '最大人数',
    portLabel: '端口',
    none: '(无)',
    passwordLabel: '加服密码',
    on: '开',
    off: '关',
    antiCheat: '防作弊',
    enabledMods: '启用模组',
    sectionWorld: '世界与服务器设置',
    worldChoose: '世界（二选一）',
    useExisting: '用已有世界',
    createNew: '新建世界',
    pickExistingWorld: '请选择已有世界',
    newWorldPlaceholder: '新世界文件名(不含 .wld)，如 summer',
    newWorldHint: '将按下方「自动建图 / 难度 / 世界邪恶类型」在首次启动时生成（文件名要和现有的不同）',
    existingWorldHint: '从下面已有的存档里选一个加载',
    switchOn: '开启',
    switchOff: '关闭',
    sectionAdvanced: '高级（其它自定义项，原样保留）',
    modManage: (a: number, b: number) => `模组管理（${a}/${b} 启用）`,
    searchMod: '搜索模组…',
    selectAll: '全选',
    selectNone: '全不选',
    modPresetLabel: '｜模组预设：',
    pickPreset: '选择预设加载…',
    presetOpt: (name: string, count: number) => name + '（' + count + '）',
    savePresetBtn: '存为预设',
    deletePresetBtn: '删除预设',
    depMissing: '⚠️ 前置缺失：',
    depQuoteL: '「',
    depQuoteR: '」需要 ',
    depDisabled: '(未启用)',
    depNotInstalled: '(未安装!)',
    depSep: '；',
    fixDeps: (n: number) => `一键补齐前置（勾上 ${n} 个）`,
    saveBtn: '保存',
    saveRestartBtn: '保存并重启服务器',
    saveAsProfileBtn: '另存为开服档案',
  },
  en: {
    // 下拉型字段元数据(key 为后端字段名/状态码, 仅翻译展示文案)
    SELECTS: {
      autocreate: { label: 'Auto-create world (only when the world file does not exist)', opts: [['0', 'Off'], ['1', 'Small'], ['2', 'Medium'], ['3', 'Large']] },
      difficulty: { label: 'Difficulty', opts: [['0', 'Normal (Classic)'], ['1', 'Expert'], ['2', 'Master'], ['3', 'Journey']] },
      worldevil: { label: 'World evil type (applies only when creating a new world)', opts: [['random', 'Random'], ['corrupt', 'Corruption'], ['crimson', 'Crimson']], def: 'random' },
      language: { label: 'Language', opts: [['zh-Hans', '简体中文'], ['en-US', 'English']] },
    } as Record<string, { label: string; opts: [string, string][]; def?: string }>,
    TEXTS: [['worldname', 'World name'], ['seed', 'World seed (optional)'], ['password', 'Server password'], ['motd', 'Welcome message (motd)']] as [string, string][],
    NUMS: [['maxplayers', 'Max players'], ['port', 'Port'], ['npcstream', 'NPC stream (npcstream)'], ['priority', 'Priority']] as [string, string][],
    TOGGLES: [['secure', 'Anti-cheat (secure)']] as [string, string][],
    DIFF_LABEL: { '0': 'Normal', '1': 'Expert', '2': 'Master', '3': 'Journey' } as Record<string, string>,
    newWorldNameFirst: 'Please enter a filename for the new world first',
    saving: 'Saving…',
    savedRestarted: 'Saved and restarted the server',
    savedPending: 'Saved (takes effect after restarting tmod)',
    fail: (m: string) => 'Failed: ' + m,
    profileNamePrompt: 'Profile name (e.g. Calamity World):',
    savingProfile: 'Saving profile…',
    savedProfile: (name: string) => 'Saved as server profile "' + name + '". You can switch to it in one click on the Server Profiles page',
    saveProfileFail: (m: string) => 'Failed to save profile: ' + m,
    presetLoaded: (name: string) => 'Loaded mod preset "' + name + '". Remember to click Save to apply',
    presetNamePrompt: 'Mod preset name (e.g. Calamity Pack):',
    presetSaved: (name: string) => 'Saved mod preset "' + name + '"',
    presetSaveFail: (m: string) => 'Failed to save preset: ' + m,
    presetDeleteConfirm: (name: string) => `Delete mod preset "${name}"?`,
    loading: 'Loading…',
    notSet: '(not set)',
    running: '● Running',
    stopped: '○ Stopped',
    statusLabel: 'Status',
    worldFile: 'World File',
    worldName: 'World Name',
    difficultyLabel: 'Difficulty',
    maxPlayers: 'Max Players',
    portLabel: 'Port',
    none: '(none)',
    passwordLabel: 'Server Password',
    on: 'On',
    off: 'Off',
    antiCheat: 'Anti-Cheat',
    enabledMods: 'Enabled Mods',
    sectionWorld: 'World & Server Settings',
    worldChoose: 'World (choose one)',
    useExisting: 'Use Existing World',
    createNew: 'Create New World',
    pickExistingWorld: 'Select an existing world',
    newWorldPlaceholder: 'New world filename (without .wld), e.g. summer',
    newWorldHint: 'Will be generated on first launch using the "Auto-create / Difficulty / World evil type" settings below (the filename must differ from existing ones)',
    existingWorldHint: 'Pick one of the existing saves below to load',
    switchOn: 'Enabled',
    switchOff: 'Disabled',
    sectionAdvanced: 'Advanced (other custom entries, kept as-is)',
    modManage: (a: number, b: number) => `Mod Management (${a}/${b} enabled)`,
    searchMod: 'Search mods…',
    selectAll: 'Select All',
    selectNone: 'Deselect All',
    modPresetLabel: '｜Mod presets: ',
    pickPreset: 'Load a preset…',
    presetOpt: (name: string, count: number) => name + ' (' + count + ')',
    savePresetBtn: 'Save as Preset',
    deletePresetBtn: 'Delete Preset',
    depMissing: '⚠️ Missing dependencies: ',
    depQuoteL: '"',
    depQuoteR: '" needs ',
    depDisabled: '(not enabled)',
    depNotInstalled: '(not installed!)',
    depSep: '; ',
    fixDeps: (n: number) => `Auto-fix dependencies (check ${n})`,
    saveBtn: 'Save',
    saveRestartBtn: 'Save & Restart Server',
    saveAsProfileBtn: 'Save as Server Profile',
  },
}
const KNOWN = new Set<string>(['world', ...Object.keys(M.zh.SELECTS), ...M.zh.TEXTS.map(x => x[0]), ...M.zh.NUMS.map(x => x[0]), ...M.zh.TOGGLES.map(x => x[0])])

// tmod 可视化配置: 当前概览 + serverconfig 表单 + 模组开关(含预设) + 另存为档案
export default function TmodConfig({ onRestart }: { onRestart: () => void }) {
  const { lang } = useLang()
  const t = M[lang]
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
    if (worldMode === 'new' && !newWorld) { setMsg(t.newWorldNameFirst); return }
    setBusy(true); setMsg(t.saving)
    try {
      await postJSON('/api/tmod/config', { config: cfg })
      await postJSON('/api/tmod/mods', { enabled: enabledList() })
      if (restart) { await postJSON('/api/tmod/action', { action: 'restart' }); setMsg(t.savedRestarted); onRestart() }
      else setMsg(t.savedPending)
    } catch (e) { setMsg(t.fail((e as Error).message)) } finally { setBusy(false) }
  }

  // 把当前表单另存为开服档案
  async function saveAsProfile() {
    if (!cfg) return
    const name = prompt(t.profileNamePrompt); if (!name) return
    setBusy(true); setMsg(t.savingProfile)
    try {
      await postJSON('/api/profiles', { profile: { name, config: cfg, mods: enabledList() } })
      setMsg(t.savedProfile(name))
    } catch (e) { setMsg(t.saveProfileFail((e as Error).message)) } finally { setBusy(false) }
  }

  // 模组预设: 加载 / 保存 / 删除
  function applyPreset(id: string) {
    setPresetSel(id)
    const p = presets.find(x => x.id === id)
    if (p) { setEnabled(new Set(p.mods)); setMsg(t.presetLoaded(p.name)) }
  }
  async function savePreset() {
    const name = prompt(t.presetNamePrompt); if (!name) return
    try {
      const r = await postJSON<{ id: string }>('/api/modpresets', { preset: { name, mods: enabledList() } })
      const pr = await getJSON<{ presets: ModPreset[] }>('/api/modpresets'); setPresets(pr.presets); setPresetSel(r.id)
      setMsg(t.presetSaved(name))
    } catch (e) { setMsg(t.presetSaveFail((e as Error).message)) }
  }
  async function deletePreset() {
    const p = presets.find(x => x.id === presetSel); if (!p) return
    if (!confirm(t.presetDeleteConfirm(p.name))) return
    try { await postJSON('/api/modpresets/delete', { id: p.id }); setPresets(presets.filter(x => x.id !== p.id)); setPresetSel('') } catch (e) { setMsg((e as Error).message) }
  }

  if (!cfg) return <div className="meta">{msg || t.loading}</div>

  const curWorld = (cfg.world || '').split('/').pop() || t.notSet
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
        <div className="ov"><b className={'badge ' + (status === 'active' ? 'on' : 'off')}>{status === 'active' ? t.running : t.stopped}</b><span>{t.statusLabel}</span></div>
        <div className="ov"><b>{curWorld}</b><span>{t.worldFile}</span></div>
        <div className="ov"><b>{cfg.worldname || '-'}</b><span>{t.worldName}</span></div>
        <div className="ov"><b>{t.DIFF_LABEL[cfg.difficulty] || cfg.difficulty || '-'}</b><span>{t.difficultyLabel}</span></div>
        <div className="ov"><b>{cfg.maxplayers || '-'}</b><span>{t.maxPlayers}</span></div>
        <div className="ov"><b>{cfg.port || '-'}</b><span>{t.portLabel}</span></div>
        <div className="ov"><b>{cfg.password || t.none}</b><span>{t.passwordLabel}</span></div>
        <div className="ov"><b>{cfg.secure === '1' ? t.on : t.off}</b><span>{t.antiCheat}</span></div>
        <div className="ov"><b>{enabled.size}/{mods.available.length}</b><span>{t.enabledMods}</span></div>
      </div>

      {/* 世界与服务器设置 */}
      <div className="section-title">{t.sectionWorld}</div>
      {/* 世界: 用已有 / 新建 二选一 */}
      <div className="worldpick">
        <label>{t.worldChoose}</label>
        <div className="seg">
          <button type="button" className={'segbtn' + (worldMode === 'existing' ? ' on' : '')} onClick={() => switchWorldMode('existing')}>{t.useExisting}</button>
          <button type="button" className={'segbtn' + (worldMode === 'new' ? ' on' : '')} onClick={() => switchWorldMode('new')}>{t.createNew}</button>
        </div>
        {worldMode === 'existing'
          ? <Select value={worlds.worlds.includes(curWorld) ? curWorld : ''} placeholder={t.pickExistingWorld}
              options={worlds.worlds.map(w => ({ value: w, label: w }))}
              onChange={v => setField('world', worlds.dir + '/' + v)} />
          : <input placeholder={t.newWorldPlaceholder} value={newWorld}
              onChange={e => { const v = e.target.value.replace(/[^A-Za-z0-9_\-]/g, ''); setNewWorld(v); setField('world', v ? worlds.dir + '/' + v + '.wld' : '') }} />}
        <span className="meta">{worldMode === 'new' ? t.newWorldHint : t.existingWorldHint}</span>
      </div>
      <div className="cfg-grid">
        {t.TEXTS.map(([k, label]) => (
          <div className="field" key={k}><label>{label}</label><input value={cfg[k] || ''} onChange={e => setField(k, e.target.value)} /></div>
        ))}
        {Object.entries(t.SELECTS).map(([k, m]) => {
          const val = (cfg[k] ?? '') || m.def || ''   // 未设置且有默认值时显示默认值
          const known = m.opts.some(o => o[0] === val)
          return (
            <div className="field" key={k}>
              <label>{m.label}</label>
              <Select value={val} onChange={v => setField(k, v)}
                options={[
                  ...(!known ? [{ value: val, label: val || t.notSet }] : []),
                  ...m.opts.map(([v, ol]) => ({ value: v, label: ol })),
                ]} />
            </div>
          )
        })}
        {t.NUMS.map(([k, label]) => (
          <div className="field" key={k}><label>{label}</label><input type="number" value={cfg[k] || ''} onChange={e => setField(k, e.target.value)} /></div>
        ))}
        {t.TOGGLES.map(([k, label]) => (
          <div className="field" key={k}>
            <label>{label}</label>
            <label className="switch"><input type="checkbox" checked={cfg[k] === '1'} onChange={e => setField(k, e.target.checked ? '1' : '0')} />{cfg[k] === '1' ? t.switchOn : t.switchOff}</label>
          </div>
        ))}
      </div>

      {extras.length > 0 && (
        <>
          <div className="section-title">{t.sectionAdvanced}</div>
          <div className="cfg-grid">
            {extras.map(k => (<div className="field" key={k}><label>{k}</label><input value={cfg[k]} onChange={e => setField(k, e.target.value)} /></div>))}
          </div>
        </>
      )}

      {/* 模组管理 */}
      <div className="section-title">{t.modManage(enabled.size, mods.available.length)}</div>
      <div className="row" style={{ margin: '6px 0', gap: 8, flexWrap: 'wrap' }}>
        <input placeholder={t.searchMod} value={filter} onChange={e => setFilter(e.target.value)} style={{ maxWidth: 200 }} />
        <button className="btn ghost" onClick={() => setEnabled(new Set(mods.available.map(m => m.name)))}>{t.selectAll}</button>
        <button className="btn ghost" onClick={() => setEnabled(new Set())}>{t.selectNone}</button>
        <span className="meta">{t.modPresetLabel}</span>
        <Select value={presetSel} placeholder={t.pickPreset} compact style={{ minWidth: 170 }}
          options={presets.map(p => ({ value: p.id, label: t.presetOpt(p.name, p.mods.length) }))}
          onChange={v => applyPreset(v)} />
        <button className="btn ghost" onClick={savePreset}>{t.savePresetBtn}</button>
        {presetSel && <button className="btn ghost" onClick={deletePreset}>{t.deletePresetBtn}</button>}
      </div>
      {depIssues.length > 0 && (
        <div className="depwarn">
          {t.depMissing}{depIssues.map((d, i) => <span key={i}>{t.depQuoteL}{d.mod}{t.depQuoteR}<b>{dn(d.dep)}</b>{d.installed ? t.depDisabled : t.depNotInstalled}{i < depIssues.length - 1 ? t.depSep : ''}</span>)}
          {fixableDeps.length > 0 && <button className="btn" style={{ marginLeft: 10 }} onClick={() => setEnabled(p => { const n = new Set(p); fixableDeps.forEach(d => n.add(d)); return n })}>{t.fixDeps(fixableDeps.length)}</button>}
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
        <button className="btn" disabled={busy} onClick={() => save(false)}>{t.saveBtn}</button>
        <button className="btn yellow" disabled={busy} onClick={() => save(true)}>{t.saveRestartBtn}</button>
        <button className="btn ghost" disabled={busy} onClick={saveAsProfile}>{t.saveAsProfileBtn}</button>
        <span className="meta">{msg}</span>
      </div>
    </div>
  )
}
