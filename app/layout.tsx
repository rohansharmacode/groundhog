import type { ReactNode } from "react";
import { IBM_Plex_Mono, Instrument_Serif, Red_Hat_Text } from "next/font/google";

const serif = Instrument_Serif({ weight: "400", style: ["normal", "italic"], subsets: ["latin"], variable: "--font-serif", display: "swap" });
const sans = Red_Hat_Text({ weight: ["400", "500", "600"], subsets: ["latin"], variable: "--font-sans", display: "swap" });
const mono = IBM_Plex_Mono({ weight: ["300", "400", "500", "600"], subsets: ["latin"], variable: "--font-mono", display: "swap" });

export const metadata = { title: "Groundhog · backtest console", description: "Backtesting for AI agents on a frozen web." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${serif.variable} ${sans.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
