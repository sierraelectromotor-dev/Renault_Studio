/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        renault: {
          gold: 'rgb(var(--rs-gold) / <alpha-value>)',
          amber: 'rgb(var(--rs-amber) / <alpha-value>)',
          slate: 'rgb(var(--rs-slate) / <alpha-value>)',
          panel: 'rgb(var(--rs-panel) / <alpha-value>)',
          card: 'rgb(var(--rs-card) / <alpha-value>)',
          border: 'rgb(var(--rs-border) / <alpha-value>)',
        },
      },
      fontFamily: {
        sans: [
          'Segoe UI Variable Text',
          'Inter',
          'Segoe UI',
          'Roboto',
          'system-ui',
          '-apple-system',
          'sans-serif',
        ],
        mono: ['Cascadia Mono', 'JetBrains Mono', 'Fira Code', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [],
};
