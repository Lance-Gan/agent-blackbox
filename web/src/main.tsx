import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClient } from './api'
import App from './App'
import './theme.css'
import './trace.css'
import './views.css'
import './responsive.css'
import './workbench.css'
import './runtime/runtime.css'
import './runtime/plan.css'
import './time/time.css'
import './time/drill.css'
import './experiments/experiments.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
)
