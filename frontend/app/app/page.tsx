import { redirect } from "next/navigation";

/** Trade is the home of the app; earnings moments are paused (2026-12-06). */
export default function AppHome() {
  redirect("/app/trade");
}
