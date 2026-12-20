import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Dev server port is fixed per app so all Epos frontends can run side by side.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
})
