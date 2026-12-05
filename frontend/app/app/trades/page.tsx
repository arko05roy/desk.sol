import type { Metadata } from "next";
import { Suspense } from "react";
import { TradesScreen } from "@/components/app/TradesScreen";

export const metadata: Metadata = { title: "Your trades" };

export default function TradesPage() {
  return (
    <Suspense fallback={<div className="awrap" style={{ minHeight: "60vh" }} />}>
      <TradesScreen />
    </Suspense>
  );
}
