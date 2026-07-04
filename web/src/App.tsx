import { useEffect, useState } from 'react'
import { getJSON, postJSON, setCsrf } from './api'
import type { AppState } from './types'
import Login from './components/Login'
import Tmod from './components/Tmod'
import TmodConfig from './components/TmodConfig'
import Profiles from './components/Profiles'
import ModPresets from './components/ModPresets'
import AddMods from './components/AddMods'
import Files from './components/Files'
import InstallWizard from './components/InstallWizard'

// 单模块面板: tModLoader 各功能 + 文件管理, 一层扁平 tab
type Tab = 'tmod' | 'config' | 'profiles' | 'modpresets' | 'addmods' | 'files'

export default function App() {
  const [state, setState] = useState<AppState | null>(null)
  const [tab, setTab] = useState<Tab>('tmod')
  const [skipWizard, setSkipWizard] = useState(false) // 未安装时也允许跳过向导直接用面板

  // 拉取面板状态(是否需首次设密码 / 是否已登录 / 是否已装 tML), 并同步 CSRF token
  async function refresh() {
    const s = await getJSON<AppState>('/api/state')
    setCsrf(s.csrf)
    setState(s)
  }
  useEffect(() => { refresh() }, [])

  if (!state) return <div className="center"><div className="meta">加载中…</div></div>
  if (state.needSetup || !state.authed) return <Login needSetup={state.needSetup} onDone={refresh} />

  // 退出登录
  async function logout() { try { await postJSON('/api/logout') } catch { /* 忽略 */ } ; refresh() }

  const TABS: [Tab, string][] = [['tmod', '管理'], ['config', '配置'], ['profiles', '开服档案'], ['modpresets', '模组预设'], ['addmods', '添加模组'], ['files', '文件']]
  const showWizard = !state.tmlInstalled && !skipWizard

  return (
    <>
      <div className="top">
        <span className="brand">🌳 tML Panel</span>
        {!showWizard && (
          <div className="mods">
            {TABS.map(([k, label]) => (
              <button key={k} className={'modbtn' + (tab === k ? ' active' : '')} onClick={() => setTab(k)}>{label}</button>
            ))}
          </div>
        )}
        <div className="spacer" />
        {state.version && <span className="meta" style={{ marginRight: 10 }}>v{state.version}</span>}
        <button className="btn ghost" onClick={logout}>退出</button>
      </div>

      <div className="wrap">
        {showWizard
          ? <InstallWizard onInstalled={refresh} onSkip={() => setSkipWizard(true)} />
          : (<>
              {tab === 'tmod' && <Tmod service={state.service} />}
              {tab === 'config' && <TmodConfig onRestart={() => setTab('tmod')} />}
              {tab === 'profiles' && <Profiles onApplied={() => setTab('tmod')} />}
              {tab === 'modpresets' && <ModPresets onApplied={() => setTab('tmod')} />}
              {tab === 'addmods' && <AddMods hasSteamKey={!!state.hasSteamKey} onChanged={refresh} modsDir={state.tmodDir ? state.tmodDir + '/Mods' : '/opt/tmod/Mods'} steamcmdMissing={state.steamcmd === false} />}
              {tab === 'files' && <Files root={state.fsRoot || undefined} />}
            </>)}
      </div>
    </>
  )
}
