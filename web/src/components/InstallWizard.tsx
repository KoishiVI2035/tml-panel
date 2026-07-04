import { useEffect, useState } from 'react'
import { getJSON, postJSON } from '../api'
import Select from './Select'
import { useLang } from '../i18n'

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

// 就近双语词表: key 完全一致, 值分别为中文原文与地道英文
const M = {
  zh: {
    lostContact: '与后台失去联系(面板可能重启)，请刷新页面并到"管理"页看实时日志确认结果',
    title: '🌳 安装 tModLoader 服务端',
    notDetected: (dir: string) => `还没检测到 tModLoader（${dir}）。填好下面的参数，一键完成：下载本体 → 生成配置 → 注册 systemd 服务 → 首次启动（自动装 .NET 并生成世界）。`,
    envFailed: (probs: string[]) => `环境检查未通过：${probs.join('；')}`,
    worldName: '世界名（仅限英文字母/数字/空格/_-，不存在则首启自动生成）',
    worldSize: '世界大小',
    sizeSmall: '小', sizeMedium: '中', sizeLarge: '大',
    difficulty: '难度',
    diffClassic: '经典', diffExpert: '专家', diffMaster: '大师', diffJourney: '旅行',
    port: '游戏端口（记得在防火墙/安全组放行 TCP）',
    maxPlayers: '最大玩家数',
    serverPassword: '服务器密码（留空=无密码）',
    motd: 'MOTD 欢迎语（可选）',
    installSteamcmd: '安装 steamcmd',
    steamcmdInstalled: '（已装）',
    steamcmdNeeded: '（工坊模组下载需要）',
    startAfter: '安装完成后立即启动',
    installBtn: '🚀 一键安装',
    skipWizard: '已有现成服务器？跳过向导',
    firstStartHint: '首次启动会自动下载 .NET 运行时并生成世界，可能需要几分钟到十几分钟，请耐心等待。',
    installingTml: '安装 tModLoader',
    done: '✅ 完成', failed: '❌ 失败', inProgress: '进行中…',
    enterPanel: '进入面板',
    retry: '返回重试',
    runningHint: '安装进行中，请不要关闭页面（关了也没事，任务在后台继续，重新打开可在日志里看进度）。',
  },
  en: {
    lostContact: 'Lost connection to the backend (the panel may have restarted). Refresh the page and check the live log on the "Manage" tab to confirm the result.',
    title: '🌳 Install tModLoader Server',
    notDetected: (dir: string) => `No tModLoader detected (${dir}). Fill in the parameters below to finish in one click: download the server → generate config → register the systemd service → first launch (auto-installs .NET and generates the world).`,
    envFailed: (probs: string[]) => `Environment check failed: ${probs.join('; ')}`,
    worldName: 'World name (letters/digits/spaces/_- only; auto-generated on first launch if it does not exist)',
    worldSize: 'World size',
    sizeSmall: 'Small', sizeMedium: 'Medium', sizeLarge: 'Large',
    difficulty: 'Difficulty',
    diffClassic: 'Classic', diffExpert: 'Expert', diffMaster: 'Master', diffJourney: 'Journey',
    port: 'Game port (remember to open the TCP port in your firewall/security group)',
    maxPlayers: 'Max players',
    serverPassword: 'Server password (leave blank for none)',
    motd: 'MOTD welcome message (optional)',
    installSteamcmd: 'Install steamcmd',
    steamcmdInstalled: ' (already installed)',
    steamcmdNeeded: ' (required for Workshop mod downloads)',
    startAfter: 'Start immediately after installation',
    installBtn: '🚀 One-click install',
    skipWizard: 'Already have a server? Skip the wizard',
    firstStartHint: 'The first launch will automatically download the .NET runtime and generate the world; this can take several to a dozen-plus minutes, please be patient.',
    installingTml: 'Installing tModLoader',
    done: '✅ Done', failed: '❌ Failed', inProgress: 'In progress…',
    enterPanel: 'Enter panel',
    retry: 'Back / retry',
    runningHint: 'Installation in progress — please keep this page open (it is fine to close it; the task continues in the background, and you can watch progress in the log when you reopen).',
  },
}

