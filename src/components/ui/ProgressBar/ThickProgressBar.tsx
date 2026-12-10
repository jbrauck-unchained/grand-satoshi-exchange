/**
 * Grand Exchange offer bar: yellow while an offer is in progress, green
 * when it completes, red when it was aborted. An animated bar has a light
 * sweeping across it to show it's waiting on the network.
 *
 * A `full` bar is all yellow from the start (a transaction in the mempool)
 * and fills in green as `value` approaches `max` (confirmations).
 */

export interface ThickProgressBarProps {
  value: number;
  max: number;
  tone: "pending" | "complete" | "aborted";
  animated?: boolean;
  full?: boolean;
  label?: string;
  height?: number;
}

const FILL = {
  pending: "var(--ge-progress-pending)",
  complete: "var(--ge-progress-fill)",
  aborted: "var(--ge-progress-aborted)",
};

/** Keep a sliver of colour on a partial bar that has started but not moved. */
const MIN_ANIMATED_PERCENT = 6;

const layer = (width: number, color: string) => (
  <div
    style={{
      position: "absolute",
      inset: 0,
      width: `${width}%`,
      backgroundColor: color,
      transition: "width 0.6s ease-out, background-color 0.4s ease-out",
      boxShadow: "inset 0 -3px 0 rgba(0, 0, 0, 0.3)",
    }}
  />
);

export function ThickProgressBar({
  value,
  max,
  tone,
  animated = false,
  full = false,
  label,
  height = 18,
}: ThickProgressBarProps) {
  let percent = max > 0 ? Math.min((value / max) * 100, 100) : 0;
  if (animated && !full) percent = Math.max(percent, MIN_ANIMATED_PERCENT);

  return (
    <div style={{ width: "100%" }}>
      <div
        role="progressbar"
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-label={label}
        style={{
          width: "100%",
          height: `${height}px`,
          backgroundColor: "var(--ge-progress-bg)",
          border: "2px solid var(--inv-slot-border)",
          borderRadius: "2px",
          position: "relative",
          overflow: "hidden",
        }}
      >
        {full && tone === "pending" ? (
          <>
            {layer(100, FILL.pending)}
            {percent > 0 && layer(percent, FILL.complete)}
          </>
        ) : (
          layer(percent, FILL[tone])
        )}
        {animated && (
          <div
            className="ge-shimmer"
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              width: "40%",
              background:
                "linear-gradient(90deg, transparent, rgba(255, 245, 180, 0.5), transparent)",
              animation: "geShimmer 1.6s linear infinite",
            }}
          />
        )}
      </div>
      {label && (
        <div
          style={{
            color: "var(--osrs-text-white)",
            fontSize: "11px",
            marginTop: "4px",
            textAlign: "center",
            textShadow: "1px 1px 0 #000",
          }}
        >
          {label}
        </div>
      )}
    </div>
  );
}
