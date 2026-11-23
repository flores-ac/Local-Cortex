import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    /** Bind IPv4 + IPv6 so both http://127.0.0.1:5174/ and http://localhost:5174/ reach the dev server (default localhost-only can miss 127.0.0.1 on some setups). */
    host: true,
    port: 5175,
    strictPort: false,
  },
});
