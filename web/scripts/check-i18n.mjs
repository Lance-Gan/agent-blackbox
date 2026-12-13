import { readFileSync, readdirSync } from 'node:fs'
import { parsers } from 'prettier/plugins/typescript'

// Reuse the pinned formatter's TypeScript parser. No browser, build output or translation service required.
const root = new URL('../src/', import.meta.url)
const read = (path) => readFileSync(new URL(path, root), 'utf8')
const parse = (path) => parsers.typescript.parse(read(path), { filepath: path })
const catalog = 'i18n/zh.ts'
const properties = parse(catalog).body.find((s) => s.type === 'ExportNamedDeclaration').declaration
  .declarations[0].init.expression.properties
const entries = new Map()
const problems = []
const literals = new Set()
const slots = (value) => (value.match(/\{\d+\}/g) ?? []).sort().join()
const fail = (file, node, issue) => problems.push(`${file}:${node.loc.start.line} ${issue}`)
for (const field of properties) {
  const key = field.key.name ?? field.key.value
  const translated = field.value.value
  if (!key || !translated?.trim()) fail(catalog, field, 'Empty text')
  if (entries.has(key)) fail(catalog, field, 'Duplicate key ' + key)
  if (slots(key) !== slots(translated)) fail(catalog, field, 'Mismatched placeholders for ' + key)
  entries.set(key, field)
}

function visit(node, file) {
  if (!node || typeof node !== 'object') return
  if (node.type === 'Literal' && typeof node.value === 'string') literals.add(node.value)
  if (node.type === 'CallExpression' && node.callee.name === 'phrase') {
    const [first, ...args] = node.arguments
    if (first.type === 'Literal') {
      const expected = args
        .map((_, i) => '{' + i + '}')
        .sort()
        .join()
      if (slots(first.value) !== expected)
        fail(file, node, 'Incorrect placeholder arguments for ' + first.value)
    }
  }
  for (const [key, child] of Object.entries(node)) {
    if (['range', 'loc', 'tokens', 'comments'].includes(key)) continue
    if (Array.isArray(child)) child.forEach((n) => visit(n, file))
    else if (child?.type) visit(child, file)
  }
}

for (const file of readdirSync(root, { recursive: true }).map((f) => f.replaceAll('\\', '/'))) {
  if (file === catalog || !/\.(tsx?|css)$/.test(file)) continue
  // The selector labels each language in its own script.
  if (file !== 'i18n/Language.tsx' && /[\p{Script=Han}、。，]/u.test(read(file)))
    problems.push(file + ' contains untranslated text outside the catalog')
  if (!file.endsWith('.css')) visit(parse(file), file)
}

for (const [key, node] of entries) {
  if (!literals.has(key)) fail(catalog, node, 'Unused key ' + JSON.stringify(key))
}
if (problems.length) {
  console.error(problems.join('\n'))
  process.exitCode = 1
} else {
  console.log(`${entries.size} English / Simplified Chinese messages verified`)
}
