// Non-sensitive UI values only. Storage may be denied or full in managed browsers.
type Preference = 'bb:mini' | 'bb:theme' | 'bb:locale' | 'bb:demo-run' | 'bb:demo-key'

export function readPreference(name: Preference) {
  try {
    return localStorage.getItem(name)
  } catch {
    return null
  }
}

export function savePreference(name: Preference, value: string) {
  try {
    localStorage.setItem(name, value)
    return localStorage.getItem(name) === value
  } catch {
    return false
  }
}
