import type { Metadata } from "next";
import { Suspense } from "react";
import { TradeTab, TradeTabSkeleton } from "@/components/app/TradeTab";

export const metadata: Metadata = { title: "Trade" };

export default function Trade() {
  return (
    <Suspense fallback={<TradeTabSkeleton />}>
      <TradeTab />
    </Suspense>
  );
}
