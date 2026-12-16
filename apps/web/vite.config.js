import { createRequire } from 'node:module'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { getConnectableHost } from './shared/networkHosts.js'
import { precompressAssetsPlugin } from './scripts/precompress-assets.mjs'

// The client shows the installed package version so it can be compared against the
// version the server process is actually running. Reading package.json here and
// injecting it keeps the frontend free of imports that reach outside src/.
const pkg = createRequire(import.meta.url)('./package.json')

export default defineConfig(({ mode }) => {
  // Load env file based on `mode` in the current working directory.
  const env = loadEnv(mode, process.cwd(), '')

  // naru: bind the dev server to IPv4 loopback only (PLAN D6). `localhost` could
  // resolve to ::1 alone, so the address is used as configured.
  const configuredHost = env.HOST || '127.0.0.1'
  const host = configuredHost
  
  const proxyHost = getConnectableHost(configuredHost)
  // TODO: Remove support for legacy PORT variables in all locations in a future major release, leaving only SERVER_PORT.
  const serverPort = env.SERVER_PORT || env.PORT || 3001

  return {
    // naru (startup-speed S4): .br/.gz copies of the built assets for the server to send.
    plugins: [react(), precompressAssetsPlugin()],
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version)
    },
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
        '@shared': fileURLToPath(new URL('./shared', import.meta.url))
      }
    },
    server: {
      host,
      port: parseInt(env.VITE_PORT) || 5173,
      proxy: {
        '/api': `http://${proxyHost}:${serverPort}`,
        // naru: the desktop app checks a computer's server here before opening it.
        '/health': `http://${proxyHost}:${serverPort}`,
        '/ws': {
          target: `ws://${proxyHost}:${serverPort}`,
          ws: true
        },
        '/shell': {
          target: `ws://${proxyHost}:${serverPort}`,
          ws: true
        },
        '/plugin-ws': {
          target: `ws://${proxyHost}:${serverPort}`,
          ws: true
        },
        // naru (M13): the live browser tab view.
        '/browser-live': {
          target: `ws://${proxyHost}:${serverPort}`,
          ws: true
        },
        // naru (M17 §15.5): the desktop browser pane's localhost tunnel.
        '/side-view-tunnel': {
          target: `ws://${proxyHost}:${serverPort}`,
          ws: true
        },
        '/side-view-pane': {
          target: `ws://${proxyHost}:${serverPort}`,
          ws: true
        }
      }
    },
    build: {
      outDir: 'dist',
      // naru (startup-speed S7): the precompress plugin keeps the last few builds' assets
      // (screens opened before a deploy still load their parts) and removes older ones.
      emptyOutDir: false,
      chunkSizeWarningLimit: 1000,
      rollupOptions: {
        output: {
          // naru (startup-speed S7): by package path rather than a list of entry
          // modules. With a list, React's jsx-runtime (wrapped for CommonJS) and
          // two Babel helpers landed in vendor-codemirror, their first importer,
          // and every first screen preloaded the 640 KB editor bundle for them.
          manualChunks(id) {
            const normalized = id.replace(/\\/g, '/')
            if (/jsx-runtime|\/node_modules\/(react|react-dom|react-router|react-router-dom|scheduler|@babel\/runtime)\//.test(normalized)) {
              return 'vendor-react'
            }
            if (/\/node_modules\/(@codemirror|@lezer|@uiw\/react-codemirror|@uiw\/codemirror-[^/]+|@replit\/codemirror-[^/]+|style-mod|crelt|w3c-keyname|@marijn)\//.test(normalized)) {
              return 'vendor-codemirror'
            }
            if (normalized.includes('/node_modules/@xterm/')) {
              return 'vendor-xterm'
            }
            return undefined
          }
        }
      }
    }
  }
})
