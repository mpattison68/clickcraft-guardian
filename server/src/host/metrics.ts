import { readFile, readdir, statfs } from "node:fs/promises";
import os from "node:os";
import { config } from "../config.js";
import { createLogger } from "../logger.js";

const log = createLogger("host");

export interface HostMetrics {
  uptimeSeconds: number | null;
  cpuPercent: number | null;
  cpuWorkPercent: number | null;
  cpuStealPercent: number | null;
  cpuIoWaitPercent: number | null;
  topProcesses: ProcessUsage[];
  load1: number | null;
  load5: number | null;
  load15: number | null;
  memTotalBytes: number | null;
  memUsedBytes: number | null;
  memPercent: number | null;
  swapTotalBytes: number | null;
  swapUsedBytes: number | null;
  diskTotalBytes: number | null;
  diskUsedBytes: number | null;
  diskPercent: number | null;
}

const procPath = (f: string) => `${config.monitoring.hostProcPath.replace(/\/$/, "")}/${f}`;

async function readProc(file: string): Promise<string | null> {
  try {
    return await readFile(procPath(file), "utf8");
  } catch {
    return null;
  }
}

interface ProcessSample {
  pid: number;
  name: string;
  ticks: number;
  started: string;
}

interface ProcessUsage {
  pid: number;
  name: string;
  cpuPercent: number;
  containerId: string | null;
}

interface CpuSample {
  idle: number;
  ioWait: number;
  steal: number;
  total: number;
  processes: ProcessSample[];
}

let lastCpu: CpuSample | null = null;

async function sampleProcesses(): Promise<ProcessSample[]> {
  const entries = await readdir(procPath(""), { withFileTypes: true }).catch(() => []);
  const pids = entries.filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name));
  const processes: ProcessSample[] = [];
  for (let i = 0; i < pids.length; i += 32) {
    await Promise.all(
      pids.slice(i, i + 32).map(async ({ name: pid }) => {
        const stat = await readProc(`${pid}/stat`);
        if (!stat) return;
        const end = stat.lastIndexOf(")");
        if (end < 0) return;
        const fields = stat
          .slice(end + 2)
          .trim()
          .split(/\s+/);
        const ticks = Number(fields[11]) + Number(fields[12]);
        if (!Number.isFinite(ticks) || !fields[19]) return;
        processes.push({
          pid: Number(pid),
          name: stat.slice(stat.indexOf("(") + 1, end),
          ticks,
          started: fields[19],
        });
      }),
    );
  }
  return processes;
}

async function sampleCpu(): Promise<CpuSample | null> {
  const stat = await readProc("stat");
  const line = stat?.split("\n").find((value) => /^cpu\s/.test(value));
  if (!line) return null;
  const fields = line.trim().split(/\s+/).slice(1, 9).map(Number);
  if (fields.length < 8 || !fields.every(Number.isFinite)) return null;
  return {
    idle: fields[3],
    ioWait: fields[4],
    steal: fields[7],
    // Guest ticks are already included in user and nice.
    total: fields.reduce((sum, ticks) => sum + ticks, 0),
    processes: await sampleProcesses(),
  };
}

function loadApproximation(): number {
  const load = os.loadavg()[0];
  const cores = os.cpus().length || 1;
  return Math.min(100, Math.round((load / cores) * 100 * 100) / 100);
}

