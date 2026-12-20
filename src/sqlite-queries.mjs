function history(db, kind, { cursor, from, to, trolley, limit, filters = {} }) {
  const alias = kind === 'audit' ? 'a' : 'm';
  const timestamp = kind === 'audit' ? 'ts' : 'created';
  const conditions = [];
  const parameters = [];
  if (cursor) {
    conditions.push(`${alias}.id < ?`);
    parameters.push(cursor);
  }
  if (from) {
    conditions.push(`${alias}.${timestamp} >= ?`);
    parameters.push(from);
  }
  if (to) {
    conditions.push(`${alias}.${timestamp} <= ?`);
    parameters.push(to);
  }
  if (trolley) {
    conditions.push(`${alias}.${kind === 'audit' ? 'entity' : 'trolley'} = ?`);
    parameters.push(trolley);
  }
  for (const field of kind === 'audit' ? ['action'] : ['state', 'product', 'movement_type']) {
    if (filters[field]) {
      conditions.push(`${alias}.${field} = ?`);
      parameters.push(filters[field]);
    }
  }
  if (kind !== 'audit' && Array.isArray(filters.destinations)) {
    conditions.push('m.destination IN (SELECT value FROM json_each(?))');
    parameters.push(JSON.stringify(filters.destinations));
  }
  if (kind !== 'audit' && filters.location) {
    conditions.push('(m.source=? OR m.destination=?)');
    parameters.push(filters.location, filters.location);
  }
  if (filters.operator) {
    conditions.push('u.name = ?');
    parameters.push(filters.operator);
  }
  if (filters.q) {
    const fields =
      kind === 'audit'
        ? 'a.action,a.entity,a.detail,u.name'
        : 'm.trolley,m.batch,m.product,m.remarks,m.decision_reason,m.source,m.destination,u.name';
    conditions.push(`instr(lower(concat_ws(' ',${fields})),lower(?))>0`);
    parameters.push(filters.q);
  }
  const select =
    kind === 'audit'
      ? 'SELECT a.*, u.name AS actor_name FROM audit a JOIN users u ON a.actor = u.id'
      : 'SELECT m.*, u.name AS requester FROM movements m JOIN users u ON m.requested_by = u.id';
  return db.all(
    `${select}${conditions.length ? ' WHERE ' + conditions.join(' AND ') : ''}
        ORDER BY ${alias}.id DESC LIMIT ?`,
    ...parameters,
    limit + 1,
  );
}
export function sqliteQueries(db) {
  return {
    history: (...args) => history(db, ...args),
    saveLocation: (id, v) =>
      db.run(
        'UPDATE locations SET name=?,area=?,minimum=?,bays=?,holding_minutes=? WHERE id=?',
        v.name,
        v.area,
        v.minimum,
        v.bays,
        v.holding_minutes,
        id,
      ),
    saveProduct: (id, v) =>
      db.run(
        'UPDATE products SET name=?,category=?,part_number=?,customer=?,packaging_qty=?,part_group=? WHERE id=?',
        v.name,
        v.category,
        v.part_number,
        v.customer,
        v.packaging_qty,
        v.part_group,
        id,
      ),
    saveAsset: (id, v) =>
      db.run(
        'UPDATE trolleys SET type=?,capacity=?,active=?,version=version+1 WHERE id=?',
        v.type,
        v.capacity,
        v.active,
        id,
      ),
    saveAssetPhoto: (id, jpeg) =>
      db.run(
        'INSERT INTO trolley_photos(trolley,jpeg) VALUES (?,?) ON CONFLICT(trolley) DO UPDATE SET jpeg=excluded.jpeg',
        id,
        jpeg,
      ),
    assetPhoto: (id) => db.get('SELECT jpeg FROM trolley_photos WHERE trolley=?', id),
    movementDetails: (id, v) =>
      db.run(
        'UPDATE movements SET return_due=?,movement_type=?,remarks=?,revision_of=? WHERE id=?',
        v.return_due,
        v.movement_type,
        v.remarks,
        v.revision_of,
        id,
      ),
    revision: (id) => db.get('SELECT id FROM movements WHERE revision_of=?', id),
    correction: (id) => db.run('UPDATE movements SET correction=1 WHERE id=?', id),
    cycles: () => db.all('SELECT * FROM trolley_return_cycles ORDER BY movement_id DESC'),
    receiptTimes: (from, to) =>
      db.all(
        'SELECT destination,received,expected FROM movements WHERE received BETWEEN ? AND ?',
        from,
        to,
      ),
    setDisposition: (id, disposition, status) =>
      db.run(
        'UPDATE trolleys SET disposition=?,status=?,version=version+1 WHERE id=?',
        disposition,
        status,
        id,
      ),
    saveInspection: (v) =>
      db.run(
        'INSERT INTO load_inspections(trolley,version,product,batch,result,inspector,recorded) VALUES (?,?,?,?,?,?,?) ON CONFLICT(trolley,version) DO UPDATE SET result=excluded.result,inspector=excluded.inspector,recorded=excluded.recorded',
        v.trolley,
        v.version,
        v.product,
        v.batch,
        v.result,
        v.inspector,
        v.recorded,
      ),
    loadInspections: () =>
      db.all(
        'SELECT i.* FROM load_inspections i JOIN trolleys t ON t.id=i.trolley AND i.version=t.version',
      ),
    lastArrivals: () =>
      db.all(
        "SELECT trolley,received,received_by,source AS last_source,u.name AS last_receiver FROM movements m JOIN users u ON u.id=received_by WHERE m.id IN (SELECT max(id) FROM movements WHERE state='Received' GROUP BY trolley)",
      ),
    incidents: () => db.all('SELECT * FROM incidents ORDER BY id DESC'),
    incident: (id) => db.get('SELECT * FROM incidents WHERE id=?', id),
    addIncident: (v) =>
      db.run(
        'INSERT INTO incidents(trolley,issue,priority,reporter,created,stage,updated,actor,note) VALUES (?,?,?,?,?,?,?,?,?)',
        v.trolley,
        v.issue,
        v.priority,
        v.reporter,
        v.created,
        v.stage,
        v.updated,
        v.actor,
        v.note,
      ),
    editIncident: (id, v) =>
      db.run(
        'UPDATE incidents SET stage=?,actor=?,updated=?,note=?,version=version+1 WHERE id=?',
        v.stage,
        v.actor,
        v.updated,
        v.note,
        id,
      ),
    notices: (id) =>
      db.all('SELECT * FROM notices WHERE recipient=? ORDER BY id DESC LIMIT 100', id),
    notify: (recipient, trolley, message, created) =>
      db.run(
        'INSERT INTO notices(recipient,trolley,message,created) VALUES(?,?,?,?)',
        recipient,
        trolley,
        message,
        created,
      ),
    readNotice: (recipient, id) =>
      db.run('UPDATE notices SET seen=1 WHERE recipient=? AND id=?', recipient, id),
    lastReminder: (recipient, trolley) =>
      db.get(
        'SELECT created FROM notices WHERE recipient=? AND trolley=? ORDER BY id DESC LIMIT 1',
        recipient,
        trolley,
      ),
    firstUser: (...args) => db.get('SELECT id FROM users LIMIT 1', ...args),
    insertUser: (...args) =>
      db.run(
        'INSERT INTO users(username, name, role, salt, password) VALUES (?, ?, ?, ?, ?)',
        ...args,
      ),
    loginUser: (...args) =>
      db.get('SELECT * FROM users WHERE username = ? AND active = 1', ...args),
    expireSessions: (...args) => db.run('DELETE FROM sessions WHERE expires < ?', ...args),
    insertSession: (...args) => db.run('INSERT INTO sessions VALUES (?, ?, ?)', ...args),
    sessionUser: (...args) =>
      db.get(
        `
        SELECT u.id, u.username, u.name, u.role FROM sessions s
        JOIN users u ON s.user_id = u.id
        WHERE s.token = ? AND s.expires > ? AND u.active = 1`,
        ...args,
      ),
    deleteSession: (...args) => db.run('DELETE FROM sessions WHERE token = ?', ...args),
    users: (...args) =>
      db.all('SELECT id, username, name, role, active FROM users ORDER BY id', ...args),
    user: (...args) => db.get('SELECT * FROM users WHERE id = ?', ...args),
    disableUser: (...args) => db.run('UPDATE users SET active = 0 WHERE id = ?', ...args),
    revokeSessions: (...args) => db.run('DELETE FROM sessions WHERE user_id = ?', ...args),
    trolleyExists: (...args) => db.get('SELECT id FROM trolleys WHERE id = ?', ...args),
    insertLocation: (...args) =>
      db.run('INSERT INTO locations(id, name, external, minimum) VALUES (?, ?, ?, ?)', ...args),
    insertProduct: (...args) =>
      db.run('INSERT INTO products(id, name, category, unit) VALUES (?, ?, ?, ?)', ...args),
    locationExists: (...args) => db.get('SELECT id FROM locations WHERE id = ?', ...args),
    conflictingTag: (...args) =>
      db.get('SELECT tag FROM trolley_tags WHERE tag=? AND trolley<>?', ...args),
    insertTrolley: (...args) =>
      db.run(
        'INSERT INTO trolleys(id, type, capacity, location, unit, home, kind, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        ...args,
      ),
    setTrolleyDetails: (...args) =>
      db.run('UPDATE trolleys SET purchased=?,cost_centre=?,max_kg=? WHERE id=?', ...args),
    conflictingId: (...args) => db.get('SELECT id FROM trolleys WHERE id=? AND id<>?', ...args),
    insertTag: (...args) => db.run('INSERT INTO trolley_tags(tag,trolley) VALUES (?,?)', ...args),
    limits: (...args) =>
      db.get('SELECT transit_limit,tolerance FROM plant_settings WHERE id=1', ...args),
    locations: (...args) => db.all('SELECT * FROM locations ORDER BY id', ...args),
    products: (...args) => db.all('SELECT * FROM products ORDER BY id', ...args),
    activeMovements: (...args) =>
      db.all(
        "SELECT m.*, u.name AS requester FROM movements m JOIN users u ON m.requested_by = u.id WHERE state IN ('Pending', 'In Transit') ORDER BY m.id DESC",
        ...args,
      ),
    fleet: (...args) =>
      db.all(
        `SELECT t.*,i.result AS inspection,i.created AS checked FROM trolleys t LEFT JOIN inspections i ON i.id=(SELECT id FROM inspections WHERE trolley=t.id ORDER BY created DESC,id DESC LIMIT 1) ORDER BY t.id`,
        ...args,
      ),
    recentJobs: (...args) =>
      db.all(
        `SELECT j.*,
        (SELECT MAX(id) FROM job_photos WHERE job=j.id AND phase='Before') AS before_photo,
        (SELECT MAX(id) FROM job_photos WHERE job=j.id AND phase='After') AS after_photo,u.name AS reported_by,v.name AS assigned_to FROM jobs j JOIN users u ON j.reporter=u.id LEFT JOIN users v ON j.technician=v.id WHERE stage<>'Closed' OR closed>=? ORDER BY due`,
        ...args,
      ),
    performance: (...args) =>
      db.all(
        `SELECT date(created / 1000,'unixepoch') AS day,COUNT(*) AS requested,
          SUM(state='Received') AS received,SUM(state='Rejected') AS rejected
          FROM movements WHERE created>=? GROUP BY day ORDER BY day`,
        ...args,
      ),
    holds: (...args) => db.all("SELECT * FROM movements WHERE judgement='Hold'", ...args),
    recentMovements: (...args) =>
      db.all(
        `SELECT m.*, u.name AS requester FROM movements m
          JOIN users u ON m.requested_by = u.id ORDER BY m.id DESC LIMIT 50`,
        ...args,
      ),
    recentAudit: (...args) =>
      db.all(
        `SELECT a.*, u.name AS actor_name FROM audit a
          JOIN users u ON a.actor = u.id ORDER BY a.id DESC LIMIT 50`,
        ...args,
      ),
    movementForKey: (...args) => db.get('SELECT * FROM movements WHERE key = ?', ...args),
    activeTrolley: (...args) =>
      db.get('SELECT * FROM trolleys WHERE id = ? AND active = 1', ...args),
    location: (...args) => db.get('SELECT * FROM locations WHERE id = ?', ...args),
    productExists: (...args) => db.get('SELECT id FROM products WHERE id = ?', ...args),
    openMovement: (...args) =>
      db.get(
        "SELECT id FROM movements WHERE trolley=? AND state IN ('Pending','In Transit')",
        ...args,
      ),
    product: (...args) => db.get('SELECT * FROM products WHERE id=?', ...args),
    insertMovement: (...args) =>
      db.run(
        `INSERT INTO movements
          (trolley, source, destination, product, batch, qty, state, requested_by, created, expected, key, payload, version, policy_flags, exception_reason, requires_quality)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ...args,
      ),
    depart: (...args) =>
      db.run(
        "UPDATE trolleys SET status = 'In Transit', product = ?, batch = ?, qty = ?, version = version + 1 WHERE id = ?",
        ...args,
      ),
    movement: (...args) => db.get('SELECT * FROM movements WHERE id = ?', ...args),
    trolley: (...args) => db.get('SELECT * FROM trolleys WHERE id=?', ...args),
    externalLocation: (...args) => db.get('SELECT external FROM locations WHERE id = ?', ...args),
    availableSpare: (...args) =>
      db.get(
        `SELECT * FROM trolleys WHERE id=? AND active=1 AND location=? AND status='Available'
                AND NOT EXISTS(SELECT 1 FROM movements WHERE trolley=? AND state IN ('Pending','In Transit'))`,
        ...args,
      ),
    loadSpare: (...args) =>
      db.run(
        "UPDATE trolleys SET product=?,batch=?,qty=?,status='In Use',version=version+1 WHERE id=?",
        ...args,
      ),
    clearLoad: (...args) =>
      db.run("UPDATE trolleys SET product=NULL,batch='',qty=0 WHERE id=?", ...args),
    recordReceipt: (...args) =>
      db.run(
        `UPDATE movements SET state=?,received=COALESCE(received,?),received_by=COALESCE(received_by,?),judgement=?,receipt_note=?,spare=?,counted=?,receipt_issue=? WHERE id=?`,
        ...args,
      ),
    setLoad: (...args) => db.run('UPDATE trolleys SET qty=?,product=?,batch=? WHERE id=?', ...args),
    arrive: (...args) =>
      db.run('UPDATE trolleys SET location=?,status=?,version=version+1 WHERE id=?', ...args),
    insertReturn: (...args) =>
      db.run(
        `INSERT INTO movements(trolley,source,destination,product,batch,qty,state,requested_by,created,expected,key,payload,version,policy_flags,exception_reason,requires_quality)
              VALUES(?,?,?,?,?,?,'Pending',?,?,?,?,?,?,?,?,?)`,
        ...args,
      ),
    decide: (...args) =>
      db.run(
        'UPDATE movements SET state = ?, approved_by = ?, decision_reason = ? WHERE id = ?',
        ...args,
      ),
    openJob: (...args) =>
      db.get(
        "SELECT id FROM jobs WHERE trolley=? AND stage NOT IN ('Scheduled','Closed')",
        ...args,
      ),
    heldMovement: (...args) =>
      db.get("SELECT id FROM movements WHERE trolley=? AND judgement='Hold'", ...args),
    insertPhoto: (...args) =>
      db.run('INSERT INTO job_photos(job,phase,photo,actor,created) VALUES (?,?,?,?,?)', ...args),
    insertRepair: (...args) =>
      db.run(
        "INSERT INTO jobs(trolley,kind,issue,reporter,created,due,stage) VALUES (?,'Repair',?,?,?,?,'Reported')",
        ...args,
      ),
    insertSchedule: (...args) =>
      db.run(
        "INSERT INTO jobs(trolley,kind,issue,reporter,created,due,stage) VALUES (?,'PM','Preventive maintenance',?,?,?,'Scheduled')",
        ...args,
      ),
    setInterval: (...args) => db.run('UPDATE trolleys SET pm_days=? WHERE id=?', ...args),
    insertInspection: (...args) =>
      db.run(
        'INSERT INTO inspections(trolley,inspector,created,checks,result,note) VALUES (?,?,?,?,?,?)',
        ...args,
      ),
    activate: (...args) => db.run('UPDATE trolleys SET active=1 WHERE id=?', ...args),
    startJob: (...args) =>
      db.run("UPDATE jobs SET stage='In repair', technician=? WHERE id=?", ...args),
    finishJob: (...args) =>
      db.run("UPDATE jobs SET stage='Verify',work=?,repaired=? WHERE id=?", ...args),
    reopenJob: (...args) =>
      db.run(
        "UPDATE jobs SET stage='Reported',issue=?,reopens=reopens+1,technician=NULL,work=NULL,repaired=NULL WHERE id=?",
        ...args,
      ),
    closeJob: (...args) => db.run("UPDATE jobs SET stage='Closed',closed=? WHERE id=?", ...args),
    unload: (...args) =>
      db.run(
        "UPDATE trolleys SET qty=0,product=NULL,batch='',status='Available',version=version+1 WHERE id=?",
        ...args,
      ),
    job: (...args) => db.get('SELECT * FROM jobs WHERE id=? AND trolley=?', ...args),
    advanceVersion: (...args) =>
      db.run('UPDATE trolleys SET version=version+1 WHERE id=?', ...args),
    pmReport: (...args) =>
      db.all(
        `SELECT t.kind,t.type,COUNT(*) AS planned,COUNT(j.closed) AS done,
        SUM(CASE WHEN j.closed<=j.due THEN 1 ELSE 0 END) AS on_time,
        SUM(CASE WHEN j.closed IS NULL AND j.due<? THEN 1 ELSE 0 END) AS overdue
        FROM jobs j JOIN trolleys t ON t.id=j.trolley WHERE j.kind='PM' AND j.due>=? AND j.due<?
        GROUP BY t.kind,t.type ORDER BY t.kind,t.type`,
        ...args,
      ),
    settings: (...args) => db.get('SELECT * FROM plant_settings WHERE id = 1', ...args),
    categories: (...args) =>
      db.all('SELECT * FROM trolley_categories ORDER BY trolley_type, category', ...args),
    routes: (...args) =>
      db.all('SELECT * FROM allowed_routes ORDER BY source, destination, category', ...args),
    scopes: (...args) => db.all('SELECT * FROM user_locations ORDER BY user_id, location', ...args),
    setPolicy: (...args) =>
      db.run(
        'UPDATE plant_settings SET enforce_routes = ?, enforce_categories = ?, scope_operations = ?,transit_limit=?,tolerance=? WHERE id = 1',
        ...args,
      ),
    addCategory: (...args) =>
      db.run(
        'INSERT INTO trolley_categories VALUES (?, ?) ON CONFLICT(trolley_type, category) DO NOTHING',
        ...args,
      ),
    setRoute: (...args) =>
      db.run(
        `INSERT INTO allowed_routes VALUES (?, ?, ?, ?)
            ON CONFLICT(source, destination, category) DO UPDATE SET requires_quality = excluded.requires_quality`,
        ...args,
      ),
    userExists: (...args) => db.get('SELECT id FROM users WHERE id = ?', ...args),
    setScope: (...args) =>
      db.run(
        `INSERT INTO user_locations VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id, location) DO UPDATE SET can_depart = excluded.can_depart, can_receive = excluded.can_receive`,
        ...args,
      ),
    transitCount: (...args) =>
      db.get("SELECT COUNT(*) AS n FROM movements WHERE state='In Transit'", ...args),
    scope: (...args) =>
      db.get('SELECT * FROM user_locations WHERE user_id = ? AND location = ?', ...args),
    category: (...args) =>
      db.get(
        'SELECT category FROM trolley_categories WHERE trolley_type = ? AND category = ?',
        ...args,
      ),
    route: (...args) =>
      db.get(
        'SELECT * FROM allowed_routes WHERE source = ? AND destination = ? AND category = ?',
        ...args,
      ),
    readers: (...args) =>
      db.all(
        'SELECT id, name, location, active, created, last_seen FROM readers ORDER BY id',
        ...args,
      ),
    tags: (...args) => db.all('SELECT * FROM trolley_tags ORDER BY tag', ...args),
    readerEvents: (...args) =>
      db.all(
        'SELECT id, reader, event_id, tag, trolley, observed_at, received_at, location FROM reader_events ORDER BY id DESC LIMIT 50',
        ...args,
      ),
    insertReader: (...args) =>
      db.run(
        'INSERT INTO readers(id, name, location, encrypted_secret, created_by, created) VALUES (?, ?, ?, ?, ?, ?)',
        ...args,
      ),
    readerEnabled: (...args) =>
      db.get('SELECT id FROM readers WHERE id = ? AND active = 1', ...args),
    rotateReader: (...args) =>
      db.run('UPDATE readers SET encrypted_secret = ? WHERE id = ?', ...args),
    readerExists: (...args) => db.get('SELECT id FROM readers WHERE id = ?', ...args),
    disableReader: (...args) => db.run('UPDATE readers SET active = 0 WHERE id = ?', ...args),
    tag: (...args) => db.get('SELECT trolley FROM trolley_tags WHERE tag = ?', ...args),
    ensureTag: (...args) =>
      db.run('INSERT INTO trolley_tags VALUES (?, ?) ON CONFLICT(tag) DO NOTHING', ...args),
    activeReader: (...args) => db.get('SELECT * FROM readers WHERE id = ? AND active = 1', ...args),
    readerEvent: (...args) =>
      db.get('SELECT * FROM reader_events WHERE reader = ? AND event_id = ?', ...args),
    insertReaderEvent: (...args) =>
      db.run(
        `INSERT INTO reader_events
          (reader, event_id, tag, trolley, observed_at, received_at, location, payload_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ...args,
      ),
    readerSeen: (...args) => db.run('UPDATE readers SET last_seen = ? WHERE id = ?', ...args),
    totals: (...args) =>
      db.get(
        `SELECT COUNT(*) AS requested,
        SUM(CASE WHEN state = 'Received' THEN 1 ELSE 0 END) AS received,
        SUM(CASE WHEN state = 'Rejected' THEN 1 ELSE 0 END) AS rejected,
        AVG(CASE WHEN received IS NOT NULL THEN received - created END) AS mean_receipt_ms
        FROM movements WHERE created >= ? AND created <= ?`,
        ...args,
      ),
    daily: (...args) =>
      db.all(
        `SELECT date(created / 1000, 'unixepoch') AS day, COUNT(*) AS count
        FROM movements WHERE created >= ? AND created <= ? GROUP BY day ORDER BY day`,
        ...args,
      ),
    healthy: (...args) => db.get('SELECT 1 AS healthy', ...args),
    photo: (...args) => db.get('SELECT photo FROM job_photos WHERE id=?', ...args),
    scan: (...args) =>
      db.get(
        'SELECT id FROM trolleys WHERE id=? UNION SELECT trolley AS id FROM trolley_tags WHERE tag=?',
        ...args,
      ),
  };
}
