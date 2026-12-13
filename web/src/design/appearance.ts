import { useEffect, useState } from 'react'

export type Theme = 'light' | 'dark' | 'system'
const system = matchMedia('(prefers-color-scheme: dark)')

function preference(): Theme {
  try {
    const value = localStorage.getItem('bb:theme')
    if (value === 'dark' || value === 'system') return value
  } catch {
    // A restricted browser can still change the theme for the current page.
  }
  return 'light'
}

function apply(value: Theme) {
  const dark = value === 'system' ? system.matches : value === 'dark'
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0e1521' : '#f9fafc')
  return dark
}

// Resolve the saved appearance before mounting even the sign-in and startup states.
let current = preference()
apply(current)

export function useAppearance() {
  const [theme, setTheme] = useState(current)
  const [dark, setDark] = useState(document.documentElement.dataset.theme === 'dark')
  useEffect(() => {
    const update = () => {
      current = preference()
      setTheme(current)
      setDark(apply(current))
    }
    const syncTab = (e: StorageEvent) => {
      if (e.key === 'bb:theme' || e.key === null) update()
    }
    const syncSystem = () => {
      if (current === 'system') setDark(apply(current))
    }
    window.addEventListener('storage', syncTab)
    system.addEventListener('change', syncSystem)
    syncSystem()
    return () => {
      window.removeEventListener('storage', syncTab)
      system.removeEventListener('change', syncSystem)
    }
  }, [])
  function choose(value: Theme) {
    current = value
    setTheme(value)
    setDark(apply(value))
    try {
      localStorage.setItem('bb:theme', value)
    } catch {
      // Keep the in-memory choice when local preferences cannot be written.
    }
  }
  return { theme, dark, choose }
}
