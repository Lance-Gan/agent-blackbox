// The same few primitives recur along the trace: a junction, a stop, a span and a branch.
const marks: Record<string, string> = {
  overview: 'M2 12h4m12 0h4M6 12q2 0 3-4t3-4h4M6 12q2 0 3 4t3 4h4M16 4q2 0 2 4v8q0 4-2 4M11 12h3',
  runs: 'M4 4v16M8 5h10M8 12h13M8 19h7',
  operations: 'M3 18V9m5 9V5m5 13v-6m5 6V3M2 21h20',
  agents: 'M3 5h4m-4 0v14h4M21 5h-4m4 0v14h-4M9 9l3 3-3 3m5 0h2',
  tools: 'M3 4h7v6H3zM14 4h7v6h-7zM3 14h7v6H3zM14 17h7m-3.5-3v6',
  approvals: 'M3 4h18v16H3zM7 12l3 3 7-7',
  policies: 'M4 6h16M4 12h16M4 18h16M8 4v4M16 10v4m-6 2v4',
  audit: 'M5 3h11l3 3v15H5zM9 8h4m-4 4h6m-6 4h6',
  time: 'M3 4v5h5M3 9A9 9 0 1 1 4 17M12 7v5l4 2',
  simulation: 'M3 12h3q4 0 6-4t6-4h3M6 12q4 0 6 4t6 4h3M13 12h8',
  lab: 'M3 4h18v16H3zM3 12h18M9 4v16m6-16v16M5 8h2m4 8h2m4-8h2',
  settings:
    'M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
}
export function Mark({ id }: { id: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      width="19"
      height="19"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.55"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={marks[id]} />
    </svg>
  )
}
