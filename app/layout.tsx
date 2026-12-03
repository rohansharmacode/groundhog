import type { ReactNode } from "react";
import localFont from "next/font/local";

// Fonts are self-hosted (OFL, from Fontsource) so the build does not fetch from Google Fonts.
const serif = localFont({
  src: [
    { path: "./fonts/instrument-serif-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/instrument-serif-latin-400-italic.woff2", weight: "400", style: "italic" },
  ],
  variable: "--font-serif", display: "swap",
});
const sans = localFont({
  src: [
    { path: "./fonts/red-hat-text-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/red-hat-text-latin-500-normal.woff2", weight: "500", style: "normal" },
    { path: "./fonts/red-hat-text-latin-600-normal.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-sans", display: "swap",
});
const mono = localFont({
  src: [
    { path: "./fonts/red-hat-mono-latin-400-normal.woff2", weight: "400", style: "normal" },
    { path: "./fonts/red-hat-mono-latin-500-normal.woff2", weight: "500", style: "normal" },
  ],
  variable: "--font-mono", display: "swap",
});

export const metadata = { title: "Groundhog · backtest console", description: "Backtesting for AI agents on a frozen web." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${serif.variable} ${sans.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
