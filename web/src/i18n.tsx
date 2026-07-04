import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'

// 极简零依赖 i18n: 语言状态 + 就近内联词表(每个组件自带 { zh, en })
export type Lang = 'zh' | 'en'

interface Ctx { lang: Lang; setLang: (l: Lang) => void; toggle: () => void }
const LangContext = createContext<Ctx>({ lang: 'zh', setLang: () => {}, toggle: () => {} })

const KEY = 'tmlpanel.lang'
// 初始语言: localStorage > 浏览器语言(zh* 用中文, 其余英文)
function detect(): Lang {
  try { const s = localStorage.getItem(KEY); if (s === 'zh' || s === 'en') return s } catch { /* ignore */ }
  try { if (!navigator.language.toLowerCase().startsWith('zh')) return 'en' } catch { /* ignore */ }
  return 'zh'
}

// 语言 Provider: 包在应用最外层
export function LangProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>(detect)
  const setLang = useCallback((l: Lang) => { setLangState(l); try { localStorage.setItem(KEY, l) } catch { /* ignore */ } }, [])
  const toggle = useCallback(() => setLangState(prev => { const n = prev === 'zh' ? 'en' : 'zh'; try { localStorage.setItem(KEY, n) } catch { /* ignore */ } return n }), [])
  return <LangContext.Provider value={{ lang, setLang, toggle }}>{children}</LangContext.Provider>
}

// 组件里用 const { lang } = useLang(); 再从自带词表 M[lang] 取文案
export function useLang() { return useContext(LangContext) }
