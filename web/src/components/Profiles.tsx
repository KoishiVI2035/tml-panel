import { useEffect, useState } from 'react'
import { getJSON, postJSON } from '../api'
import { useLang } from '../i18n'

interface Profile { id: string; name: string; config: Record<string, string>; mods: string[] }

// 就近双语词表: zh 为中文原文, en 为地道英文; 两侧 key 完全一致
const M = {
  zh: {
    DIFF_LABEL: { '0': '普通', '1': '专家', '2': '大师', '3': '旅途' } as Record<string, string>,
    confirmApply: (name: string, world: string, mods: number, restart: boolean) =>
      `应用档案「${name}」？将切换到世界 ${world}，并启用其 ${mods} 个模组。` + (restart ? '\n并立即重启服务器。' : '\n（重启后生效）'),
    appliedRestart: (name: string) => `已应用「${name}」并重启`,
    applied: (name: string) => `已应用「${name}」（重启 tmod 后生效）`,
    failed: (m: string) => '失败: ' + m,
    confirmDelete: (name: string) => `删除档案「${name}」？（不影响服务器当前配置）`,
    loading: '加载中…',
    intro: '每个档案打包了「世界 + 服务器设置 + 启用模组」。点「应用」即切换到该世界并套用其模组；想新建档案，去「tmod 配置」页配好后点「另存为开服档案」。',
    empty: '还没有档案。去「tmod 配置」页配置好世界与模组，点「另存为开服档案」即可创建。',
    delTitle: '删除档案',
    modsUnit: (n: number) => `${n} 模组`,
    apply: '应用',
    applyRestart: '应用并重启',
  },
  en: {
    DIFF_LABEL: { '0': 'Classic', '1': 'Expert', '2': 'Master', '3': 'Journey' } as Record<string, string>,
    confirmApply: (name: string, world: string, mods: number, restart: boolean) =>
      `Apply profile "${name}"? This will switch to world ${world} and enable its ${mods} mod(s).` + (restart ? '\nThe server will be restarted immediately.' : '\n(Takes effect after restart.)'),
    appliedRestart: (name: string) => `Applied "${name}" and restarted`,
    applied: (name: string) => `Applied "${name}" (takes effect after restarting tmod)`,
    failed: (m: string) => 'Failed: ' + m,
    confirmDelete: (name: string) => `Delete profile "${name}"? (Does not affect the server's current config.)`,
    loading: 'Loading…',
    intro: 'Each profile bundles "world + server settings + enabled mods". Click "Apply" to switch to that world and apply its mods. To create a new profile, set things up on the "tmod Config" page and click "Save as Profile".',
    empty: 'No profiles yet. Set up your world and mods on the "tmod Config" page, then click "Save as Profile" to create one.',
    delTitle: 'Delete profile',
    modsUnit: (n: number) => `${n} mods`,
    apply: 'Apply',
    applyRestart: 'Apply & Restart',
  },
}

// 开服档案: 每个档案 = 世界 + 服务器设置 + 模组列表; 可一键切换(应用)
export default function Profiles({ onApplied }: { onApplied: () => void }) {
  const { lang } = useLang(); const t = M[lang]
  const [list, setList] = useState<Profile[] | null>(null)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState('')

  async function load() {
    try { setList((await getJSON<{ profiles: Profile[] }>('/api/profiles')).profiles) }
    catch (e) { setMsg((e as Error).message) }
  }
  useEffect(() => { load() }, [])

  // 应用档案: 写入 serverconfig + enabled.json(可选重启)
  async function apply(p: Profile, restart: boolean) {
    if (!confirm(t.confirmApply(p.name, (p.config.world || '').split('/').pop() || '', p.mods.length, restart))) return
    setBusy(p.id); setMsg('')
    try {
      await postJSON('/api/profiles/apply', { id: p.id, restart })
      setMsg(restart ? t.appliedRestart(p.name) : t.applied(p.name))
      if (restart) onApplied()
    } catch (e) { setMsg(t.failed((e as Error).message)) } finally { setBusy('') }
  }

  async function del(p: Profile) {
    if (!confirm(t.confirmDelete(p.name))) return
    try { await postJSON('/api/profiles/delete', { id: p.id }); load() } catch (e) { setMsg((e as Error).message) }
  }

  if (!list) return <div className="meta">{msg || t.loading}</div>

  return (
    <div>
      <div className="meta" style={{ marginBottom: 12 }}>
        {t.intro}
      </div>

      {list.length === 0 && <div className="drop">{t.empty}</div>}

      <div className="profile-grid">
        {list.map(p => {
          const world = (p.config.world || '').split('/').pop() || '-'
          return (
            <div className="profile-card" key={p.id}>
              <div className="pc-head">
                <b>{p.name}</b>
                <button className="pc-del" title={t.delTitle} onClick={() => del(p)}>✕</button>
              </div>
              <div className="pc-meta">
                <span>🌍 {world}</span>
                <span>🎚 {t.DIFF_LABEL[p.config.difficulty] || p.config.difficulty || '-'}</span>
                <span>🧩 {t.modsUnit(p.mods.length)}</span>
                {p.config.maxplayers && <span>👥 {p.config.maxplayers}</span>}
              </div>
              <div className="row" style={{ marginTop: 10 }}>
                <button className="btn" disabled={!!busy} onClick={() => apply(p, false)}>{t.apply}</button>
                <button className="btn yellow" disabled={!!busy} onClick={() => apply(p, true)}>{t.applyRestart}</button>
              </div>
            </div>
          )
        })}
      </div>

      <div className="meta" style={{ marginTop: 14 }}>{msg}</div>
    </div>
  )
}
