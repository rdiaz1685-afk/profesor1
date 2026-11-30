import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// Configuración optimizada para Vercel Deploy
export default defineConfig(({ mode }) => {
  // Lee variables de .env / .env.local y del entorno de Vercel.
  // Acepta API_KEY o GEMINI_API_KEY (sin espacios al inicio/final).
  const env = loadEnv(mode, process.cwd(), '');
  const apiKey = (env.API_KEY || env.GEMINI_API_KEY || '').trim();
  const model = (env.GEMINI_MODEL || '').trim();

  return {
    plugins: [react()],
    define: {
      'process.env.API_KEY': JSON.stringify(apiKey),
      'process.env.GEMINI_MODEL': JSON.stringify(model)
    },
    build: {
      outDir: 'dist',
      sourcemap: false,
      target: 'esnext',
      commonjsOptions: {
        transformMixedEsModules: true, // Crucial para @google/genai
        include: [/node_modules/]
      }
    }
  };
});
