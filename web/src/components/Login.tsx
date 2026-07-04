import { useState } from 'react'
import { postJSON, setCsrf } from '../api'

// 登录 / 首次设置密码 两用
export default function Login({ needSetup, onDone }: { needSetup: boolean; onDone: () => void }) {
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [token, setToken] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  // 提交: 设置或登录, 成功后回调刷新
  async function submit() {
    setErr(''); setBusy(true)
    try {
      if (needSetup) {
        if (pw.length < 8) throw new Error('密码至少 8 位')
        if (pw !== pw2) throw new Error('两次密码不一致')
        const r = await postJSON<{ csrf: string }>('/api/setup', { password: pw, token: token.trim() })
        setCsrf(r.csrf)
      } else {
        const r = await postJSON<{ csrf: string }>('/api/login', { password: pw })
        setCsrf(r.csrf)
      }
      onDone()
    } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="center">
      <div className="card">
        <h1>{needSetup ? '首次设置管理员密码' : '登录'}</h1>
        <p>{needSetup ? '输入安装脚本打印的 setup token, 并设置登录密码(至少 8 位)' : '输入管理员密码'}</p>
        {needSetup && (
          <input
            placeholder="setup token(见安装脚本输出或面板日志)" value={token} autoFocus
            onChange={e => setToken(e.target.value)}
            style={{ marginBottom: 10 }}
          />
        )}
        <input
          type="password" placeholder="密码" value={pw} autoFocus={!needSetup}
          onChange={e => setPw(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !needSetup) submit() }}
        />
        {needSetup && (
          <input
            type="password" placeholder="再次输入密码" value={pw2} style={{ marginTop: 10 }}
            onChange={e => setPw2(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') submit() }}
          />
        )}
        <button className="btn" style={{ marginTop: 14, width: '100%' }} disabled={busy} onClick={submit}>
          {needSetup ? '设置并进入' : '登录'}
        </button>
        <div className="err">{err}</div>
      </div>
    </div>
  )
}
