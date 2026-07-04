import { useEffect, useState } from 'react'
import { getJSON, postJSON } from '../api'
import Select from './Select'

interface SetupStatus {
  tmlInstalled: boolean; unitExists: boolean; configExists: boolean; steamcmd: boolean
  tmodDir: string; service: string; region: string; problems: string[]
}
interface Step { key: string; label: string; state: 'pending' | 'running' | 'ok' | 'fail' | 'skip'; info: string }
interface Progress { pct: number; done: number; total: number }
interface InstallTask { state: string; error: string | null; warn: string | null; version: string | null; progress?: Progress | null; steps: Step[] }

const STEP_ICON: Record<string, string> = { pending: '○', running: '⏳', ok: '✅', fail: '❌', skip: '⤵️' }
// 字节 -> MB 文本
function fmtMB(b: number) { return (b / 1048576).toFixed(b < 10485760 ? 1 : 0) + ' MB' }

// 安装向导: 检测环境 → 填世界/端口等参数 → 一键安装 tModLoader 服务端(下载/配置/注册 systemd/首启)
export default function InstallWizard({ onInstalled, onSkip }: { onInstalled: () => void; onSkip: () => void }) {
  const [st, setSt] = useState<SetupStatus | null>(null)
  const [worldname, setWorldname] = useState('World')
  const [size, setSize] = useState('2')
  const [difficulty, setDifficulty] = useState('0')
  const [port, setPort] = useState('7777')
  const [maxplayers, setMaxplayers] = useState('8')
  const [motd, setMotd] = useState('')
  const [password, setPassword] = useState('')
  const [withSteamcmd, setWithSteamcmd] = useState(true)
  const [startAfter, setStartAfter] = useState(true)
  const [task, setTask] = useState<InstallTask | null>(null)
  const [err, setErr] = useState('')

  // 加载环境检测结果
  async function load() { try { setSt(await getJSON<SetupStatus>('/api/tmod/setup-status')) } catch (e) { setErr((e as Error).message) } }
  useEffect(() => { load() }, [])

  // 轮询安装任务(复用通用任务轮询接口); 容忍瞬时网络错误, 任务丢失(404)或连续失败才停止
  function poll(taskId: string) {
    let fails = 0
    const timer = setInterval(async () => {
      try {
        const t = await getJSON<InstallTask>('/api/workshop/task/' + taskId)
        fails = 0; setTask(t)
        if (t.state === 'done' || t.state === 'failed') clearInterval(timer)
      } catch (e) {
        if ((e as Error).message.includes('任务不存在') || ++fails >= 5) {
          clearInterval(timer)
          setTask(prev => prev ? { ...prev, state: 'failed', error: '与后台失去联系(面板可能重启)，请刷新页面并到"管理"页看实时日志确认结果' } : prev)
        }
      }
    }, 2000)
  }

  // 提交安装
  async function install() {
    setErr('')
    try {
      const r = await postJSON<{ taskId: string }>('/api/tmod/install', {
        worldname: worldname.trim(), size, difficulty,
        port: parseInt(port, 10) || 7777, maxplayers: parseInt(maxplayers, 10) || 8,
        motd, password, steamcmd: withSteamcmd, start: startAfter,
      })
      setTask({ state: 'queued', error: null, warn: null, version: null, steps: [] })
      poll(r.taskId)
    } catch (e) { setErr((e as Error).message) }
  }

  const running = !!task && task.state !== 'done' && task.state !== 'failed'
  const blocked = !!st && st.problems.length > 0

  return (
    <div style={{ maxWidth: 640, margin: '0 auto' }}>
      <div className="section-title">🌳 安装 tModLoader 服务端</div>
      <div className="meta">还没检测到 tModLoader（{st?.tmodDir || '/opt/tmod'}）。填好下面的参数，一键完成：下载本体 → 生成配置 → 注册 systemd 服务 → 首次启动（自动装 .NET 并生成世界）。</div>

      {/* 环境检查结果 */}
      {st && st.problems.length > 0 && (
        <div className="err" style={{ marginTop: 8 }}>
          环境检查未通过：{st.problems.join('；')}
        </div>
      )}
      {err && <div className="err" style={{ marginTop: 8 }}>{err}</div>}

      {/* 参数表单 */}
      {!task && (<>
        <div className="cfg-grid" style={{ marginTop: 10 }}>
          <div className="field"><label>世界名（仅限英文字母/数字/空格/_-，不存在则首启自动生成）</label>
            <input value={worldname} onChange={e => setWorldname(e.target.value.replace(/[^A-Za-z0-9_\- ]/g, ''))} maxLength={40} /></div>
          <div className="field"><label>世界大小</label>
            <Select value={size} options={[{ value: '1', label: '小' }, { value: '2', label: '中' }, { value: '3', label: '大' }]} onChange={setSize} /></div>
          <div className="field"><label>难度</label>
            <Select value={difficulty} options={[{ value: '0', label: '经典' }, { value: '1', label: '专家' }, { value: '2', label: '大师' }, { value: '3', label: '旅行' }]} onChange={setDifficulty} /></div>
          <div className="field"><label>游戏端口（记得在防火墙/安全组放行 TCP）</label>
            <input value={port} onChange={e => setPort(e.target.value.replace(/[^0-9]/g, ''))} /></div>
          <div className="field"><label>最大玩家数</label>
            <input value={maxplayers} onChange={e => setMaxplayers(e.target.value.replace(/[^0-9]/g, ''))} /></div>
          <div className="field"><label>服务器密码（留空=无密码）</label>
            <input value={password} onChange={e => setPassword(e.target.value)} maxLength={100} /></div>
          <div className="field"><label>MOTD 欢迎语（可选）</label>
            <input value={motd} onChange={e => setMotd(e.target.value)} maxLength={200} /></div>
        </div>
        <div className="row" style={{ marginTop: 10, flexWrap: 'wrap', gap: 10 }}>
          <label className="switch"><input type="checkbox" checked={withSteamcmd} disabled={!!st?.steamcmd} onChange={e => setWithSteamcmd(e.target.checked)} />
            安装 steamcmd{st?.steamcmd ? '（已装）' : '（工坊模组下载需要）'}</label>
          <label className="switch"><input type="checkbox" checked={startAfter} onChange={e => setStartAfter(e.target.checked)} />
            安装完成后立即启动</label>
        </div>
        <div className="row" style={{ marginTop: 14 }}>
          <button className="btn green" disabled={blocked || !worldname.trim()} onClick={install}>🚀 一键安装</button>
          <button className="btn ghost" onClick={onSkip}>已有现成服务器？跳过向导</button>
        </div>
        <div className="meta" style={{ marginTop: 8 }}>首次启动会自动下载 .NET 运行时并生成世界，可能需要几分钟到十几分钟，请耐心等待。</div>
      </>)}

      {/* 安装进度 */}
      {task && (
        <div className="tk" style={{ marginTop: 12 }}>
          <div className="tk-row">
            <span className="tk-label">安装 tModLoader{task.version ? ' ' + task.version : ''}</span>
            <span className={'badge ' + (task.state === 'done' ? 'on' : task.state === 'failed' ? 'off' : '')}>
              {task.state === 'done' ? '✅ 完成' : task.state === 'failed' ? '❌ 失败' : '进行中…'}</span>
          </div>
          {(task.steps || []).map(s => (
            <div className="tk-info" key={s.key}>
              {STEP_ICON[s.state] || '○'} {s.label}{s.info ? ' — ' + s.info : ''}
            </div>
          ))}
          {task.progress && task.progress.total > 0 && (<>
            <div className="tk-bar"><div className="tk-fill" style={{ width: Math.min(100, task.progress.pct || 0) + '%' }} /></div>
            <div className="tk-info">{(task.progress.pct || 0).toFixed(0)}% · {fmtMB(task.progress.done)}/{fmtMB(task.progress.total)}</div>
          </>)}
          {task.warn && <div className="tk-info" style={{ color: '#d9a406' }}>⚠️ {task.warn}</div>}
          {task.error && <div className="tk-info err">{task.error}</div>}
          {task.state === 'done' && (
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn green" onClick={onInstalled}>进入面板</button>
            </div>
          )}
          {task.state === 'failed' && (
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" onClick={() => { setTask(null); load() }}>返回重试</button>
            </div>
          )}
          {running && <div className="meta" style={{ marginTop: 6 }}>安装进行中，请不要关闭页面（关了也没事，任务在后台继续，重新打开可在日志里看进度）。</div>}
        </div>
      )}
    </div>
  )
}
