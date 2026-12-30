import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';

function mediaScannerPlugin() {
  const scan = () => {
    const root = process.cwd();
    const manifestPath = path.resolve(root, 'src/constants/discoveredAssets.json');
    const items = [];
    const seen = new Set();

    const scanDirectory = (dirPath, publicUrlPrefix) => {
      if (!fs.existsSync(dirPath)) return;
      try {
        const entries = fs.readdirSync(dirPath, { withFileTypes: true });
        for (const entry of entries) {
          const fullPath = path.join(dirPath, entry.name);
          if (entry.isDirectory()) {
            scanDirectory(fullPath, `${publicUrlPrefix}/${entry.name}`);
          } else if (entry.isFile()) {
            const ext = path.extname(entry.name).toLowerCase();
            const isImg = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif'].includes(ext);
            const isVid = ['.webm', '.mp4', '.mov'].includes(ext);
            if (isImg || isVid) {
              const lower = entry.name.toLowerCase();
              if (seen.has(lower)) continue;
              seen.add(lower);

              const baseName = path.basename(entry.name, ext);
              const cleanId = `${isVid ? 'webm' : 'extra'}-${baseName.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`;
              items.push({
                id: cleanId,
                name: baseName.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
                url: `${publicUrlPrefix}/${entry.name}`,
                mediaType: isVid ? 'video' : 'image',
              });
            }
          }
        }
      } catch (err) {
        console.warn('[mediaScannerPlugin] Scan error:', dirPath, err.message);
      }
    };

    // 1. Scan only the trimmed 4-track showcase & Drive-In folders in public/assets-bg
    scanDirectory(path.resolve(root, 'public/assets-bg/excavating'), './assets-bg/excavating');
    scanDirectory(path.resolve(root, 'public/assets-bg/eighth-sphere'), './assets-bg/eighth-sphere');
    scanDirectory(path.resolve(root, 'public/assets-bg/high-roller'), './assets-bg/high-roller');
    scanDirectory(path.resolve(root, 'public/assets-bg/radiator-hum'), './assets-bg/radiator-hum');
    scanDirectory(path.resolve(root, 'public/assets-bg/synchro-vox'), './assets-bg/synchro-vox');
    scanDirectory(path.resolve(root, 'public/assets-bg/drive-in'), './assets-bg/drive-in');
    scanDirectory(path.resolve(root, 'public/assets-bg/puppet-man'), './assets-bg/puppet-man');
    scanDirectory(path.resolve(root, 'public/assets-bg/iz-midnight'), './assets-bg/iz-midnight');

    try {
      fs.writeFileSync(manifestPath, JSON.stringify(items, null, 2), 'utf-8');
      console.log(`[mediaScannerPlugin] Discovered ${items.length} curated media items`);
    } catch (err) {
      console.warn('[mediaScannerPlugin] Could not write discoveredAssets.json:', err.message);
    }

    // Ensure ffmpeg.exe is copied into src-tauri and resources so Tauri finds it instantly
    const ffmpegSrc = path.resolve(root, 'node_modules/ffmpeg-static/ffmpeg.exe');
    if (fs.existsSync(ffmpegSrc)) {
      const tauriDirs = [
        path.resolve(root, 'src-tauri'),
        path.resolve(root, 'src-tauri/resources'),
      ];
      for (const d of tauriDirs) {
        try {
          if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
          const target = path.join(d, 'ffmpeg.exe');
          if (!fs.existsSync(target) || fs.statSync(target).size !== fs.statSync(ffmpegSrc).size) {
            fs.copyFileSync(ffmpegSrc, target);
            console.log(`[mediaScannerPlugin] Synced ffmpeg.exe to ${target}`);
          }
        } catch (_) {}
      }
    }
  };

  // Run scan immediately when config loads
  scan();

  return {
    name: 'media-scanner-plugin',
    buildStart() {
      scan();
    },
    configureServer(server) {
      scan();
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [mediaScannerPlugin(), react()],

  build: {
    // Raise chunk warning threshold — video/audio assets can be large
    chunkSizeWarningLimit: 1000,
  },
});
