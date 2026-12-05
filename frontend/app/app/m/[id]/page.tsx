import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { EVENTS_ENABLED } from "@/components/app/hour-ui";
import { MomentScreen, MomentSkeleton } from "@/components/app/MomentScreen";

export const metadata: Metadata = { title: "Take a side" };

export default function MomentPage() {
  if (!EVENTS_ENABLED) notFound();
  return (
    <Suspense fallback={<MomentSkeleton />}>
      <MomentScreen />
    </Suspense>
  );
}
