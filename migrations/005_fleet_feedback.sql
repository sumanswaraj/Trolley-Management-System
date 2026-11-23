ALTER TABLE locations ADD COLUMN area TEXT NOT NULL DEFAULT 'Other'
  CHECK (area IN ('Production', 'Store', 'Assembly', 'Quality', 'FG Storage', 'Other'));
UPDATE locations SET area = CASE
  WHEN upper(id) IN ('STORE', 'STORES') OR lower(name) IN ('store', 'stores', 'main store') THEN 'Store'
  WHEN upper(id) = 'PRODUCTION' OR lower(name) = 'production' THEN 'Production'
  WHEN upper(id) = 'ASSEMBLY' OR lower(name) = 'assembly' THEN 'Assembly'
  WHEN upper(id) = 'QUALITY' OR lower(name) = 'quality' THEN 'Quality'
  WHEN upper(id) IN ('FG', 'FG-STORE') OR lower(name) IN ('fg storage', 'finished goods') THEN 'FG Storage'
  ELSE 'Other'
END WHERE external = 0;

ALTER TABLE products ADD COLUMN part_number TEXT NOT NULL DEFAULT '';
UPDATE products SET part_number = id;
ALTER TABLE products ADD COLUMN customer TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN packaging_qty REAL CHECK (packaging_qty > 0);
ALTER TABLE products ADD COLUMN part_group TEXT NOT NULL DEFAULT '';

CREATE TABLE trolley_photos (
  trolley TEXT PRIMARY KEY REFERENCES trolleys(id),
  jpeg TEXT NOT NULL
);

CREATE TABLE load_inspections (
  trolley TEXT NOT NULL REFERENCES trolleys(id),
  version INTEGER NOT NULL,
  product TEXT NOT NULL REFERENCES products(id),
  batch TEXT NOT NULL,
  result TEXT NOT NULL CHECK (result IN ('Pending', 'Passed', 'Failed')),
  inspector INTEGER NOT NULL REFERENCES users(id),
  recorded INTEGER NOT NULL,
  PRIMARY KEY(trolley, version)
);

CREATE INDEX movements_trolley_activity ON movements(trolley, id DESC)
  WHERE state IN ('In Transit', 'Received');
CREATE INDEX movements_receipt_time ON movements(received) WHERE received IS NOT NULL;

UPDATE trolleys SET status = 'Outside Plant'
  WHERE active = 1 AND status = 'Available'
  AND location IN (SELECT id FROM locations WHERE external = 1);

ALTER TABLE movements ADD COLUMN return_due INTEGER;
CREATE INDEX movements_return_schedule ON movements(return_due) WHERE return_due IS NOT NULL;
CREATE TRIGGER movement_return_due_immutable
BEFORE UPDATE OF return_due ON movements
BEGIN SELECT RAISE(ABORT, 'Movement return deadline is immutable'); END;

CREATE VIEW trolley_return_cycles AS
SELECT departure.id AS movement_id, departure.trolley, departure.destination AS customer_location,
  departure.requested_by, departure.return_due, arrival.received AS returned_at,
  arrival.destination AS return_location
FROM movements departure
LEFT JOIN movements arrival ON arrival.id = (
  SELECT candidate.id
  FROM movements candidate JOIN locations destination ON destination.id = candidate.destination
  WHERE candidate.trolley = departure.trolley AND candidate.id > departure.id
    AND candidate.state = 'Received' AND destination.external = 0
  ORDER BY candidate.id LIMIT 1
)
WHERE departure.return_due IS NOT NULL AND departure.state IN ('In Transit', 'Received');
