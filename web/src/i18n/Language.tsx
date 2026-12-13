import { Languages } from 'lucide-react'
import { setLocale, useLocale } from './index'

export function LanguageButton() {
  const english = useLocale() === 'en'
  const target = english ? 'zh-CN' : 'en'
  const hint = english ? '中文 · Switch to Chinese' : 'English · 切换为英文'
  return (
    <button
      type="button"
      className="language-button"
      title={hint}
      aria-label={hint}
      onClick={() => setLocale(target)}
    >
      <Languages size={15} aria-hidden />
      <span lang={target}>{english ? '中文' : 'English'}</span>
    </button>
  )
}

export function LanguageChoice() {
  const language = useLocale()
  const label = language === 'en' ? 'Language' : '界面语言'
  return (
    <div className="theme-choice language-choice">
      <b>{label}</b>
      <div className="segmented" role="group" aria-label={label}>
        {(['en', 'zh-CN'] as const).map((code) => (
          <button
            type="button"
            key={code}
            lang={code}
            aria-pressed={language === code}
            onClick={() => setLocale(code)}
          >
            {code === 'en' ? 'English' : '简体中文'}
          </button>
        ))}
      </div>
    </div>
  )
}
