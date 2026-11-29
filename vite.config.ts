import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
  base: './',
  plugins: [
    svelte(),
    {
      name: 'githago-dev-csp',
      apply: 'serve',
      transformIndexHtml(html) {
        // Vite injects styles and connects to its hot-reload socket in development.
        return html.replace("style-src 'self';", "style-src 'self' 'unsafe-inline';")
          .replace('connect-src https://api.github.com;', 'connect-src https://api.github.com ws: wss:;');
      }
    }
  ]
});
