import { fail } from '../errors.mjs';
import { requiredText, integer } from '../validation.mjs';
import { requireRole, MANAGER_ROLES } from '../security.mjs';

const day = 86400000;

export async function requireReady(db, id) {
  if (await db.openJob(id)) fail(409, 'Maintenance must be completed and verified first');
  if (await db.heldMovement(id)) fail(409, 'Quality release required');
}

export function validatePhoto(encoded) {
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
  return data;
}
async function savePhoto(db, user, job, phase, encoded) {
  if (!encoded) return;
  const data = validatePhoto(encoded);
  await db.insertPhoto(job, phase, data, user.id, Date.now());
}
export async function reportFault(db, user, id, issue, photo) {
  const job = await db.insertRepair(id, issue, user.id, Date.now(), Date.now() + 4 * 3600000);
  await savePhoto(db, user, job.lastInsertRowid, 'Before', photo);
  await db.audit(user, 'Fault reported', id, { issue });
}

export async function schedule(db, user, id, days) {
  if (integer(days, 'interval') > 3650) fail(400, 'Choose an interval up to 3650 days');
  await db.insertSchedule(id, user.id, Date.now(), Date.now() + days * day);
  await db.setInterval(days, id);
  await db.audit(user, 'PM scheduled', id, { days });
}

export function operations(db, policies) {
  async function stationary(user, id, action) {
    const asset = await db.trolley(id);
    if (!asset) fail(404, 'Unknown asset');
    if (action !== 'unload') await policies.requireLocation(user, asset.location, 'depart');
    if (await db.openMovement(id)) fail(409, 'Finish the open movement first');
    return asset;
  }
  async function inspect(user, asset, input) {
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
    await db.insertInspection(asset.id, user.id, Date.now(), JSON.stringify(checks), result, note);
    if (blocked)
      await reportFault(db, user, asset.id, failed.join(', ') + ': ' + note, input.photo);
    if (!asset.active && !failed.length) await db.activate(asset.id);
    await db.audit(user, asset.active ? 'Daily check' : 'Commissioning', asset.id, {
      checks,
      result,
      note,
    });
  }
  async function updateJob(user, asset, job, input) {
    const now = Date.now();
    if (input.action === 'start' && ['Scheduled', 'Reported'].includes(job.stage)) {
      requireRole(user, MANAGER_ROLES);
      if (job.stage === 'Scheduled') await requireReady(db, asset.id);
      await db.startJob(user.id, job.id);
    } else if (input.action === 'finish' && job.stage === 'In repair') {
      requireRole(user, MANAGER_ROLES);
      if (user.id !== job.technician) fail(403, 'Only the assigned technician can finish this job');
      await savePhoto(db, user, job.id, 'After', input.photo);
      const work = requiredText(input.note, 'work and test results', 500);
      await db.finishJob(work, now, job.id);
    } else if (['accept', 'reopen'].includes(input.action) && job.stage === 'Verify') {
      if (user.id === job.technician) fail(403, 'A different person must verify the work');
      if (job.kind === 'PM') requireRole(user, ['Admin', 'Supervisor', 'Quality User']);
      else if (user.id !== job.reporter) {
        requireRole(user, MANAGER_ROLES);
        if (now - job.repaired < 7200000)
          fail(403, 'The reporter has two hours to verify the repair');
      }
      if (input.action === 'reopen') {
        await savePhoto(db, user, job.id, 'Before', input.photo);
        const reason = requiredText(input.note, 'reopen reason', 500);
        await db.reopenJob(reason, job.id);
      } else {
        await db.closeJob(now, job.id);
        if (job.kind === 'PM') await schedule(db, user, asset.id, asset.pm_days);
      }
    } else fail(409, 'Job changed. Refresh and try again');
    await db.audit(user, 'Maintenance ' + input.action, asset.id, {
      job: job.id,
      note: typeof input.note === 'string' ? input.note.slice(0, 500) : '',
    });
  }
  return {
    async save(user, input) {
      await db.transaction(async () => {
        const id = requiredText(input.trolley, 'asset ID');
        const asset = await stationary(user, id, input.action);
        if (input.action === 'unload') {
          await policies.requireLocation(user, asset.location, 'receive');
          await requireReady(db, id);
          if (
            !asset.active ||
            asset.status !== 'In Use' ||
            asset.version !== integer(input.version, 'version')
          )
            fail(409, 'Load changed. Refresh and try again');
          await db.unload(id);
          await db.audit(user, 'Load removed', id, {
            product: asset.product,
            batch: asset.batch,
            qty: asset.qty,
          });
          return;
        }
        if (input.action === 'schedule') {
          requireRole(user, MANAGER_ROLES);
          await schedule(db, user, id, input.days);
          return;
        }
        if (['inspect', 'fault'].includes(input.action)) {
          await requireReady(db, id);
          if (input.action === 'inspect') await inspect(user, asset, input);
          else await reportFault(db, user, id, requiredText(input.note, 'issue', 500), input.photo);
        } else {
          const job = await db.job(integer(input.job, 'job'), id);
          if (!job) fail(404, 'Job not found');
          await updateJob(user, asset, job, input);
        }
        if (asset.active) await db.advanceVersion(id);
      });
    },
    async report(query) {
      const month = query.get('month') || new Date().toISOString().slice(0, 7);
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail(400, 'Invalid month');
      const from = Date.parse(month + '-01T00:00:00Z');
      const end = new Date(from);
      end.setUTCMonth(end.getUTCMonth() + 1);
      const rows = await db.pmReport(Date.now(), from, end.getTime());
      return { month, rows };
    },
  };
}
