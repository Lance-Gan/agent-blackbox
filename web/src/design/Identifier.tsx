import { Fragment } from 'react'

// Break only at existing delimiters when possible. A soft break carries no
// character, so selecting and copying still yields the literal protocol name.
function segments(key: string) {
  return key.split(/(?<=[_-])/).map((piece, index) => (
    <Fragment key={index}>
      {index > 0 && <wbr />}
      {piece}
    </Fragment>
  ))
}
export function Identifier({ name }: { name: string }) {
  const cut = name.indexOf('.') + 1
  return (
    <code className="identifier" title={name}>
      {cut > 0 && (
        <>
          <span>{segments(name.slice(0, cut))}</span>
          <wbr />
        </>
      )}
      {segments(name.slice(cut))}
    </code>
  )
}
export function Fingerprint({ hash }: { hash: string }) {
  return (
    <code className="reg-fingerprint" title={hash}>
      <span>{hash.slice(0, 6)}</span>…{hash.slice(-4)}
    </code>
  )
}
