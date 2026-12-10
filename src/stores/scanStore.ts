import { create } from "zustand";
import type { ScanProgress } from "@/lib/blockScan";

/** How far the block scanner has read, for the vault being synced. */
export const useScanProgress = create<{
  progress: ScanProgress | null;
  set: (progress: ScanProgress | null) => void;
}>((set) => ({
  progress: null,
  set: (progress) => set({ progress }),
}));

/** True while the scanner is behind the tip: sync again soon. */
export const useScanBehind = () =>
  useScanProgress((s) => !!s.progress && s.progress.scannedTo < s.progress.tip);
