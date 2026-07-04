// 极简 API 客户端: 统一处理 CSRF 头、语言头与错误

let csrf: string | null = null

// 登录/设置后保存 CSRF token
export function setCsrf(t: string | null) { csrf = t }

// 当前语言(与 i18n 一致: localStorage > 浏览器语言); api.ts 非 React, 直接读存储
function currentLang(): string {
  try { const s = localStorage.getItem('tmlpanel.lang'); if (s === 'zh' || s === 'en') return s } catch { /* ignore */ }
  try { return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en' } catch { /* ignore */ }
  return 'zh'
}

// 语言头: 后端据此本地化错误文案
export function langHeader(): Record<string, string> { return { 'X-Lang': currentLang() } }

// 给非 GET 请求(尤其 FormData 上传)用的 CSRF + 语言头
export function csrfHeader(): Record<string, string> {
  return { ...langHeader(), ...(csrf ? { 'X-CSRF-Token': csrf } : {}) }
}

// 统一响应处理: 401 时刷新页面回到登录, 其它错误抛出后端 error 文案
async function handle(r: Response): Promise<Response> {
  if (r.status === 401) { window.location.reload(); throw new Error(currentLang() === 'en' ? 'Not signed in' : '未登录') }
  if (!r.ok) {
    const j = await r.json().catch(() => ({} as { error?: string }))
    throw new Error(j.error || r.statusText)
  }
  return r
}

// GET JSON
export async function getJSON<T>(url: string): Promise<T> {
  return (await handle(await fetch(url, { headers: langHeader() }))).json() as Promise<T>
}

// POST JSON(自动带 CSRF + 语言头)
export async function postJSON<T>(url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...csrfHeader() },
    body: JSON.stringify(body ?? {}),
  })
  return (await handle(r)).json() as Promise<T>
}
