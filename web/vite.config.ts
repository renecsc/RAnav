import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/** `vite build --mode pages`: sitio estático para GitHub Pages, sin servidor propio. */
const sources = (mode: string) => (mode === 'pages' ? readFileSync('../crates/server/src/capas.json', 'utf8') : '[]');

/** Emite sw.js con la lista exacta de archivos a guardar para usar sin señal. */
function serviceWorker(mode: string): Plugin {
  return {
    name: 'ranav-sw',
    apply: 'build',
    generateBundle(_, bundle) {
      const files = ['./', './manifest.webmanifest', './icono.svg', './icono-192.png', './icono-512.png'];
      const hash = createHash('sha256').update(readFileSync('index.html'));
      // La ventana de gestión trabaja siempre con el servidor: sus archivos no ocupan lugar en los teléfonos.
      const mine = new Set<string>();
      const walk = (name: string) => {
        const c = bundle[name];
        if (mine.has(name) || c?.type !== 'chunk') return;
        mine.add(name);
        for (const x of c.viteMetadata?.importedCss ?? []) mine.add(x);
        for (const x of [...c.imports, ...c.dynamicImports]) walk(x);
      };
      for (const c of Object.values(bundle)) if (c.type === 'chunk' && c.isEntry && c.name !== 'gestion') walk(c.fileName);
      for (const [name, item] of Object.entries(bundle)) {
        if (name === 'gestion.html' || (/\.(js|css)$/.test(name) && item.type === 'chunk' && !mine.has(name)) || (name.endsWith('.css') && !mine.has(name))) continue;
        // Los .woff solo los usan navegadores que tampoco soportan el resto.
        if (name.endsWith('.map') || name.endsWith('.woff') || name === 'index.html') continue;
        files.push('./' + name);
        hash.update(name).update(item.type === 'chunk' ? item.code : item.source);
      }
      const src = readFileSync('src/sw.js', 'utf8')
        .replace('__VERSION__', hash.digest('hex').slice(0, 12))
        .replace('__FILES__', JSON.stringify(files))
        .replace('__REMOTE__', JSON.stringify((JSON.parse(sources(mode)) as { url: string; kind: string }[]).filter((s) => s.kind !== 'vector').map((s) => s.url.split('{')[0])));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: src });
      // Fuera de la lista del service worker: solo lo baja quien lo pide.
      if (mode === 'pages') for (const f of ['RAnav.apk', 'version.json']) this.emitFile({ type: 'asset', fileName: f, source: readFileSync(`../android/publicado/${f}`) });
    },
  };
}

export default defineConfig(({ mode }) => ({
  base: './',
  define: { __CAPAS__: sources(mode) },
  plugins: [serviceWorker(mode)],
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000, ...(mode === 'pages' ? { outDir: '../docs', emptyOutDir: true } : { rollupOptions: { input: { index: 'index.html', gestion: 'gestion.html' } } }) },
  server: { proxy: { '/api': 'http://127.0.0.1:8080', '/teselas': 'http://127.0.0.1:8080' } },
}));
