import type { Metadata } from "next";
import { Suspense } from "react";
import { TradeScreen, TradeSkeleton } from "@/components/app/TradeScreen";

export const metadata: Metadata = { title: "Your trade" };

export default function TradePage() {
  return (
    <Suspense fallback={<TradeSkeleton />}>
      <TradeScreen />
    </Suspense>
  );
}
