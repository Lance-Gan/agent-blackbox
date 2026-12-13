// Join adjacent ports with a rounded elbow. Route cross-rank dependencies
// around intervening columns, keeping the dependency out of their hit targets.
export function dependencyRoute(
  left: number,
  sourceY: number,
  right: number,
  targetY: number,
  gap: number,
  height: number,
) {
  const middle = (left + right) / 2
  const direction = Math.sign(targetY - sourceY)
  const radius = Math.min(9, Math.abs(sourceY - targetY) / 2, (right - left) / 4)
  const offset = direction * radius
  const start = `M${left} ${sourceY}`
  if (right - left > gap + 1) {
    const entry = left + gap / 2
    const exit = right - gap / 2
    const lane = sourceY + targetY <= height ? 4 : height - 4
    const sign = lane === 4 ? -1 : 1
    const r = Math.min(8, gap / 3)
    return `${start} H${entry - r} Q${entry} ${sourceY} ${entry} ${sourceY + sign * r} V${lane - sign * r} Q${entry} ${lane} ${entry + r} ${lane} H${exit - r} Q${exit} ${lane} ${exit} ${lane - sign * r} V${targetY + sign * r} Q${exit} ${targetY} ${exit + r} ${targetY} H${right}`
  }
  if (!direction) return `${start} H${right}`
  return `${start} H${middle - radius} Q${middle} ${sourceY} ${middle} ${sourceY + offset} V${targetY - offset} Q${middle} ${targetY} ${middle + radius} ${targetY} H${right}`
}
