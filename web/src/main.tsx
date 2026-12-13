import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from './api'
import App from './App'
import './design/tokens.css'
import './theme.css'
import './shell/navigation.css'
import './design/instruments.css'
import './trace.css'
import './monitoring/graph.css'
import './views.css'
import './responsive.css'
import './workbench.css'
import './monitoring/summary.css'
import './runtime/runtime.css'
import './runtime/plan.css'
import './time/time.css'
import './time/drill.css'
import './experiments/experiments.css'
import './monitoring/station.css'
import './design/workspace.css'
import './i18n/locale.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
)
