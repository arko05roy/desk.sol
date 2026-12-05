import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Calendar, CalendarSkeleton } from "@/components/app/Calendar";
import { EVENTS_ENABLED } from "@/components/app/hour-ui";

export const metadata: Metadata = { title: "Earnings" };

/** v1 earnings moments, kept behind NEXT_PUBLIC_EVENTS_ENABLED=1 (PRD v2 §8). */
export default function Earnings() {
  if (!EVENTS_ENABLED) notFound();
  return (
    <Suspense fallback={<CalendarSkeleton />}>
      <Calendar />
    </Suspense>
  );
}
