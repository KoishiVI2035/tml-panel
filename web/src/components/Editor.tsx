import { useEffect, useState } from 'react'
import { getJSON, postJSON } from '../api'
import { useLang } from '../i18n'

// 就近双语词表
const M = {
  zh: {
    title: (p: string) => `编辑 · ${p}`,
    loading: '加载中…',
    cancel: '取消',
    save: '保存',
  },
  en: {
    title: (p: string) => `Edit · ${p}`,
    loading: 'Loading…',
    cancel: 'Cancel',
    save: 'Save',
  },
}

// 文本文件在线编辑弹层(读取 → 编辑 → 保存)
export default function Editor({ path, onClose }: { path: string; onClose: (saved: boolean) => void }) {
  const { lang } = useLang(); const t = M[lang]
  const [content, setContent] = useState<string | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    getJSON<{ content: string }>('/api/fs/read?path=' + encodeURIComponent(path))
      .then(d => setContent(d.content))
      .catch(e => setErr((e as Error).message))
  }, [path])

  // 保存文本
  async function save() {
    if (content == null) return
    setBusy(true); setErr('')
    try { await postJSON('/api/fs/write', { path, content }); onClose(true) }
    catch (e) { setErr((e as Error).message); setBusy(false) }
  }

  return (
    <div className="modal" onMouseDown={e => { if (e.target === e.currentTarget) onClose(false) }}>
      <div className="box">
        <h3>{t.title(path)}</h3>
        {content == null
          ? <div className="meta">{err || t.loading}</div>
          : <textarea value={content} spellCheck={false} onChange={e => setContent(e.target.value)} />}
        {content != null && <div className="err">{err}</div>}
        <div className="foot">
          <button className="btn ghost" onClick={() => onClose(false)}>{t.cancel}</button>
          <button className="btn" disabled={busy || content == null} onClick={save}>{t.save}</button>
        </div>
      </div>
    </div>
  )
}
