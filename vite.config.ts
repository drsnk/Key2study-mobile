import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  const rawBase = process.env.APP_BASE_PATH?.trim();
  const normalizedBase = rawBase
    ? `/${rawBase.replace(/^\/+|\/+$/g, '')}/`.replace(/^\/\/$/, '/')
    : './';
  const manifestPrefix = normalizedBase === './' ? './' : normalizedBase;

  return {
    base: normalizedBase,
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'rewrite-pwa-paths-for-base',
        transformIndexHtml(html) {
          if (manifestPrefix === './') return html;
          return html
            .replace(
              /(href=")\.\/(manifest\.webmanifest|apple-touch-icon\.png|icon\.svg|favicon-32x32\.png|pwa-192x192\.png)/g,
              `$1${manifestPrefix}$2`
            )
            .replace(
              /(src=")\.\/(pdfjs\/pdf\.min\.js)/g,
              `$1${manifestPrefix}$2`
            );
        },
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const manifestPath = path.resolve(distDir, 'manifest.webmanifest');
          if (fs.existsSync(manifestPath)) {
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
            if (manifestPrefix !== './') {
              manifest.id = manifestPrefix;
              manifest.start_url = `${manifestPrefix}index.html`;
              manifest.scope = manifestPrefix;
              if (Array.isArray(manifest.icons)) {
                manifest.icons = manifest.icons.map((icon: { src?: string }) => ({
                  ...icon,
                  src:
                    typeof icon.src === 'string'
                      ? icon.src.replace(/^\.\//, manifestPrefix)
                      : icon.src,
                }));
              }
              fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');
            }
          }
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
