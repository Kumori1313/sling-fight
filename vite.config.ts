import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const url = env.VITE_SUPABASE_URL;
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY;
  const connect = ["'self'"];
  if (url || key) {
    const backend = new URL(url);
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(backend.hostname);
    const legacy = (() => {
      try { return JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role === 'anon'; }
      catch { return false; }
    })();
    if ((!key?.startsWith('sb_publishable_') && !legacy) ||
      (backend.protocol !== 'https:' && !(local && backend.protocol === 'http:')) ||
      backend.username || backend.password || backend.search || backend.hash) {
      throw new Error('Use the Game Hub URL and a browser-safe Supabase publishable key.');
    }
    connect.push(backend.origin, backend.origin.replace(/^http/, 'ws'));
  }
  if (command === 'serve') connect.push('ws://127.0.0.1:5183');
  const policy = [
    "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "worker-src 'self'",
    "style-src 'self'", "img-src 'self' blob: data:", `connect-src ${connect.join(' ')}`,
    "object-src 'none'", "base-uri 'none'", "form-action 'none'",
  ].join('; ');
  return {
    base: '/sling-fight/',
    server: { host: '127.0.0.1', port: 5183, strictPort: true },
    plugins: [{
      name: 'game-csp',
      transformIndexHtml: {
        order: 'post',
        handler: () => [
          { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' },
          { tag: 'meta', attrs: { name: 'referrer', content: 'no-referrer' }, injectTo: 'head-prepend' },
        ],
      },
    }],
  };
});
