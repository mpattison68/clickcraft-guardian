ALTER TABLE server_metrics
  ADD COLUMN cpu_work_percent NUMERIC(5,2),
  ADD COLUMN cpu_steal_percent NUMERIC(5,2),
  ADD COLUMN cpu_iowait_percent NUMERIC(5,2),
  ADD COLUMN top_processes JSONB;
