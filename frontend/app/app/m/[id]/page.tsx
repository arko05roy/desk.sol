import type { Metadata } from "next";
import { Suspense } from "react";
import { MomentScreen, MomentSkeleton } from "@/components/app/MomentScreen";

export const metadata: Metadata = { title: "Take a side" };

export default function MomentPage() {
  return (
    <Suspense fallback={<MomentSkeleton />}>
      <MomentScreen />
    </Suspense>
  );
}
