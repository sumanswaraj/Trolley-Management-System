import { fail } from '../errors.mjs';
import { requiredText, integer } from '../validation.mjs';
import { requireRole, MANAGER_ROLES } from '../security.mjs';

const day = 86400000;

export function requireReady(db, id) {
  if (db.get("SELECT id FROM jobs WHERE trolley=? AND stage NOT IN ('Scheduled','Closed')", id))
    fail(409, 'Maintenance must be completed and verified first');
  if (db.get("SELECT id FROM movements WHERE trolley=? AND judgement='Hold'", id))
    fail(409, 'Quality release required');
}

function savePhoto(db, user, job, phase, encoded) {
  if (!encoded) return;
  if (typeof encoded !== 'string' || encoded.length > 27308) fail(400, 'Invalid photo');
  const data = Buffer.from(encoded, 'base64');
  if (
    data.length > 20480 ||
    data.toString('base64') !== encoded ||
    data[0] !== 255 ||
    data[1] !== 216 ||
    data[2] !== 255 ||
    data.at(-2) !== 255 ||
    data.at(-1) !== 217
  )
    fail(400, 'Use a JPEG photo up to 20 KB');
  db.run(
    'INSERT INTO job_photos(job,phase,photo,actor,created) VALUES (?,?,?,?,?)',
    job,
    phase,
    data,
    user.id,
    Date.now(),
  );
}
export function reportFault(db, user, id, issue, photo) {
  const job = db.run(
    "INSERT INTO jobs(trolley,kind,issue,reporter,created,due,stage) VALUES (?,'Repair',?,?,?,?,'Reported')",
    id,
    issue,
    user.id,
    Date.now(),
    Date.now() + 4 * 3600000,
  );
  savePhoto(db, user, job.lastInsertRowid, 'Before', photo);
  db.audit(user, 'Fault reported', id, { issue });
}

export function schedule(db, user, id, days) {
  if (integer(days, 'interval') > 3650) fail(400, 'Choose an interval up to 3650 days');
  db.run(
    "INSERT INTO jobs(trolley,kind,issue,reporter,created,due,stage) VALUES (?,'PM','Preventive maintenance',?,?,?,'Scheduled')",
    id,
    user.id,
    Date.now(),
    Date.now() + days * day,
  );
  db.run('UPDATE trolleys SET pm_days=? WHERE id=?', days, id);
  db.audit(user, 'PM scheduled', id, { days });
}

