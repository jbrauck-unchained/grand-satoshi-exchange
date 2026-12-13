import { create } from "zustand";
import type { ScanProgress } from "@/lib/blockScan";

/** The block scanner of the vault being synced: progress and live status. */
export const useScanProgress = create<{
  progress: ScanProgress | null;
  /** The explorer is pushing the vault's activity. */
  live: boolean;
  /** Bumped when activity arrives between syncs. */
  activity: number;
  set: (progress: ScanProgress | null) => void;
  setLive: (live: boolean) => void;
  bump: () => void;
}>((set) => ({
  progress: null,
  live: false,
  activity: 0,
  set: (progress) => set({ progress }),
  setLive: (live) => set({ live }),
  bump: () => set((s) => ({ activity: s.activity + 1 })),
}));

/** True while the scanner is behind the tip: sync again soon. */
export const useScanBehind = () =>
  useScanProgress((s) => !!s.progress && s.progress.scannedTo < s.progress.tip);
