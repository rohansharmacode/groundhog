import type { ReactNode } from "react";

export const metadata = { title: "Groundhog · backtest console", description: "Backtesting for AI agents on a frozen web." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
