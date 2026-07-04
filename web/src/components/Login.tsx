import { useState } from 'react'
import { postJSON, setCsrf } from '../api'
import { useLang } from '../i18n'

// 就近双语词表: 中英文案一一对应
const M = {
  zh: {
    pwTooShort: '密码至少 8 位',
    pwMismatch: '两次密码不一致',
    titleSetup: '首次设置管理员密码',
    titleLogin: '登录',
    descSetup: '输入安装脚本打印的 setup token, 并设置登录密码(至少 8 位)',
    descLogin: '输入管理员密码',
    tokenPlaceholder: 'setup token(见安装脚本输出或面板日志)',
    pwPlaceholder: '密码',
    pw2Placeholder: '再次输入密码',
    btnSetup: '设置并进入',
    btnLogin: '登录',
  },
  en: {
    pwTooShort: 'Password must be at least 8 characters',
    pwMismatch: 'Passwords do not match',
    titleSetup: 'Set Admin Password',
    titleLogin: 'Sign In',
    descSetup: 'Enter the setup token printed by the install script, then set a login password (at least 8 characters)',
    descLogin: 'Enter the admin password',
    tokenPlaceholder: 'setup token (see install script output or panel logs)',
    pwPlaceholder: 'Password',
    pw2Placeholder: 'Confirm password',
    btnSetup: 'Set and Enter',
    btnLogin: 'Sign In',
  },
}

// 登录 / 首次设置密码 两用
export default function Login({ needSetup, onDone }: { needSetup: boolean; onDone: () => void }) {
  const { lang, toggle } = useLang(); const t = M[lang]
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
        if (pw.length < 8) throw new Error(t.pwTooShort)
        if (pw !== pw2) throw new Error(t.pwMismatch)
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
        <div style={{ textAlign: 'right', marginBottom: 4 }}>
          <button className="btn ghost" style={{ padding: '2px 10px', fontSize: 12 }} onClick={toggle} title="中文 / English">{lang === 'zh' ? 'EN' : '中'}</button>
        </div>
        <h1>{needSetup ? t.titleSetup : t.titleLogin}</h1>
        <p>{needSetup ? t.descSetup : t.descLogin}</p>
        {needSetup && (
          <input
            placeholder={t.tokenPlaceholder} value={token} autoFocus
            onChange={e => setToken(e.target.value)}
            style={{ marginBottom: 10 }}
          />
        )}
        <input
          type="password" placeholder={t.pwPlaceholder} value={pw} autoFocus={!needSetup}
          onChange={e => setPw(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !needSetup) submit() }}
        />
        {needSetup && (
          <input
            type="password" placeholder={t.pw2Placeholder} value={pw2} style={{ marginTop: 10 }}
            onChange={e => setPw2(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') submit() }}
          />
        )}
        <button className="btn" style={{ marginTop: 14, width: '100%' }} disabled={busy} onClick={submit}>
          {needSetup ? t.btnSetup : t.btnLogin}
        </button>
        <div className="err">{err}</div>
      </div>
    </div>
  )
}
