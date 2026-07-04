import { useEffect, useState } from 'react'
import { getJSON, postJSON } from '../api'

// 文本文件在线编辑弹层(读取 → 编辑 → 保存)
export default function Editor({ path, onClose }: { path: string; onClose: (saved: boolean) => void }) {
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
        <h3>编辑 · {path}</h3>
        {content == null
          ? <div className="meta">{err || '加载中…'}</div>
          : <textarea value={content} spellCheck={false} onChange={e => setContent(e.target.value)} />}
        {content != null && <div className="err">{err}</div>}
        <div className="foot">
          <button className="btn ghost" onClick={() => onClose(false)}>取消</button>
          <button className="btn" disabled={busy || content == null} onClick={save}>保存</button>
        </div>
      </div>
    </div>
  )
}
