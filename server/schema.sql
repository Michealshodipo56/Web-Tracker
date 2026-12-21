CREATE TABLE IF NOT EXISTS projects(id uuid PRIMARY KEY,name text NOT NULL,repo text NOT NULL UNIQUE,branch text NOT NULL DEFAULT 'main',description text NOT NULL DEFAULT '',url text NOT NULL DEFAULT '',milestone_path text NOT NULL DEFAULT 'MILESTONES.md',milestones jsonb NOT NULL DEFAULT '[]',screenshot text,updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS secrets(id uuid PRIMARY KEY,project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,name text NOT NULL,nonce text NOT NULL,ciphertext text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS sessions(id_hash text PRIMARY KEY,expires_at timestamptz NOT NULL);

CREATE TABLE IF NOT EXISTS login_rate_limits (bucket text PRIMARY KEY, hits integer NOT NULL, resets_at timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS login_rate_limits_expiry ON login_rate_limits(resets_at);
