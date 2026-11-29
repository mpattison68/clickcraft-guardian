import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AppShell } from "@/components/monitor/AppShell";
import { StatusPill } from "@/components/monitor/StatusPill";
import { SummaryCard } from "@/components/monitor/SummaryCard";
import { apiGet } from "@/lib/api";
import { bytes, dateTime, duration, percent } from "@/lib/format";

export const Route = createFileRoute("/vps")({
  head: () => ({
    meta: [
      { title: "VPS Health — ClickCraft Site Monitor" },
      {
        name: "description",
        content:
          "CPU, memory, disk, load and Docker container health for the ClickCraft Hostinger VPS.",
      },
      { name: "robots", content: "noindex, nofollow" },
      { property: "og:title", content: "VPS Health — ClickCraft Site Monitor" },
      { property: "og:description", content: "Server resource usage and Docker container status." },
    ],
  }),
  component: VpsPage,
});

interface VpsResponse {
  current: {
    id: string;
    collected_at?: string;
    uptime_seconds: number | null;
    cpu_percent: string | number | null;
    cpu_work_percent: string | null;
    cpu_steal_percent: string | null;
    cpu_iowait_percent: string | null;
    load1: string | number | null;
    mem_total_bytes: number | null;
    mem_used_bytes: number | null;
    mem_percent: string | number | null;
    swap_total_bytes: number | null;
    swap_used_bytes: number | null;
    disk_total_bytes: number | null;
    disk_used_bytes: number | null;
    disk_percent: string | number | null;
  } | null;
  history: Array<{
    id: string;
    collected_at: string;
    cpu_percent: string | null;
    cpu_work_percent: string | null;
    cpu_steal_percent: string | null;
    cpu_iowait_percent: string | null;
    mem_percent: string | null;
    disk_percent: string | null;
    has_process_snapshot: boolean;
  }>;
  events: Array<{
    occurred_at: string;
    kind: "alert" | "container";
    label: string;
    detail: string;
  }>;
  containers: Array<{
    container_id: string;
    name: string;
    state: string | null;
    status_text: string | null;
    health: string | null;
    restart_count: number | null;
    started_at: string | null;
  }>;
  dockerEnabled: boolean;
  thresholds: {
    cpuWarn: number;
    cpuCritical: number;
    memWarn: number;
    memCritical: number;
    diskWarn: number;
    diskCritical: number;
  };
}

interface ProcessSnapshot {
  collected_at: string;
  top_processes: Array<{
    pid: number;
    name: string;
    cpuPercent: number;
    containerId: string | null;
    containerName: string | null;
  }> | null;
}

function tone(value: number | null, warn: number, critical: number) {
  if (value === null) return "neutral" as const;
  if (value >= critical) return "critical" as const;
  if (value >= warn) return "warning" as const;
  return "healthy" as const;
}

