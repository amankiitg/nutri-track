import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Bucket, PeriodBucket } from "@/lib/trends";
import { axisWidth, bucketTick } from "@/lib/trends";

/**
 * Daily (or weekly) calories as bars, with the target drawn across them.
 *
 * The target is a per-bucket line rather than a single horizontal reference line. A
 * target only changes when the profile is saved or a weight refresh lands, so for most
 * periods the two are identical — but when it does change, one flat line would assert a
 * target that was never in force, and the days on one side of the change would look
 * wrong when they were not.
 *
 * Bars are coloured by their own status: over-target buckets are the ones worth seeing at
 * a glance, and the colour comes from the database's own verdict rather than from the
 * chart re-deriving it.
 */
export function CalorieBars({
  buckets,
  bucket,
  excluded = null,
}: {
  buckets: PeriodBucket[];
  bucket: Bucket;
  /** The day drawn but not counted, or null. Marked on the axis and named under the chart. */
  excluded?: string | null;
}) {
  const chartData = buckets.map((entry) => ({
    bucketStart: entry.bucket_start,
    // A bucket that contains the excluded day is the one still being lived in. The star is the only
    // honest thing to put on it: its bar is low because the day is not over, and a reader who is not
    // told that sees a bad day.
    inProgress: excluded !== null && entry.bucket_start <= excluded && excluded <= entry.bucket_end,
    tick: bucketTick(entry.bucket_start, bucket),
    calories: Math.round(entry.calories),
    target: entry.target_calories === null ? null : Math.round(entry.target_calories),
    status: entry.status,
    logged: entry.meal_count > 0,
  }));

  const labelled = chartData.map((entry) =>
    entry.inProgress ? { ...entry, tick: `${entry.tick}*` } : entry,
  );

  // One target for the whole period is drawn as a reference line, which spans the plot however
  // many bars there are. The per-bucket line is only for the case it exists for: a target that
  // changed inside the period. A single-point step line covers no width, which is how a one-day
  // period ended up with a dot where the target should be.
  const targets = chartData.flatMap((entry) => (entry.target === null ? [] : [entry.target]));
  const flatTarget =
    targets.length > 0 && targets.every((target) => target === targets[0])
      ? (targets[0] ?? null)
      : null;

  // Both series: the target line can sit above every bar, and its label has to fit too.
  const yAxisWidth = axisWidth([
    ...chartData.map((entry) => entry.calories),
    ...chartData.map((entry) => entry.target ?? 0),
  ]);

  return (
    <div className="space-y-1">
      <div className="h-56 w-full">
        <ResponsiveContainer width="100%" height="100%">
          {/* ComposedChart, not BarChart. A `Line` inside a `BarChart` is accepted by the
              type definitions and silently not drawn, so the target simply would not
              appear — which is how this shipped for one round of review. */}
          <ComposedChart data={labelled} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--border)" />
            <XAxis
              dataKey="tick"
              tickLine={false}
              axisLine={false}
              minTickGap={16}
              tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={yAxisWidth}
              tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
            />
            <Tooltip
              cursor={{ fill: "var(--secondary)", opacity: 0.4 }}
              contentStyle={{
                background: "var(--card)",
                border: "1px solid var(--border)",
                borderRadius: "0.75rem",
                fontSize: "0.75rem",
              }}
              labelFormatter={(label) => String(label)}
              formatter={(value, name) => [
                value === null
                  ? "not logged"
                  : `${Math.round(Number(value)).toLocaleString()} kcal`,
                name === "calories" ? "Eaten" : "Target",
              ]}
            />
            <Bar dataKey="calories" radius={[3, 3, 0, 0]} isAnimationActive={false}>
              {labelled.map((entry) => (
                <Cell
                  key={entry.bucketStart}
                  fill={entry.status === "over" ? "var(--destructive)" : "var(--chart-1)"}
                  // A bucket nobody logged is drawn in the grid colour rather than at zero
                  // height, so "nothing eaten" and "ate nothing" do not look identical.
                  opacity={entry.logged ? 1 : 0.25}
                />
              ))}
            </Bar>
            {flatTarget === null ? null : (
              <ReferenceLine
                y={flatTarget}
                stroke="var(--muted-foreground)"
                strokeWidth={2}
                strokeDasharray="4 3"
                ifOverflow="extendDomain"
              />
            )}
            {flatTarget !== null && labelled.length < 2 ? null : (
              <Line
                type="stepAfter"
                dataKey="target"
                stroke="var(--muted-foreground)"
                strokeWidth={2}
                strokeDasharray="4 3"
                dot={false}
                connectNulls
                isAnimationActive={false}
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {excluded === null ? null : (
        <p className="text-[11px] leading-tight text-muted-foreground">
          * Today is still in progress. It is drawn here and left out of the figures above.
        </p>
      )}
    </div>
  );
}
