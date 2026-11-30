CREATE TABLE learner_course_preferences (
  user_id TEXT PRIMARY KEY NOT NULL,
  selected_course TEXT NOT NULL CHECK (selected_course IN ('30', '60')),
  carried_days INTEGER CHECK (carried_days BETWEEN 0 AND 29)
);
