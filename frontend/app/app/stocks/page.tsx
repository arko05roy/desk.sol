import type { Metadata } from "next";
import { Suspense } from "react";
import { StocksTab, StocksTabSkeleton } from "@/components/app/StocksTab";

export const metadata: Metadata = { title: "Earn" };

export default function Stocks() {
  return (
    <Suspense fallback={<StocksTabSkeleton />}>
      <StocksTab />
    </Suspense>
  );
}