// 安装向导: 检测环境 → 填世界/端口等参数 → 一键安装 tModLoader 服务端(下载/配置/注册 systemd/首启)
export default function InstallWizard({ onInstalled, onSkip }: { onInstalled: () => void; onSkip: () => void }) {
  const { lang } = useLang(); const t = M[lang]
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
          setTask(prev => prev ? { ...prev, state: 'failed', error: t.lostContact } : prev)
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
      <div className="section-title">{t.title}</div>
      <div className="meta">{t.notDetected(st?.tmodDir || '/opt/tmod')}</div>

      {/* 环境检查结果 */}
      {st && st.problems.length > 0 && (
        <div className="err" style={{ marginTop: 8 }}>
          {t.envFailed(st.problems)}
        </div>
      )}
      {err && <div className="err" style={{ marginTop: 8 }}>{err}</div>}

      {/* 参数表单 */}
      {!task && (<>
        <div className="cfg-grid" style={{ marginTop: 10 }}>
          <div className="field"><label>{t.worldName}</label>
            <input value={worldname} onChange={e => setWorldname(e.target.value.replace(/[^A-Za-z0-9_\- ]/g, ''))} maxLength={40} /></div>
          <div className="field"><label>{t.worldSize}</label>
            <Select value={size} options={[{ value: '1', label: t.sizeSmall }, { value: '2', label: t.sizeMedium }, { value: '3', label: t.sizeLarge }]} onChange={setSize} /></div>
          <div className="field"><label>{t.difficulty}</label>
            <Select value={difficulty} options={[{ value: '0', label: t.diffClassic }, { value: '1', label: t.diffExpert }, { value: '2', label: t.diffMaster }, { value: '3', label: t.diffJourney }]} onChange={setDifficulty} /></div>
          <div className="field"><label>{t.port}</label>
            <input value={port} onChange={e => setPort(e.target.value.replace(/[^0-9]/g, ''))} /></div>
          <div className="field"><label>{t.maxPlayers}</label>
            <input value={maxplayers} onChange={e => setMaxplayers(e.target.value.replace(/[^0-9]/g, ''))} /></div>
          <div className="field"><label>{t.serverPassword}</label>
            <input value={password} onChange={e => setPassword(e.target.value)} maxLength={100} /></div>
          <div className="field"><label>{t.motd}</label>
            <input value={motd} onChange={e => setMotd(e.target.value)} maxLength={200} /></div>
        </div>
        <div className="row" style={{ marginTop: 10, flexWrap: 'wrap', gap: 10 }}>
          <label className="switch"><input type="checkbox" checked={withSteamcmd} disabled={!!st?.steamcmd} onChange={e => setWithSteamcmd(e.target.checked)} />
            {t.installSteamcmd}{st?.steamcmd ? t.steamcmdInstalled : t.steamcmdNeeded}</label>
          <label className="switch"><input type="checkbox" checked={startAfter} onChange={e => setStartAfter(e.target.checked)} />
            {t.startAfter}</label>
        </div>
        <div className="row" style={{ marginTop: 14 }}>
          <button className="btn green" disabled={blocked || !worldname.trim()} onClick={install}>{t.installBtn}</button>
          <button className="btn ghost" onClick={onSkip}>{t.skipWizard}</button>
        </div>
        <div className="meta" style={{ marginTop: 8 }}>{t.firstStartHint}</div>
      </>)}

      {/* 安装进度 */}
      {task && (
        <div className="tk" style={{ marginTop: 12 }}>
          <div className="tk-row">
            <span className="tk-label">{t.installingTml}{task.version ? ' ' + task.version : ''}</span>
            <span className={'badge ' + (task.state === 'done' ? 'on' : task.state === 'failed' ? 'off' : '')}>
              {task.state === 'done' ? t.done : task.state === 'failed' ? t.failed : t.inProgress}</span>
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
              <button className="btn green" onClick={onInstalled}>{t.enterPanel}</button>
            </div>
          )}
          {task.state === 'failed' && (
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" onClick={() => { setTask(null); load() }}>{t.retry}</button>
            </div>
          )}
          {running && <div className="meta" style={{ marginTop: 6 }}>{t.runningHint}</div>}
        </div>
      )}
    </div>
  )
}
