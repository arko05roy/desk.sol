import { Suspense } from "react";
import { Calendar, CalendarSkeleton } from "@/components/app/Calendar";

export default function ThisWeek() {
  return (
    <Suspense fallback={<CalendarSkeleton />}>
      <Calendar />
    </Suspense>
  );
}
