import { Router } from "express";
import { query } from "../../db/pool.js";
import { requireAuth } from "../../auth/session.js";
import { dockerEnabled } from "../../host/docker.js";
import { getSettings } from "../../settings.js";

export const vpsRouter: Router = Router();
vpsRouter.use(requireAuth);

const ranges = new Map([
  ["1h", ["1 hour", "1 minute"]],
  ["24h", ["24 hours", "2 minutes"]],
  ["7d", ["7 days", "10 minutes"]],
  ["30d", ["30 days", "30 minutes"]],
]);

vpsRouter.get("/", async (req, res, next) => {
  const [interval, bucket] = ranges.get(String(req.query.range)) ?? ["24 hours", "2 minutes"];

  try {
    const [latest, history, containers, events, settings] = await Promise.all([
      query("SELECT * FROM server_metrics ORDER BY collected_at DESC, id DESC LIMIT 1"),
      query(
        `SELECT * FROM (
           SELECT DISTINCT ON (date_bin($2::interval, collected_at, '2000-01-01 00:00:00+00'::timestamptz))
             id, collected_at, cpu_percent, cpu_work_percent, cpu_steal_percent, cpu_iowait_percent,
             mem_percent, disk_percent, top_processes IS NOT NULL AS has_process_snapshot
           FROM server_metrics WHERE collected_at > now() - $1::interval
           ORDER BY date_bin($2::interval, collected_at, '2000-01-01 00:00:00+00'::timestamptz),
                    GREATEST(cpu_percent, cpu_iowait_percent) DESC NULLS LAST,
                    collected_at DESC, id DESC
         ) AS samples ORDER BY collected_at`,
        [interval, bucket],
      ),
      query(
        `SELECT DISTINCT ON (container_id) container_id, name, image, state, status_text, health,
                restart_count, started_at, collected_at
         FROM docker_container_metrics
         WHERE collected_at > now() - interval '10 minutes'
         ORDER BY container_id, collected_at DESC, id DESC`,
      ),
      query(
        `SELECT * FROM (
           SELECT DISTINCT created_at AS occurred_at, 'alert' AS kind, event_key AS label, body AS detail
           FROM notification_events
           WHERE success AND event_key LIKE 'vps:%' AND created_at > now() - $1::interval
           UNION ALL
           SELECT started_at, 'container', max(name), 'Container started'
           FROM docker_container_metrics
           WHERE started_at > now() - $1::interval AND collected_at > now() - $1::interval
           GROUP BY container_id, started_at
         ) AS events ORDER BY occurred_at DESC LIMIT 100`,
        [interval],
      ),
      getSettings(),
    ]);

    res.json({
      current: latest.rows[0] ?? null,
      history: history.rows,
      containers: containers.rows,
      events: events.rows,
      dockerEnabled: dockerEnabled() || containers.rows.length > 0,
      thresholds: settings.vps,
    });
  } catch (error) {
    next(error);
  }
});

vpsRouter.get("/samples/:id", async (req, res, next) => {
  const id = req.params.id;
  if (!/^\d{1,19}$/.test(id) || BigInt(id) > 9223372036854775807n) {
    res.status(400).json({ error: "Invalid sample ID" });
    return;
  }

  try {
    const result = await query(
      `SELECT s.collected_at, (
         SELECT jsonb_agg(p.value || jsonb_build_object('containerName', c.name) ORDER BY p.position)
         FROM jsonb_array_elements(s.top_processes) WITH ORDINALITY p(value, position)
         LEFT JOIN LATERAL (
           SELECT name FROM docker_container_metrics
           WHERE container_id = p.value->>'containerId'
             AND collected_at BETWEEN s.collected_at - interval '10 minutes'
                                  AND s.collected_at + interval '10 minutes'
           ORDER BY collected_at DESC LIMIT 1
         ) AS c ON true
       ) AS top_processes FROM server_metrics s WHERE id = $1`,
      [id],
    );
    if (!result.rows[0]) {
      res.status(404).json({ error: "Sample no longer available" });
      return;
    }
    res.json(result.rows[0]);
  } catch (error) {
    next(error);
  }
});
