import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: {
    // Share a stylesheet across routes. A view should not depend on a transient
    // burst of small styles and icon requests over the authenticated origin.
    cssCodeSplit: false,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: 'vendor', test: /[\\/]node_modules[\\/]/, includeDependenciesRecursively: false }],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: Object.fromEntries(
      ['/v1', '/auth', '/readyz', '/livez', '/openapi.json'].map((prefix) => [
        prefix,
        {
          target: 'http://127.0.0.1:8787',
          changeOrigin: true,
          configure(proxy: Parameters<NonNullable<import('vite').ProxyOptions['configure']>>[0]) {
            proxy.on('proxyReq', (request, incoming) => {
              if (incoming.headers.origin === 'http://127.0.0.1:5173')
                request.setHeader('origin', 'http://127.0.0.1:8787')
            })
          },
        },
      ]),
    ),
  },
})
