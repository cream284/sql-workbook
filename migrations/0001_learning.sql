CREATE TABLE learner_state (
  user_id TEXT NOT NULL,
  course_version TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  completed TEXT NOT NULL DEFAULT '[]',
  concepts TEXT NOT NULL DEFAULT '{}',
  active_days TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (user_id, course_version)
);

CREATE TABLE drafts (
  user_id TEXT NOT NULL,
  course_version TEXT NOT NULL,
  activity_id TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  draft TEXT NOT NULL DEFAULT '{}',
  question_ids TEXT,
  active INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, course_version, activity_id)
);

CREATE TABLE submissions (
  user_id TEXT NOT NULL,
  course_version TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  activity_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  commit_id TEXT NOT NULL,
  submitted_at TEXT NOT NULL,
  result TEXT NOT NULL,
  PRIMARY KEY (user_id, course_version, attempt_id)
);

CREATE INDEX submissions_by_learner_activity
  ON submissions (user_id, course_version, activity_id, submitted_at DESC);

CREATE INDEX submissions_by_learner_date
  ON submissions (user_id, course_version, submitted_at DESC);
