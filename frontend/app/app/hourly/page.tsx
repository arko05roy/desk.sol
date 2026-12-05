import type { Metadata } from "next";
import { Suspense } from "react";
import { Timeline, TimelinePageSkeleton } from "@/components/app/Timeline";

export const metadata: Metadata = { title: "Hourly" };

export default function Hourly() {
  return (
    <Suspense fallback={<TimelinePageSkeleton />}>
      <Timeline />
    </Suspense>
  );
}
