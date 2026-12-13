import { useSyncExternalStore } from 'react'
import { readPreference, savePreference } from '../design/preferences'
import { zh } from './zh'

export type Locale = 'en' | 'zh-CN'
export type Message = keyof typeof zh
const key = 'bb:locale'
const preferred = (): Locale => (readPreference(key) === 'zh-CN' ? 'zh-CN' : 'en')
let current: Locale = typeof document === 'undefined' ? 'en' : preferred()
const listeners = new Set<() => void>()

export function locale(): Locale {
  return current
}

function apply(next: Locale) {
  current = next
  if (typeof document !== 'undefined') document.documentElement.lang = next
  listeners.forEach((listener) => listener())
}

// Language is independent of the browser's region. Never infer it from a request or tenant.
apply(current)
function onStorage(event: StorageEvent) {
  if (event.key === key || event.key === null) apply(preferred())
}
function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener('storage', onStorage)
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) window.removeEventListener('storage', onStorage)
  }
}

export function useLocale() {
  return useSyncExternalStore(subscribe, locale)
}

export function setLocale(value: Locale) {
  // Keep the current session working when the browser refuses persistent storage.
  if (typeof window !== 'undefined') savePreference(key, value)
  apply(value)
}

export function tr(message: Message, language = current): string {
  return language === 'en' ? message : zh[message]
}

export function phrase(message: Message, ...values: (string | number)[]) {
  return tr(message).replace(/\{(\d+)\}/g, (_, index: string) => String(values[Number(index)]))
}

// Only the application's own count labels are inflected. Do not process a record's text.
const singular = {
  branches: 'branch',
  calls: 'call',
  cases: 'case',
  days: 'day',
  events: 'event',
  inputs: 'input',
  items: 'item',
  nodes: 'node',
  results: 'result',
  runs: 'run',
  sessions: 'session',
  steps: 'step',
  times: 'time',
  tools: 'tool',
  units: 'unit',
} as const
type CountSuffix = Extract<Message, ` ${keyof typeof singular}${string}`>

export function countSuffix(value: number | string, suffix: CountSuffix) {
  if (current !== 'en' || Math.abs(Number(value)) !== 1) return tr(suffix)
  return suffix.replace(/^ ([a-z]+)\b/, (_, word: keyof typeof singular) => ' ' + singular[word])
}

export function counted(value: number | string, suffix: CountSuffix) {
  return value + countSuffix(value, suffix)
}

// Pure UI dictionaries can be shared across renders. Avoid capturing mutable business records here.
export function byLocale<T>(build: () => T) {
  const cache: Partial<Record<Locale, T>> = {}
  return () => (cache[current] ??= build())
}
