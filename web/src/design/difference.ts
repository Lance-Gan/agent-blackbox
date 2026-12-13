// Keep common prefixes and suffixes at token boundaries (including a run of
// digits). A suffix cannot consume a token already matched in the prefix.
function tokens(value: string) {
  return value.match(/\d+|[^\d./:_@+-]+|[./:_@+-]/gu) ?? []
}

export function difference(value: string, others: string[]) {
  const own = tokens(value)
  const all = others.map(tokens)
  let first = 0
  while (first < own.length && all.every((row) => row[first] === own[first])) first++
  let last = 0
  while (
    last < own.length - first &&
    all.every((row) => row.length > first + last && row.at(-1 - last) === own.at(-1 - last))
  )
    last++
  return {
    head: own.slice(0, first).join(''),
    change: own.slice(first, own.length - last).join(''),
    tail: own.slice(own.length - last).join(''),
  }
}
