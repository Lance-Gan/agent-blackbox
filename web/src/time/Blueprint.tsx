import { useId } from 'react'

// Explanatory diagrams only. Do not infer a live branch or playback progress from these marks.
function Recording({ x, y }: { x: number; y: number }) {
  const id = useId()
  return (
    <g transform={`translate(${x} ${y})`} strokeLinejoin="round">
      <defs>
        <linearGradient id={id} x2="0.8" y2="1">
          <stop stopColor="#17319c" />
          <stop offset="0.6" stopColor="#327bff" />
          <stop offset="1" stopColor="#6ad5ff" />
        </linearGradient>
        <radialGradient id={id + 'a'}>
          <stop stopColor="#068bff" stopOpacity=".5" />
          <stop offset="1" stopColor="#2759ff" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse rx="106" ry="96" fill={`url(#${id}a)`} />
      {[0, 1, 2].map((n) => (
        <g key={n} transform={`translate(0 ${34 - n * 25})`}>
          <path d="M-61 0 0 31 61 0v9L0 40 -61 9Z" fill="#113899" stroke="#588eff" />
          <path d="M0 31 61 0v9L0 40Z" fill="#081e51" stroke="#69aeff" />
          <path d="M0 -31 61 0 0 31 -61 0Z" fill={`url(#${id})`} stroke="#a3e1ff" />
          <path d="M-57 6l8 4m3 1.5 3 1.5" stroke="#a8f9fa" strokeWidth="2" />
        </g>
      ))}
      <path d="M-33 -16 0 -33 33 -16 0 1Z" fill="#d7f1ff" stroke="#fff" strokeWidth="2" />
      <path d="M-33 -16 0 1 33 -16v16L0 17 -33 0Z" fill="#0742ca" stroke="#a4e5ff" />
      <path d="M0 1 33 -16v16L0 17Z" fill="#092361" stroke="#a4e5ff" />
      <path d="M-70 -26 0 -62 70 -26M-70 -26V9m140 -35V9" stroke="#86c4ff" strokeDasharray="3 4" />
    </g>
  )
}

function Pair({ row, selected }: { row: number; selected?: number }) {
  const y = 42 + row * 74
  return (
    <g className={selected != null && row !== selected ? 'diagram-muted' : ''}>
      <path d={`M156 116C223 116 184 ${y} 249 ${y}H267`} stroke="#73adff" strokeWidth="1.6" />
      <circle cx="259" cy={y} r="15" fill="#17365a" stroke="#83bfff" />
      <text x="259" y={y + 4.5} textAnchor="middle" fill="#dcebff" fontSize="13">
        0{row + 1}
      </text>
      {['#9dcaff', '#68ead4'].map((stroke, i) => {
        const end = y + (i ? 15 : -15)
        return (
          <g key={stroke}>
            <path d={`M274 ${y}C313 ${y} 295 ${end} 337 ${end}H403`} stroke={stroke} strokeWidth="1.6" />
            <circle cx="350" cy={end} r="3" fill={stroke} stroke="#0f213d" />
            <rect
              x="397"
              y={end - 11}
              width="45"
              height="22"
              rx="6"
              fill={stroke}
              fillOpacity=".09"
              stroke={stroke}
              strokeOpacity=".7"
            />
            <text x="419" y={end + 4.5} fontSize="14" fill={stroke} textAnchor="middle">
              v{i + 1}
            </text>
          </g>
        )
      })}
    </g>
  )
}

export function BranchDiagram({ selected }: { selected?: number }) {
  return (
    <svg className="drill-diagram" aria-hidden="true" viewBox="0 0 466 232" fill="none">
      <path
        d="M0 116H465M84 0v232M259 0v232M420 0v232"
        stroke="#c7defe"
        strokeOpacity=".19"
        strokeDasharray="2 4"
      />
      <Recording x={84} y={111} />
      <path d="M133 116H160" stroke="#89beff" strokeWidth="2" />
      {[0, 1, 2].map((i) => (
        <Pair key={i} row={i} selected={selected} />
      ))}
      <circle cx="156" cy="116" r="5" fill="#0b295e" stroke="#acdeff" strokeWidth="2" />
    </svg>
  )
}

export function Trajectory({ fork = false }: { fork?: boolean }) {
  return (
    <svg className="tm-motif" viewBox="0 0 300 204" fill="none" aria-hidden="true">
      <path d="M0 102h300M96 0v204M230 0v204" stroke="#bbdfff" strokeOpacity=".3" strokeDasharray="2 5" />
      {fork ? (
        <>
          <Recording x={90} y={95} />
          <path d="M141 102h25" stroke="#86beff" strokeWidth="2" />
          {[44, 102, 160].map((y, i) => (
            <g key={y} stroke={['#7dd1ff', '#7affd6', '#b5bfff'][i]}>
              <path d={`M165 102C202 102 186 ${y} 230 ${y}H300`} strokeWidth="2" />
              <circle cx="230" cy={y} r="9" fill="#10356a" />
              <circle cx="230" cy={y} r="3" fill="currentColor" />
            </g>
          ))}
          <circle cx="165" cy="102" r="5" fill="#0b254b" stroke="#bbdfff" strokeWidth="2" />
        </>
      ) : (
        <>
          {[1, 2, 3, 4].map((n) => (
            <g key={n} transform={`translate(0 ${28 + 31 * n})`}>
              <path d="M0 0H300" stroke="#8fbfff" strokeOpacity=".3" />
              <rect
                x={n * 25}
                y="-6"
                width={n === 2 ? 157 : 90}
                height="12"
                rx="3"
                fill={n === 3 ? '#42d5bf' : '#2473ee'}
                fillOpacity=".45"
                stroke={n === 3 ? '#8affea' : '#83bbff'}
              />
            </g>
          ))}
          {Array.from({ length: 23 }, (_, i) => (
            <path key={i} d={`M${8 + i * 13} 21v${i % 4 ? 4 : 10}`} stroke="#86beff" />
          ))}
          <path d="M138 22V188" stroke="#a8ffed" strokeWidth="2" />
          <path d="M132 16H144V28L138 34L132 28Z" fill="#befff6" />
          <circle cx="138" cy="121" r="12" fill="#6affe2" fillOpacity=".2" stroke="#90ffe7" />
          <circle cx="138" cy="121" r="5" fill="#befff6" />
        </>
      )}
    </svg>
  )
}
