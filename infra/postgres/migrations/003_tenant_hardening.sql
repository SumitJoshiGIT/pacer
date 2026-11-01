-- Slack channel ids were a global primary key, so whichever org bound an id
-- first owned it everywhere and any org could overwrite it. A binding belongs
-- to an installation; the worker matches on the event's workspace.
ALTER TABLE slack_channel_projects DROP CONSTRAINT slack_channel_projects_pkey;
ALTER TABLE slack_channel_projects ADD PRIMARY KEY (slack_installation_id, channel_id);
CREATE INDEX slack_channel_projects_channel ON slack_channel_projects (channel_id);

-- Razorpay redelivers webhooks, and a repeat of subscription.charged would
-- reset an allowance twice.
CREATE TABLE razorpay_webhook_events (
  event_id TEXT PRIMARY KEY,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One payment row per Razorpay order is what makes crediting idempotent.
CREATE UNIQUE INDEX payments_razorpay_order ON payments (razorpay_order_id);
CREATE INDEX subscriptions_razorpay_subscription ON subscriptions (razorpay_subscription_id);

-- Columns queried on hot paths with no index behind them.
CREATE INDEX IF NOT EXISTS projects_org ON projects (org_id);
CREATE INDEX IF NOT EXISTS tasks_project ON tasks (project_id);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications (user_id);
CREATE INDEX IF NOT EXISTS org_members_user ON org_members (user_id);
CREATE INDEX IF NOT EXISTS project_members_user ON project_members (user_id);
CREATE INDEX IF NOT EXISTS team_members_user ON team_members (user_id);
CREATE INDEX IF NOT EXISTS ingestion_events_repo ON ingestion_events (github_repository_id);
CREATE INDEX IF NOT EXISTS verifications_identifier ON verifications (identifier);