export function operations(db, policies) {
  function stationary(user, id, action) {
    const asset = db.get('SELECT * FROM trolleys WHERE id=?', id);
    if (!asset) fail(404, 'Unknown asset');
    if (action !== 'unload') policies.requireLocation(user, asset.location, 'depart');
    if (
      db.get("SELECT id FROM movements WHERE trolley=? AND state IN ('Pending','In Transit')", id)
    )
      fail(409, 'Finish the open movement first');
    return asset;
  }
  function inspect(user, asset, input) {
    if (!asset.active) requireRole(user, MANAGER_ROLES);
    const items =
      asset.kind === 'Bin'
        ? ['label', 'body', 'clean']
        : ['label', 'wheels', 'brake', 'frame', 'slots', 'clean'];
    const checks = {};
    for (const item of items) {
      if (!['OK', 'NG'].includes(input[item])) fail(400, 'Complete every check');
      checks[item] = input[item];
    }
    const failed = items.filter((item) => checks[item] === 'NG');
    const blocked = failed.some((item) => item !== 'label') || (!asset.active && failed.length);
    const result = blocked ? 'NG' : failed.length ? 'Re-tag' : 'OK';
    const note = failed.length ? requiredText(input.note, 'defect description', 500) : '';
    db.run(
      'INSERT INTO inspections(trolley,inspector,created,checks,result,note) VALUES (?,?,?,?,?,?)',
      asset.id,
      user.id,
      Date.now(),
      JSON.stringify(checks),
      result,
      note,
    );
    if (blocked) reportFault(db, user, asset.id, failed.join(', ') + ': ' + note, input.photo);
    if (!asset.active && !failed.length)
      db.run('UPDATE trolleys SET active=1 WHERE id=?', asset.id);
    db.audit(user, asset.active ? 'Daily check' : 'Commissioning', asset.id, {
      checks,
      result,
      note,
    });
  }
  function updateJob(user, asset, job, input) {
    const now = Date.now();
    if (input.action === 'start' && ['Scheduled', 'Reported'].includes(job.stage)) {
      requireRole(user, MANAGER_ROLES);
      if (job.stage === 'Scheduled') requireReady(db, asset.id);
      db.run("UPDATE jobs SET stage='In repair', technician=? WHERE id=?", user.id, job.id);
    } else if (input.action === 'finish' && job.stage === 'In repair') {
      requireRole(user, MANAGER_ROLES);
      if (user.id !== job.technician) fail(403, 'Only the assigned technician can finish this job');
      savePhoto(db, user, job.id, 'After', input.photo);
      const work = requiredText(input.note, 'work and test results', 500);
      db.run("UPDATE jobs SET stage='Verify',work=?,repaired=? WHERE id=?", work, now, job.id);
    } else if (['accept', 'reopen'].includes(input.action) && job.stage === 'Verify') {
      if (user.id === job.technician) fail(403, 'A different person must verify the work');
      if (job.kind === 'PM') requireRole(user, ['Admin', 'Supervisor', 'Quality User']);
      else if (user.id !== job.reporter) {
        requireRole(user, MANAGER_ROLES);
        if (now - job.repaired < 7200000)
          fail(403, 'The reporter has two hours to verify the repair');
      }
      if (input.action === 'reopen') {
        savePhoto(db, user, job.id, 'Before', input.photo);
        const reason = requiredText(input.note, 'reopen reason', 500);
        db.run(
          "UPDATE jobs SET stage='Reported',issue=?,reopens=reopens+1,technician=NULL,work=NULL,repaired=NULL WHERE id=?",
          reason,
          job.id,
        );
      } else {
        db.run("UPDATE jobs SET stage='Closed',closed=? WHERE id=?", now, job.id);
        if (job.kind === 'PM') schedule(db, user, asset.id, asset.pm_days);
      }
    } else fail(409, 'Job changed. Refresh and try again');
    db.audit(user, 'Maintenance ' + input.action, asset.id, {
      job: job.id,
      note: typeof input.note === 'string' ? input.note.slice(0, 500) : '',
    });
  }
  return {
    save(user, input) {
      db.transaction(() => {
        const id = requiredText(input.trolley, 'asset ID');
        const asset = stationary(user, id, input.action);
        if (input.action === 'unload') {
          policies.requireLocation(user, asset.location, 'receive');
          requireReady(db, id);
          if (
            !asset.active ||
            asset.status !== 'In Use' ||
            asset.version !== integer(input.version, 'version')
          )
            fail(409, 'Load changed. Refresh and try again');
          db.run(
            "UPDATE trolleys SET qty=0,product=NULL,batch='',status='Available',version=version+1 WHERE id=?",
            id,
          );
          db.audit(user, 'Load removed', id, {
            product: asset.product,
            batch: asset.batch,
            qty: asset.qty,
          });
          return;
        }
        if (input.action === 'schedule') {
          requireRole(user, MANAGER_ROLES);
          schedule(db, user, id, input.days);
          return;
        }
        if (['inspect', 'fault'].includes(input.action)) {
          requireReady(db, id);
          if (input.action === 'inspect') inspect(user, asset, input);
          else reportFault(db, user, id, requiredText(input.note, 'issue', 500), input.photo);
        } else {
          const job = db.get(
            'SELECT * FROM jobs WHERE id=? AND trolley=?',
            integer(input.job, 'job'),
            id,
          );
          if (!job) fail(404, 'Job not found');
          updateJob(user, asset, job, input);
        }
        if (asset.active) db.run('UPDATE trolleys SET version=version+1 WHERE id=?', id);
      });
    },
    report(query) {
      const month = query.get('month') || new Date().toISOString().slice(0, 7);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail(400, 'Invalid month');
      const from = Date.parse(month + '-01T00:00:00Z');
      const end = new Date(from);
      end.setUTCMonth(end.getUTCMonth() + 1);
      const rows = db.all(
        `SELECT t.kind,t.type,COUNT(*) AS planned,COUNT(j.closed) AS done,
        SUM(CASE WHEN j.closed<=j.due THEN 1 ELSE 0 END) AS on_time,
        SUM(CASE WHEN j.closed IS NULL AND j.due<? THEN 1 ELSE 0 END) AS overdue
        FROM jobs j JOIN trolleys t ON t.id=j.trolley WHERE j.kind='PM' AND j.due>=? AND j.due<?
        GROUP BY t.kind,t.type ORDER BY t.kind,t.type`,
        Date.now(),
        from,
        end.getTime(),
      );
      return { month, rows };
    },
  };
}
