import { useCallback, useEffect, useRef, useState } from 'react'
import { getJSON, postJSON, csrfHeader } from '../api'
import type { ListResp, FileItem } from '../types'
import Editor from './Editor'
import { useLang } from '../i18n'

const DEFAULT_START = '/opt/tmod'

// 友好文件大小
function fmtSize(n: number): string {
  if (n < 1024) return n + ' B'
  const u = ['KB', 'MB', 'GB', 'TB']; let i = -1
  do { n /= 1024; i++ } while (n >= 1024 && i < u.length - 1)
  return n.toFixed(1) + ' ' + u[i]
}
function join(dir: string, name: string) { return dir.endsWith('/') ? dir + name : dir + '/' + name }

// 就近双语词表: zh 中文原文 / en 地道英文
const M = {
  zh: {
    uploadFail: '上传失败',
    delConfirm: (name: string) => `删除 ${name}？`,
    delDirSuffix: '（含其全部内容）',
    renamePrompt: '重命名为：',
    mkdirPrompt: '新文件夹名：',
    uploadFile: '上传文件',
    newFolder: '新建文件夹',
    refresh: '刷新',
    up: '← 上级',
    dropHint: '拖拽文件到此处上传到当前目录',
    colName: '名称',
    colSize: '大小',
    colMtime: '修改时间',
    download: '下载',
    edit: '编辑',
    rename: '改名',
    del: '删除',
    empty: '（空目录）',
  },
  en: {
    uploadFail: 'Upload failed',
    delConfirm: (name: string) => `Delete ${name}?`,
    delDirSuffix: ' (including all its contents)',
    renamePrompt: 'Rename to:',
    mkdirPrompt: 'New folder name:',
    uploadFile: 'Upload File',
    newFolder: 'New Folder',
    refresh: 'Refresh',
    up: '← Up',
    dropHint: 'Drag files here to upload to the current directory',
    colName: 'Name',
    colSize: 'Size',
    colMtime: 'Modified',
    download: 'Download',
    edit: 'Edit',
    rename: 'Rename',
    del: 'Delete',
    empty: '(empty directory)',
  },
}

