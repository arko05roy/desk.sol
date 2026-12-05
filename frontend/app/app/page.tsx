import { Suspense } from "react";
import { Timeline, TimelinePageSkeleton } from "@/components/app/Timeline";

export default function ThisHour() {
  return (
    <Suspense fallback={<TimelinePageSkeleton />}>
      <Timeline />
    </Suspense>
  );
}
