import { useEffect, useRef, useState } from 'react'
import { useLang } from '../i18n'

export interface Opt { value: string; label: string }

// 就近双语词表
const M = {
  zh: { placeholder: '请选择', empty: '无可选项' },
  en: { placeholder: 'Please select', empty: 'No options' },
}

// 主题化下拉: 替代原生 <select>(原生展开列表是系统白底, CSS 无法美化), 统一深色风格
export default function Select({ value, options, onChange, placeholder, disabled, style, compact }: {
  value: string
  options: Opt[]
  onChange: (v: string) => void
  placeholder?: string
  disabled?: boolean
  style?: React.CSSProperties
  compact?: boolean // 紧凑型(用于行内工具栏, 与按钮等高)
}) {
  const { lang } = useLang(); const t = M[lang]
  const [open, setOpen] = useState(false)
  const [dropUp, setDropUp] = useState(false)   // 下方空间不够时向上弹
  const [popMax, setPopMax] = useState(300)      // 面板最大高度(限制在可用空间内)
  const ref = useRef<HTMLDivElement>(null)
  const cur = options.find(o => o.value === value)

  // 打开前根据可用空间决定向上/向下弹 + 限制高度, 避免被页面底部挡住
  function openMenu() {
    const el = ref.current
    if (el) {
      const r = el.getBoundingClientRect()
      const below = window.innerHeight - r.bottom, above = r.top
      const up = below < 260 && above > below
      setDropUp(up)
      setPopMax(Math.max(140, Math.min(300, (up ? above : below) - 16)))
    }
    setOpen(true)
  }

  // 点击外部 / Esc 关闭
  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey) }
  }, [open])

  return (
    <div className={'sel' + (open ? ' open' : '') + (disabled ? ' disabled' : '') + (compact ? ' sm' : '')} ref={ref} style={style}>
      <button type="button" className="sel-btn" disabled={disabled} onClick={() => (open ? setOpen(false) : openMenu())}>
        <span className={'sel-val' + (cur ? '' : ' ph')}>{cur ? cur.label : (placeholder || t.placeholder)}</span>
        <svg className="sel-arrow" width="12" height="12" viewBox="0 0 12 12"><path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className={'sel-pop' + (dropUp ? ' up' : '')} role="listbox" style={{ maxHeight: popMax }}>
          {options.length === 0 && <div className="sel-empty">{t.empty}</div>}
          {options.map(o => (
            <div key={o.value} role="option" aria-selected={o.value === value}
              className={'sel-opt' + (o.value === value ? ' on' : '')}
              onClick={() => { onChange(o.value); setOpen(false) }}>
              <span className="sel-opt-t">{o.label}</span>
              {o.value === value && <svg width="13" height="13" viewBox="0 0 13 13"><path d="M2.5 7l3 3 5-6.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
