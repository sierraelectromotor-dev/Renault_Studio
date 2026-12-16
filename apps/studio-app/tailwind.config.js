/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        renault: {
          gold: '#EFDF00',
          amber: '#F59E0B',
          slate: '#0B0F17',
          panel: '#111827',
          card: '#161F30',
          border: '#253147',
        },
      },
      fontFamily: {
        mono: ['JetBrains Mono', 'Fira Code', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [],
};
