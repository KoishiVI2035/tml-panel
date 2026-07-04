import { useEffect, useState } from 'react'
import { getJSON, postJSON } from '../api'

interface Profile { id: string; name: string; config: Record<string, string>; mods: string[] }

const DIFF_LABEL: Record<string, string> = { '0': '普通', '1': '专家', '2': '大师', '3': '旅途' }

// 开服档案: 每个档案 = 世界 + 服务器设置 + 模组列表; 可一键切换(应用)
export default function Profiles({ onApplied }: { onApplied: () => void }) {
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
    if (!confirm(`应用档案「${p.name}」？将切换到世界 ${(p.config.world || '').split('/').pop()}，并启用其 ${p.mods.length} 个模组。` + (restart ? '\n并立即重启服务器。' : '\n（重启后生效）'))) return
    setBusy(p.id); setMsg('')
    try {
      await postJSON('/api/profiles/apply', { id: p.id, restart })
      setMsg(restart ? `已应用「${p.name}」并重启` : `已应用「${p.name}」（重启 tmod 后生效）`)
      if (restart) onApplied()
    } catch (e) { setMsg('失败: ' + (e as Error).message) } finally { setBusy('') }
  }

  async function del(p: Profile) {
    if (!confirm(`删除档案「${p.name}」？（不影响服务器当前配置）`)) return
    try { await postJSON('/api/profiles/delete', { id: p.id }); load() } catch (e) { setMsg((e as Error).message) }
  }

  if (!list) return <div className="meta">{msg || '加载中…'}</div>

  return (
    <div>
      <div className="meta" style={{ marginBottom: 12 }}>
        每个档案打包了「世界 + 服务器设置 + 启用模组」。点「应用」即切换到该世界并套用其模组；想新建档案，去「tmod 配置」页配好后点「另存为开服档案」。
      </div>

      {list.length === 0 && <div className="drop">还没有档案。去「tmod 配置」页配置好世界与模组，点「另存为开服档案」即可创建。</div>}

      <div className="profile-grid">
        {list.map(p => {
          const world = (p.config.world || '').split('/').pop() || '-'
          return (
            <div className="profile-card" key={p.id}>
              <div className="pc-head">
                <b>{p.name}</b>
                <button className="pc-del" title="删除档案" onClick={() => del(p)}>✕</button>
              </div>
              <div className="pc-meta">
                <span>🌍 {world}</span>
                <span>🎚 {DIFF_LABEL[p.config.difficulty] || p.config.difficulty || '-'}</span>
                <span>🧩 {p.mods.length} 模组</span>
                {p.config.maxplayers && <span>👥 {p.config.maxplayers}</span>}
              </div>
              <div className="row" style={{ marginTop: 10 }}>
                <button className="btn" disabled={!!busy} onClick={() => apply(p, false)}>应用</button>
                <button className="btn yellow" disabled={!!busy} onClick={() => apply(p, true)}>应用并重启</button>
              </div>
            </div>
          )
        })}
      </div>

      <div className="meta" style={{ marginTop: 14 }}>{msg}</div>
    </div>
  )
}