async function cpuMetrics() {
  const unavailable = {
    cpuPercent: loadApproximation(),
    cpuWorkPercent: null,
    cpuStealPercent: null,
    cpuIoWaitPercent: null,
    topProcesses: [],
  };
  let sample = await sampleCpu();
  if (!sample) {
    lastCpu = null;
    return unavailable;
  }
  let prev = lastCpu;
  if (!prev) {
    prev = sample;
    await new Promise((resolve) => setTimeout(resolve, 300));
    sample = (await sampleCpu()) ?? sample;
  }
  lastCpu = sample;

  const total = sample.total - prev.total;
  if (total <= 0) return unavailable;
  const percentage = (ticks: number) =>
    Math.round(Math.min(1, Math.max(0, ticks / total)) * 10000) / 100;
  const idle = sample.idle - prev.idle;
  const ioWait = Math.max(0, sample.ioWait - prev.ioWait);
  const steal = Math.max(0, sample.steal - prev.steal);

  const baseline = new Map(prev.processes.map((process) => [process.pid, process]));
  const busiest = sample.processes
    .flatMap((process) => {
      const previous = baseline.get(process.pid);
      if (!previous || previous.started !== process.started || previous.ticks >= process.ticks)
        return [];
      return [{ ...process, cpuPercent: percentage(process.ticks - previous.ticks) }];
    })
    .sort((a, b) => b.cpuPercent - a.cpuPercent)
    .slice(0, 8);
  const topProcesses = await Promise.all(
    busiest.map(async ({ pid, name, cpuPercent, started }) => {
      const [cgroup, stat] = await Promise.all([
        readProc(`${pid}/cgroup`),
        readProc(`${pid}/stat`),
      ]);
      const currentStart = stat
        ?.slice(stat.lastIndexOf(")") + 2)
        .trim()
        .split(/\s+/)[19];
      const id =
        currentStart === started
          ? cgroup?.match(/(?:\/docker\/|\/docker-)([a-f0-9]{64})(?=\.scope|\/|\s|$)/)?.[1]
          : null;
      return { pid, name, cpuPercent, containerId: id?.slice(0, 12) ?? null };
    }),
  );

  return {
    cpuPercent: percentage(total - idle - ioWait),
    cpuWorkPercent: percentage(total - idle - ioWait - steal),
    cpuStealPercent: percentage(steal),
    cpuIoWaitPercent: percentage(ioWait),
    topProcesses,
  };
}

async function memory() {
  const meminfo = await readProc("meminfo");
  if (meminfo) {
    const map = new Map<string, number>();
    for (const line of meminfo.split("\n")) {
      const m = line.match(/^(\w+):\s+(\d+) kB/);
      if (m) map.set(m[1], Number(m[2]) * 1024);
    }
    const total = map.get("MemTotal") ?? null;
    const available = map.get("MemAvailable") ?? null;
    const swapTotal = map.get("SwapTotal") ?? null;
    const swapFree = map.get("SwapFree") ?? null;
    if (total && available !== null) {
      const used = total - available;
      return {
        memTotalBytes: total,
        memUsedBytes: used,
        memPercent: Math.round((used / total) * 10000) / 100,
        swapTotalBytes: swapTotal,
        swapUsedBytes: swapTotal !== null && swapFree !== null ? swapTotal - swapFree : null,
      };
    }
  }
  const total = os.totalmem();
  const used = total - os.freemem();
  return {
    memTotalBytes: total,
    memUsedBytes: used,
    memPercent: Math.round((used / total) * 10000) / 100,
    swapTotalBytes: null,
    swapUsedBytes: null,
  };
}

async function disk() {
  try {
    const s = await statfs(config.monitoring.hostRootPath);
    const total = Number(s.blocks) * Number(s.bsize);
    const free = Number(s.bavail) * Number(s.bsize);
    const used = total - free;
    return {
      diskTotalBytes: total,
      diskUsedBytes: used,
      diskPercent: total > 0 ? Math.round((used / total) * 10000) / 100 : null,
    };
  } catch (e) {
    log.warn("disk metrics unavailable", { error: e instanceof Error ? e.message : String(e) });
    return { diskTotalBytes: null, diskUsedBytes: null, diskPercent: null };
  }
}

export async function collectHostMetrics(): Promise<HostMetrics> {
  const uptimeRaw = await readProc("uptime");
  const uptimeSeconds = uptimeRaw
    ? Math.round(Number(uptimeRaw.split(/\s+/)[0]))
    : Math.round(os.uptime());
  const loadRaw = await readProc("loadavg");
  const loads = loadRaw ? loadRaw.split(/\s+/).slice(0, 3).map(Number) : os.loadavg();

  return {
    uptimeSeconds,
    ...(await cpuMetrics()),
    load1: loads[0] ?? null,
    load5: loads[1] ?? null,
    load15: loads[2] ?? null,
    ...(await memory()),
    ...(await disk()),
  };
}
