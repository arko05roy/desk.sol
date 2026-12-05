import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AppNav, AppNavShell, ConnectDialog } from "@/components/app/AppNav";
import { WalletProvider } from "@/lib/wallet";
import "./app.css";

export const metadata: Metadata = {
  title: { default: "This hour · desk.sol", template: "%s · desk.sol" },
  description: "Hourly Up/Down and refunded trades on stocks and gold, settled on Solana every hour.",
};

export default function AppLayout({ children }: LayoutProps<"/app">) {
  return (
    <WalletProvider>
      <div className="app">
        <a href="#main" className="skip">
          Skip to content
        </a>
        <Suspense fallback={<AppNavShell />}>
          <AppNav />
        </Suspense>
        <main id="main">{children}</main>
        <footer className="afoot">
          <div className="afoot-in awrap">
            <span>desk.sol runs on Solana devnet with test USDC. Nothing here is real money. Every hour is resolved by desk.sol under its published rule.</span>
            <nav aria-label="Legal">
              <Link href="/terms">Terms</Link>
              <Link href="/privacy">Privacy</Link>
            </nav>
          </div>
        </footer>
        <ConnectDialog />
      </div>
    </WalletProvider>
  );
}
