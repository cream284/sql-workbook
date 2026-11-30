CREATE TABLE learner_resets (
  user_id TEXT PRIMARY KEY NOT NULL,
  reset_id TEXT NOT NULL CHECK (length(reset_id) > 0)
);
