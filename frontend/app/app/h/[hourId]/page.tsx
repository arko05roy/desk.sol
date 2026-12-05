import type { Metadata } from "next";
import { Suspense } from "react";
import { HourScreen, HourSkeleton } from "@/components/app/HourScreen";

export const metadata: Metadata = { title: "Take a side" };

export default function HourPage() {
  return (
    <Suspense fallback={<HourSkeleton />}>
      <HourScreen />
    </Suspense>
  );
}
