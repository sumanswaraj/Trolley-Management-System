ALTER TABLE trolleys ADD COLUMN kind TEXT NOT NULL DEFAULT 'Trolley' CHECK(kind IN ('Trolley','Bin'));
ALTER TABLE trolleys ADD COLUMN home TEXT REFERENCES locations(id);
UPDATE trolleys SET home = location;
ALTER TABLE trolleys ADD COLUMN pm_days INTEGER;
ALTER TABLE movements ADD COLUMN judgement TEXT;
ALTER TABLE movements ADD COLUMN receipt_note TEXT;
ALTER TABLE movements ADD COLUMN spare TEXT REFERENCES trolleys(id);
CREATE INDEX held_load ON movements(trolley) WHERE judgement = 'Hold';

CREATE TABLE inspections (
  id INTEGER PRIMARY KEY,
  trolley TEXT NOT NULL REFERENCES trolleys(id),
  inspector INTEGER NOT NULL REFERENCES users(id),
  created INTEGER NOT NULL,
  checks TEXT NOT NULL,
  result TEXT NOT NULL,
  note TEXT NOT NULL
);
CREATE INDEX inspection_asset ON inspections(trolley,created);
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY,
  trolley TEXT NOT NULL REFERENCES trolleys(id),
  kind TEXT NOT NULL CHECK(kind IN ('PM','Repair')),
  issue TEXT NOT NULL,
  reporter INTEGER NOT NULL REFERENCES users(id),
  created INTEGER NOT NULL,
  due INTEGER NOT NULL,
  stage TEXT NOT NULL CHECK(stage IN ('Scheduled','Reported','In repair','Verify','Closed')),
  technician INTEGER REFERENCES users(id),
  work TEXT,
  repaired INTEGER,
  reopens INTEGER NOT NULL DEFAULT 0,
  closed INTEGER
);
CREATE UNIQUE INDEX one_job ON jobs(trolley) WHERE stage NOT IN ('Scheduled','Closed');
CREATE UNIQUE INDEX one_pm ON jobs(trolley) WHERE kind='PM' AND stage <> 'Closed';
CREATE INDEX job_due ON jobs(due);
ALTER TABLE movements ADD COLUMN counted REAL;
ALTER TABLE movements ADD COLUMN receipt_issue TEXT;
ALTER TABLE locations ADD COLUMN minimum INTEGER NOT NULL DEFAULT 0;
ALTER TABLE trolleys ADD COLUMN purchased TEXT;
ALTER TABLE trolleys ADD COLUMN cost_centre TEXT;
ALTER TABLE trolleys ADD COLUMN max_kg REAL;
CREATE TABLE job_photos (
  id INTEGER PRIMARY KEY,
  job INTEGER NOT NULL REFERENCES jobs(id),
  phase TEXT NOT NULL CHECK(phase IN ('Before','After')),
  photo BLOB NOT NULL CHECK(length(photo)<=20480),
  actor INTEGER NOT NULL REFERENCES users(id),
  created INTEGER NOT NULL
);
CREATE INDEX photos_job ON job_photos(job,phase);
ALTER TABLE plant_settings ADD COLUMN transit_limit INTEGER NOT NULL DEFAULT 0 CHECK(transit_limit>=0);
ALTER TABLE plant_settings ADD COLUMN tolerance REAL NOT NULL DEFAULT 2 CHECK(tolerance BETWEEN 0 AND 100);