// 文件管理: 目录浏览 / 上传(拖拽) / 下载 / 在线编辑 / 新建 / 删除 / 重命名
// root: 后端下发的 jail 根目录('/'=全盘模式), 默认 /opt/tmod
export default function Files({ root }: { root?: string }) {
  const { lang } = useLang(); const t = M[lang]
  const START = root || DEFAULT_START
  const [cwd, setCwd] = useState(START)
  const [data, setData] = useState<ListResp | null>(null)
  const [err, setErr] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [over, setOver] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  // 加载某目录
  const load = useCallback(async (p: string) => {
    setErr('')
    try { const d = await getJSON<ListResp>('/api/fs/list?path=' + encodeURIComponent(p)); setData(d); setCwd(d.path) }
    catch (e) { setErr((e as Error).message) }
  }, [])
  useEffect(() => { load(START) }, [load])

  // 上传(多文件, 流式)
  async function doUpload(files: FileList) {
    const fd = new FormData()
    Array.from(files).forEach(f => fd.append('file', f))
    try {
      const r = await fetch('/api/fs/upload?dir=' + encodeURIComponent(cwd), { method: 'POST', headers: csrfHeader(), body: fd })
      if (!r.ok) throw new Error((await r.json().catch(() => ({} as { error?: string }))).error || t.uploadFail)
      load(cwd)
    } catch (e) { alert((e as Error).message) }
  }

  // 下载(GET, 带 session cookie)
  function download(it: FileItem) { window.location.href = '/api/fs/download?path=' + encodeURIComponent(join(cwd, it.name)) }

  async function remove(it: FileItem) {
    if (!confirm(t.delConfirm(it.name) + (it.dir ? t.delDirSuffix : ''))) return
    try { await postJSON('/api/fs/delete', { path: join(cwd, it.name) }); load(cwd) } catch (e) { alert((e as Error).message) }
  }
  async function renameItem(it: FileItem) {
    const nn = prompt(t.renamePrompt, it.name); if (!nn || nn === it.name) return
    try { await postJSON('/api/fs/rename', { from: join(cwd, it.name), to: join(cwd, nn) }); load(cwd) } catch (e) { alert((e as Error).message) }
  }
  async function mkdir() {
    const nn = prompt(t.mkdirPrompt); if (!nn) return
    try { await postJSON('/api/fs/mkdir', { path: join(cwd, nn) }); load(cwd) } catch (e) { alert((e as Error).message) }
  }
  function openItem(it: FileItem) {
    if (it.dir) load(join(cwd, it.name))
    else setEditing(join(cwd, it.name))
  }

  // 面包屑路径: 从 jail 根开始, 不显示根之上的层级(点根之上会越出 jail 报错)
  const rootParts = START.split('/').filter(Boolean)
  const cwdParts = cwd.split('/').filter(Boolean)
  const crumbs = [{ label: START === '/' ? '/' : (rootParts[rootParts.length - 1] || '/'), path: START }]
  for (let i = rootParts.length; i < cwdParts.length; i++) {
    crumbs.push({ label: cwdParts[i], path: '/' + cwdParts.slice(0, i + 1).join('/') })
  }
  const atRoot = cwd === START

  return (
    <div
      onDragOver={e => { e.preventDefault(); setOver(true) }}
      onDragLeave={() => setOver(false)}
      onDrop={e => { e.preventDefault(); setOver(false); if (e.dataTransfer.files.length) doUpload(e.dataTransfer.files) }}
    >
      <div className="crumb">
        {crumbs.map((c, i) => (
          <span key={c.path}>
            {i > 0 && <span className="meta"> / </span>}
            <a onClick={() => load(c.path)}>{c.label}</a>
          </span>
        ))}
      </div>

      <div className="toolbar">
        <button className="btn" onClick={() => fileInput.current?.click()}>{t.uploadFile}</button>
        <button className="btn ghost" onClick={mkdir}>{t.newFolder}</button>
        <button className="btn ghost" onClick={() => load(cwd)}>{t.refresh}</button>
        {data && !atRoot && <button className="btn ghost" onClick={() => load(data.parent)}>{t.up}</button>}
        <input ref={fileInput} type="file" multiple hidden onChange={e => { if (e.target.files?.length) doUpload(e.target.files); e.target.value = '' }} />
      </div>

      <div className={'drop' + (over ? ' over' : '')}>{t.dropHint}</div>

      {err && <div className="err">{err}</div>}

      <table>
        <thead><tr><th>{t.colName}</th><th>{t.colSize}</th><th>{t.colMtime}</th><th></th></tr></thead>
        <tbody>
          {data?.items.map(it => (
            <tr key={it.name}>
              <td><span className="name" onClick={() => openItem(it)}>
                <span className="ic">{it.dir ? '📁' : it.link ? '🔗' : '📄'}</span>{it.name}
              </span></td>
              <td className="sz">{it.dir ? '' : fmtSize(it.size)}</td>
              <td className="sz">{it.mtime ? new Date(it.mtime).toLocaleString() : ''}</td>
              <td className="act">
                {!it.dir && <button onClick={() => download(it)}>{t.download}</button>}
                {!it.dir && <button onClick={() => setEditing(join(cwd, it.name))}>{t.edit}</button>}
                <button onClick={() => renameItem(it)}>{t.rename}</button>
                <button onClick={() => remove(it)}>{t.del}</button>
              </td>
            </tr>
          ))}
          {data && data.items.length === 0 && <tr><td colSpan={4} className="meta">{t.empty}</td></tr>}
        </tbody>
      </table>

      {editing && <Editor path={editing} onClose={saved => { setEditing(null); if (saved) load(cwd) }} />}
    </div>
  )
}
