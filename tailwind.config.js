/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./lib/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        ink: {
          DEFAULT: '#0F172A',
          secondary: '#475569',
          muted: '#94A3B8',
        },
        surface: { DEFAULT: '#FFFFFF', subtle: '#F8FAFC' },
        border: '#E2E8F0',
        'sky-tint': '#EFF6FF',
        'blue-soft': '#EFF6FF',
        'blue-surface': '#DBEAFE',
        'blue-border': '#93C5FD',
        'blue-accent': '#2563EB',
        'semantic-red': { DEFAULT: '#DC2626', soft: '#FEF2F2', border: '#FECACA' },
        'semantic-orange': { DEFAULT: '#EA580C', soft: '#FFF7ED', border: '#FED7AA' },
        'semantic-yellow': { DEFAULT: '#CA8A04', soft: '#FEFCE8', border: '#FEF08A' },
        'semantic-green': { DEFAULT: '#059669', soft: '#ECFDF5', border: '#A7F3D0' },
        // Aliases used by sections that still reference the previous palette.
        slate: { DEFAULT: '#475569', light: '#64748B', dark: '#334155' },
        mist: { DEFAULT: '#E2E8F0', light: '#F8FAFC', dark: '#CBD5E1' },
        paper: { DEFAULT: '#FFFFFF', pure: '#FFFFFF', dark: '#F8FAFC', warm: '#EFF6FF' },
        orange: { DEFAULT: '#EA580C', hover: '#C2410C', light: '#FFF7ED' },
        lime: { DEFAULT: '#059669', hover: '#047857', light: '#ECFDF5' },
      },
      fontFamily: {
        display: ['var(--font-satoshi)', 'system-ui', '-apple-system', 'sans-serif'],
        sans: ['var(--font-inter)', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
      },
      boxShadow: {
        'tp-card': '0 1px 2px rgba(15, 23, 42, 0.04)',
        'tp-lift': '0 8px 24px rgba(15, 23, 42, 0.06)',
      },
    },
  },
  plugins: [],
}
