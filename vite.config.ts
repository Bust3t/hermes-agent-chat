import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import react from '@vitejs/plugin-react'
import { type Plugin, defineConfig } from 'vite'

/**
 * JPEG 2000 and JBIG2 decoders for PDF.js in their JS variant: WebAssembly would require 'wasm-unsafe-eval' in the CSP.
 * PDF.js imports them itself from /pdfjs/ (in dev — straight from node_modules).
 */
function pdfjsDecoders(): Plugin {
  const dir = join(import.meta.dirname, 'node_modules', 'pdfjs-dist', 'wasm')
  return {
    name: 'pdfjs-decoders',
    generateBundle() {
      for (const file of ['openjpeg_nowasm_fallback.js', 'jbig2_nowasm_fallback.js'])
        this.emitFile({ type: 'asset', fileName: `pdfjs/${file}`, source: readFileSync(join(dir, file)) })
    },
  }
}

export default defineConfig({
  plugins: [react(), pdfjsDecoders()],
  build: { chunkSizeWarningLimit: 1500 },
})
