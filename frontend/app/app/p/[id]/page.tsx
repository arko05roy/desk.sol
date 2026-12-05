import type { Metadata } from "next";
import { Suspense } from "react";
import { PositionScreen, PositionSkeleton } from "@/components/app/PositionScreen";

export const metadata: Metadata = { title: "Your trade" };

export default function PositionPage() {
  return (
    <Suspense fallback={<PositionSkeleton />}>
      <PositionScreen />
    </Suspense>
  );
}