function VpsPage() {
  const [range, setRange] = useState("24h");
  const [selectedSample, setSelectedSample] = useState<string>();
  const vps = useQuery({
    queryKey: ["vps", range],
    queryFn: () => apiGet<VpsResponse>(`/vps?range=${range}`),
    refetchInterval: 60_000,
  });

  const c = vps.data?.current;
  const t = vps.data?.thresholds;
  const num = (v: string | number | null | undefined) =>
    v === null || v === undefined ? null : Number(v);
  const chart = (vps.data?.history ?? []).map((sample) => ({
    id: sample.id,
    time: Date.parse(sample.collected_at),
    work: num(sample.cpu_work_percent),
    steal: num(sample.cpu_steal_percent),
    ioWait: num(sample.cpu_iowait_percent),
    legacyCpu: sample.cpu_work_percent === null ? num(sample.cpu_percent) : null,
    mem: num(sample.mem_percent),
    disk: num(sample.disk_percent),
  }));
  const events = vps.data?.events ?? [];
  const sampleId = selectedSample ?? c?.id;
  const snapshot = useQuery({
    queryKey: ["vps-sample", sampleId],
    queryFn: () => apiGet<ProcessSnapshot>(`/vps/samples/${sampleId}`),
    enabled: Boolean(sampleId),
    staleTime: 60_000,
  });
  const tick = (time: number) =>
    new Date(time).toLocaleString(
      undefined,
      range === "1h" || range === "24h"
        ? { hour: "2-digit", minute: "2-digit", hour12: false }
        : { month: "short", day: "numeric" },
    );
  const tooltipStyle = {
    background: "var(--color-card)",
    border: "1px solid var(--color-border)",
    fontSize: 12,
  };

  return (
    <AppShell
      title="VPS Health"
      actions={
        <div className="flex gap-1 text-xs">
          {["1h", "24h", "7d", "30d"].map((r) => (
            <button
              key={r}
              aria-pressed={range === r}
              onClick={() => {
                setRange(r);
                setSelectedSample(undefined);
              }}
              className={`rounded px-2 py-1 ${range === r ? "bg-accent text-accent-foreground" : "text-muted-foreground"}`}
            >
              {r}
            </button>
          ))}
        </div>
      }
    >
      {vps.isError && (
        <p role="alert" className="mb-3 text-sm">
          Could not refresh VPS diagnostics.
        </p>
      )}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <SummaryCard label="Host uptime" value={duration(c?.uptime_seconds ?? null)} />
        <SummaryCard
          label="CPU alert metric"
          value={percent(num(c?.cpu_percent))}
          tone={tone(num(c?.cpu_percent), t?.cpuWarn ?? 80, t?.cpuCritical ?? 95)}
          hint="Includes CPU steal"
        />
        <SummaryCard
          label="CPU execution"
          value={percent(num(c?.cpu_work_percent))}
          hint={`Load ${num(c?.load1)?.toFixed(2) ?? "—"}`}
        />
        <SummaryCard
          label="CPU steal"
          value={percent(num(c?.cpu_steal_percent))}
          hint="vCPU time withheld by host"
        />
        <SummaryCard
          label="Memory"
          value={percent(num(c?.mem_percent))}
          tone={tone(num(c?.mem_percent), t?.memWarn ?? 80, t?.memCritical ?? 90)}
          hint={`${bytes(c?.mem_used_bytes)} of ${bytes(c?.mem_total_bytes)}`}
        />
        <SummaryCard
          label="Disk (root)"
          value={percent(num(c?.disk_percent))}
          tone={tone(num(c?.disk_percent), t?.diskWarn ?? 80, t?.diskCritical ?? 90)}
          hint={`${bytes(c?.disk_used_bytes)} of ${bytes(c?.disk_total_bytes)}`}
        />
      </div>

      {c?.swap_total_bytes ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Swap: {bytes(c.swap_used_bytes)} of {bytes(c.swap_total_bytes)} used.
        </p>
      ) : null}

      <div className="panel mt-4 p-4">
        <h2 className="text-sm font-medium">CPU breakdown</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Select a point to inspect its busiest processes. Orange dashed markers show CPU alerts.
        </p>
        {chart.length < 2 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            Waiting for CPU samples.
          </p>
        ) : (
          <div className="mt-3 h-72">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={chart}
                onClick={(point) => {
                  const sample = chart.find((entry) => entry.time === Number(point?.activeLabel));
                  if (sample) setSelectedSample(sample.id);
                }}
              >
                <CartesianGrid stroke="var(--color-border)" vertical={false} />
                <XAxis
                  dataKey="time"
                  type="number"
                  scale="time"
                  domain={["dataMin", "dataMax"]}
                  tickFormatter={tick}
                  tick={{ fontSize: 10 }}
                  minTickGap={45}
                />
                <YAxis domain={[0, 100]} unit="%" tick={{ fontSize: 10 }} />
                <Tooltip
                  labelFormatter={(time) => dateTime(new Date(Number(time)).toISOString())}
                  contentStyle={tooltipStyle}
                />
                <Legend />
                {events
                  .filter((event) => event.label.startsWith("vps:CPU:"))
                  .map((event) => (
                    <ReferenceLine
                      key={event.occurred_at}
                      x={Date.parse(event.occurred_at)}
                      stroke="var(--color-chart-3)"
                      strokeDasharray="4 4"
                    />
                  ))}
                <Line
                  name="CPU execution"
                  dataKey="work"
                  stroke="var(--color-chart-1)"
                  dot={false}
                  strokeWidth={2}
                />
                <Line
                  name="CPU steal"
                  dataKey="steal"
                  stroke="var(--color-chart-3)"
                  dot={false}
                  strokeWidth={2}
                />
                <Line
                  name="I/O wait"
                  dataKey="ioWait"
                  stroke="var(--color-chart-2)"
                  dot={false}
                  strokeWidth={2}
                />
                {chart.some((sample) => sample.legacyCpu !== null) && (
                  <Line
                    name="Legacy CPU (includes steal)"
                    dataKey="legacyCpu"
                    stroke="var(--color-muted-foreground)"
                    strokeDasharray="4 4"
                    dot={false}
                  />
                )}
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <section className="panel overflow-hidden p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-medium">Busiest processes</h2>
            <select
              aria-label="Process snapshot"
              value={selectedSample ?? ""}
              onChange={(event) => setSelectedSample(event.target.value || undefined)}
              className="max-w-full rounded border border-border bg-card px-2 py-1 text-xs"
            >
              <option value="">Latest sample</option>
              {vps.data?.history
                .filter((sample) => sample.has_process_snapshot || sample.id === selectedSample)
                .slice()
                .reverse()
                .map((sample) => (
                  <option key={sample.id} value={sample.id}>
                    {dateTime(sample.collected_at)}
                  </option>
                ))}
            </select>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Share of total VPS CPU capacity
            {snapshot.data ? ` · ${dateTime(snapshot.data.collected_at)}` : ""}.
          </p>
          {snapshot.isError ? (
            <p role="alert" className="mt-4 text-sm">
              Could not load that process sample.
            </p>
          ) : snapshot.isFetching && !snapshot.data ? (
            <p className="mt-4 text-sm text-muted-foreground">Loading process sample…</p>
          ) : !snapshot.data?.top_processes?.length ? (
            <p className="mt-4 text-sm text-muted-foreground">
              No process activity recorded for this sample.
            </p>
          ) : (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr>
                    <th className="pb-2">Process</th>
                    <th className="pb-2">Container</th>
                    <th className="pb-2 text-right">CPU</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.data.top_processes.map((process) => (
                    <tr className="border-t border-border" key={process.pid}>
                      <td className="py-2 pr-3">
                        {process.name}{" "}
                        <span className="text-xs text-muted-foreground">#{process.pid}</span>
                      </td>
                      <td className="pr-3">
                        {process.containerName ?? process.containerId ?? "—"}
                      </td>
                      <td className="numeric text-right">{percent(process.cpuPercent)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="panel p-4">
          <h2 className="text-sm font-medium">VPS timeline</h2>
          {events.length === 0 ? (
            <p className="mt-4 text-sm text-muted-foreground">
              No delivered alerts or observed container starts in this range.
            </p>
          ) : (
            <ul className="mt-2 max-h-72 divide-y divide-border overflow-y-auto">
              {events.map((event) => (
                <li className="py-2 text-sm" key={JSON.stringify(event)}>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                    <span>{event.kind === "alert" ? "Resource alert" : event.label}</span>
                    <time className="text-xs text-muted-foreground" dateTime={event.occurred_at}>
                      {dateTime(event.occurred_at)}
                    </time>
                  </div>
                  <div className="text-xs text-muted-foreground">{event.detail}</div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="panel mt-4 p-4">
        <div className="text-xs uppercase tracking-wide text-muted-foreground">
          Memory and disk usage
        </div>
        {chart.length < 3 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            Collecting metrics — charts appear once enough samples exist.
          </p>
        ) : (
          <div className="mt-3 h-72">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chart}>
                <CartesianGrid stroke="var(--color-border)" vertical={false} />
                <XAxis
                  dataKey="time"
                  tickFormatter={tick}
                  tick={{ fontSize: 10 }}
                  minTickGap={50}
                  stroke="var(--color-muted-foreground)"
                />
                <YAxis
                  tick={{ fontSize: 10 }}
                  domain={[0, 100]}
                  unit="%"
                  stroke="var(--color-muted-foreground)"
                />
                <Tooltip
                  labelFormatter={(time) => dateTime(new Date(Number(time)).toISOString())}
                  contentStyle={tooltipStyle}
                />
                <Legend />
                <Area
                  type="monotone"
                  name="Memory"
                  dataKey="mem"
                  stroke="var(--color-chart-2)"
                  fill="var(--color-chart-2)"
                  fillOpacity={0.15}
                />
                <Area
                  type="monotone"
                  name="Disk"
                  dataKey="disk"
                  stroke="var(--color-chart-3)"
                  fill="var(--color-chart-3)"
                  fillOpacity={0.1}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      <div className="panel mt-4 overflow-hidden">
        <div className="border-b border-border px-3 py-2 text-xs uppercase tracking-wide text-muted-foreground">
          Docker containers
        </div>
        {!vps.data?.dockerEnabled ? (
          <p className="p-6 text-sm text-muted-foreground">
            Docker monitoring is disabled. Mount the Docker socket read-only and set
            DOCKER_SOCKET_PATH in the server environment to enable it (see the deployment README for
            the security implications).
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-surface text-left text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-3 py-2">Container</th>
                  <th className="px-3 py-2">State</th>
                  <th className="px-3 py-2">Health</th>
                  <th className="px-3 py-2">Restarts</th>
                  <th className="px-3 py-2">Started</th>
                </tr>
              </thead>
              <tbody>
                {(vps.data?.containers ?? []).map((ct) => (
                  <tr key={ct.container_id} className="border-t border-border">
                    <td className="px-3 py-2">{ct.name}</td>
                    <td className="px-3 py-2">
                      <StatusPill
                        status={ct.state === "running" ? "healthy" : "critical"}
                        label={ct.status_text ?? ct.state ?? "unknown"}
                      />
                    </td>
                    <td className="px-3 py-2 text-muted-foreground">{ct.health ?? "—"}</td>
                    <td className="numeric px-3 py-2">{ct.restart_count ?? "—"}</td>
                    <td className="numeric px-3 py-2">{dateTime(ct.started_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </AppShell>
  );
}
