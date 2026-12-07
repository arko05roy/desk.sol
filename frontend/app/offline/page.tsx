import { Caveat } from "next/font/google";
import { Offline } from "./Offline";

const hand = Caveat({ subsets: ["latin"], weight: ["600"], variable: "--font-hand" });

export const metadata = {
  title: "The app is asleep · desk.sol",
  description: "The desk.sol backend is offline because its creator ran out of free hosting. Watch the demo instead.",
};

export default function OfflinePage() {
  return (
    <div className={hand.variable}>
      <Offline />
    </div>
  );
}
