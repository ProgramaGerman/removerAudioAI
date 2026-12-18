import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {
      colors: {
        obsidian: "#050706",
        panel: "#0B110E",
        "panel-border": "#162920",
        "emerald-deep": "#064E3B",
        "emerald-hover": "#047857",
        "emerald-bright": "#10B981",
        "emerald-light": "#34D399",
        ink: "#F3F4F6",
        "ink-muted": "#9CA3AF",
      },
      boxShadow: {
        glow: "0 0 22px rgba(16, 185, 129, 0.3)",
      },
    },
  },
  plugins: [],
};

export default config;
