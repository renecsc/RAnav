import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/** Emite sw.js con la lista exacta de archivos a guardar para usar sin señal. */
function serviceWorker(): Plugin {
  return {
    name: 'ranav-sw',
    apply: 'build',
    generateBundle(_, bundle) {
      const files = ['/', '/manifest.webmanifest', '/icono.svg', '/icono-192.png', '/icono-512.png'];
      const hash = createHash('sha256').update(readFileSync('index.html'));
      for (const [name, item] of Object.entries(bundle)) {
        // Los .woff solo los usan navegadores que tampoco soportan el resto.
        if (name.endsWith('.map') || name.endsWith('.woff') || name === 'index.html') continue;
        files.push('/' + name);
        hash.update(name).update(item.type === 'chunk' ? item.code : item.source);
      }
      const src = readFileSync('src/sw.js', 'utf8')
        .replace('__VERSION__', hash.digest('hex').slice(0, 12))
        .replace('__FILES__', JSON.stringify(files));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: src });
    },
  };
}

export default defineConfig({
  plugins: [serviceWorker()],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
  server: { proxy: { '/api': 'http://127.0.0.1:8080', '/teselas': 'http://127.0.0.1:8080' } },
});
