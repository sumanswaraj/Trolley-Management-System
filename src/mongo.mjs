import { AsyncLocalStorage } from 'node:async_hooks';
import { MongoClient } from 'mongodb';

const indexes = {
  users: [{ id: 1 }, { username: 1 }],
  sessions: [{ token: 1 }],
  locations: [{ id: 1 }],
  products: [{ id: 1 }],
  trolleys: [{ id: 1 }],
  trolley_tags: [{ tag: 1 }],
  readers: [{ id: 1 }],
  reader_events: [{ id: 1 }, { reader: 1, event_id: 1 }],
  audit: [{ id: 1 }],
  movements: [{ id: 1 }, { key: 1 }],
  inspections: [{ id: 1 }],
  jobs: [{ id: 1 }],
  job_photos: [{ id: 1 }],
  allowed_routes: [{ source: 1, destination: 1, category: 1 }],
  trolley_categories: [{ trolley_type: 1, category: 1 }],
  user_locations: [{ user_id: 1, location: 1 }],
  incidents: [{ id: 1 }],
  notices: [{ id: 1 }],
  load_inspections: [{ trolley: 1, version: 1 }],
  trolley_photos: [{ trolley: 1 }],
  plant_settings: [{ id: 1 }],
};
const openStates = ['Pending', 'In Transit'];
const initialSettings = {
  id: 1,
  enforce_routes: 0,
  enforce_categories: 0,
  scope_operations: 0,
  transit_limit: 0,
  tolerance: 2,
};
const collectionName = (name) => 'st_' + name;

export async function openMongo(uri, database, restrictLocations = false) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000, promoteBuffers: true });
  try {
    await client.connect();
    const db = client.db(database || undefined);
    if (['test', 'admin', 'config', 'local'].includes(db.databaseName))
      throw new Error('Choose a dedicated plant database');
    const hello = await db.command({ hello: 1 });
    if (!hello.setName && hello.msg !== 'isdbgrid')
      throw new Error('MongoDB transactions require a replica set');
    const collection = (name) => db.collection(collectionName(name));
    for (const [name, keys] of Object.entries(indexes)) {
      await collection(name).createIndexes(keys.map((key) => ({ key, unique: true })));
    }
    await collection('movements').createIndex(
      { trolley: 1 },
      { unique: true, partialFilterExpression: { state: { $in: openStates } } },
    );
    await collection('movements').createIndex({ created: 1 });
    await collection('jobs').createIndex(
      { trolley: 1 },
      {
        unique: true,
        partialFilterExpression: { stage: { $in: ['Reported', 'In repair', 'Verify'] } },
      },
    );
    await collection('jobs').createIndex(
      { trolley: 1, kind: 1 },
      {
        unique: true,
        partialFilterExpression: {
          kind: 'PM',
          stage: { $in: ['Scheduled', 'In repair', 'Verify', 'Reported'] },
        },
      },
    );
    await collection('inspections').createIndex({ trolley: 1, created: -1, id: -1 });
    await collection('job_photos').createIndex({ job: 1, phase: 1, id: -1 });
    await collection('sessions').createIndex({ expires: 1 });
    await collection('plant_settings').updateOne(
      { id: 1 },
      { $setOnInsert: { ...initialSettings, scope_operations: Number(restrictLocations) } },
      { upsert: true },
    );
    await collection('counters').updateOne(
      { _id: 'writes' },
      { $setOnInsert: { value: 0 } },
      { upsert: true },
    );
    return mongoRepository(client, db, collection);
  } catch (error) {
    await client.close();
    throw error;
  }
}

function mongoRepository(client, db, collection) {
  const context = new AsyncLocalStorage();
  const options = () => ({ session: context.getStore() });
  const one = (name, filter, fields) =>
    collection(name).findOne(filter, { ...options(), projection: { _id: 0, ...fields } });
  const all = (name, sort, filter = {}, fields, limit = 0) =>
    collection(name)
      .find(filter, { ...options(), projection: { _id: 0, ...fields } })
      .sort(sort)
      .limit(limit)
      .toArray();
  const aggregate = (name, pipeline) =>
    collection(name)
      .aggregate([...pipeline, { $unset: '_id' }], options())
      .toArray();
  const insert = (name, record) => collection(name).insertOne(record, options());
  const update = (name, id, fields, inc) =>
    collection(name).updateOne({ id }, { $set: fields, ...(inc ? { $inc: inc } : {}) }, options());
  const upsert = (name, filter, fields) =>
    collection(name).updateOne(filter, { $set: fields }, { ...options(), upsert: true });
  const remove = (name, filter) => collection(name).deleteMany(filter, options());
  async function numbered(name, record) {
    const { value: id } = await collection('counters').findOneAndUpdate(
      { _id: name },
      { $inc: { value: 1 } },
      { ...options(), upsert: true, returnDocument: 'after' },
    );
    await insert(name, { id, ...record });
    return { lastInsertRowid: id };
  }
  async function request(write, action) {
    if (context.getStore()) return action();
    return client.withSession((session) =>
      session.withTransaction(
        () =>
          context.run(session, async () => {
            // Serialize plant mutations across servers, including decisions based on a fleet-wide count.
            if (write)
              await collection('counters').updateOne(
                { _id: 'writes' },
                { $inc: { value: 1 } },
                options(),
              );
            return action();
          }),
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
          readPreference: 'primary',
          timeoutMS: 15000,
        },
      ),
    );
  }
  const lookup = (name, localField, as) => ({
    $lookup: { from: collectionName(name), localField, foreignField: 'id', as },
  });
  const joinName = (field, as) => [
    lookup('users', field, '_user'),
    { $set: { [as]: { $first: '$_user.name' } } },
    { $unset: '_user' },
  ];
  const openMovement = (trolley) => one('movements', { trolley, state: { $in: openStates } });
  const trolley = (id) => one('trolleys', { id });
  const location = (id) => one('locations', { id });
  const user = (id) => one('users', { id });
  const tag = (value) => one('trolley_tags', { tag: value });
  const modifyAsset = (id, fields) => update('trolleys', id, fields, { version: 1 });
  const empty = { product: null, batch: '', qty: 0 };
  const insertMovement = (
    trolley,
    source,
    destination,
    product,
    batch,
    qty,
    state,
    requested_by,
    created,
    expected,
    key,
    payload,
    version,
    policy_flags,
    exception_reason,
    requires_quality,
  ) =>
    numbered('movements', {
      trolley,
      source,
      destination,
      product,
      batch,
      qty,
      state,
      requested_by,
      created,
      expected,
      key,
      payload,
      version,
      policy_flags,
      exception_reason,
      requires_quality,
      approved_by: null,
      received_by: null,
      received: null,
      decision_reason: '',
      judgement: null,
      receipt_note: null,
      spare: null,
      counted: null,
      receipt_issue: null,
    });
  const job = (trolley, kind, issue, reporter, created, due, stage) =>
    numbered('jobs', {
      trolley,
      kind,
      issue,
      reporter,
      created,
      due,
      stage,
      technician: null,
      work: null,
      repaired: null,
      closed: null,
      reopens: 0,
    });
  const history = (kind, { cursor, from, to, trolley, limit, filters = {} }) => {
    const audit = kind === 'audit';
    const filter = {};
    if (cursor) filter.id = { $lt: cursor };
    if (from || to)
      filter[audit ? 'ts' : 'created'] = {
        ...(from ? { $gte: from } : {}),
        ...(to ? { $lte: to } : {}),
      };
    if (trolley) filter[audit ? 'entity' : 'trolley'] = trolley;
    for (const field of audit ? ['action'] : ['state', 'product', 'movement_type'])
      if (filters[field]) filter[field] = filters[field];
    if (!audit && Array.isArray(filters.destinations))
      filter.destination = { $in: filters.destinations };
    if (!audit && filters.location)
      filter.$or = [{ source: filters.location }, { destination: filters.location }];
    const extra = [];
    if (filters.operator)
      extra.push({ $match: { [audit ? 'actor_name' : 'requester']: filters.operator } });
    if (filters.q) {
      const fields = audit
        ? ['action', 'entity', 'detail', 'actor_name']
        : [
            'trolley',
            'batch',
            'product',
            'remarks',
            'decision_reason',
            'source',
            'destination',
            'requester',
          ];
      extra.push({
        $match: {
          $expr: {
            $gte: [
              {
                $indexOfCP: [
                  {
                    $toLower: {
                      $concat: fields.flatMap((k, i) => [
                        ...(i ? [' '] : []),
                        { $ifNull: ['$' + k, ''] },
                      ]),
                    },
                  },
                  { $literal: filters.q.toLowerCase() },
                ],
              },
              0,
            ],
          },
        },
      });
    }
    return aggregate(audit ? 'audit' : 'movements', [
      { $match: filter },
      { $sort: { id: -1 } },
      ...(!extra.length ? [{ $limit: limit + 1 }] : []),
      ...joinName(audit ? 'actor' : 'requested_by', audit ? 'actor_name' : 'requester'),
      ...extra,
      ...(extra.length ? [{ $limit: limit + 1 }] : []),
      ...(audit ? [] : joinName('received_by', 'receiver')),
    ]);
  };
  return {
    saveLocation: (id, v) => update('locations', id, v),
    saveProduct: (id, v) => update('products', id, v),
    saveAsset: modifyAsset,
    saveAssetPhoto: (trolley, jpeg) => upsert('trolley_photos', { trolley }, { jpeg }),
    assetPhoto: (trolley) => one('trolley_photos', { trolley }),
    movementDetails: (id, v) => update('movements', id, v),
    revision: (revision_of) => one('movements', { revision_of }),
    correction: (id) => update('movements', id, { correction: 1 }),
    async cycles() {
      const departures = await all(
        'movements',
        { id: -1 },
        { return_due: { $gt: 0 }, state: { $in: ['In Transit', 'Received'] } },
      );
      if (!departures.length) return [];
      const internal = await all('locations', { id: 1 }, { external: 0 }, { id: 1 });
      const arrivals = await all(
        'movements',
        { id: 1 },
        {
          state: 'Received',
          destination: { $in: internal.map((l) => l.id) },
          id: { $gt: departures.at(-1).id },
        },
        { id: 1, trolley: 1, received: 1, destination: 1 },
      );
      const byAsset = new Map();
      let index = arrivals.length;
      return departures.map((m) => {
        while (index && arrivals[index - 1].id > m.id) {
          const a = arrivals[--index];
          byAsset.set(a.trolley, a);
        }
        const a = byAsset.get(m.trolley);
        return {
          movement_id: m.id,
          trolley: m.trolley,
          customer_location: m.destination,
          requested_by: m.requested_by,
          return_due: m.return_due,
          returned_at: a?.received ?? null,
          return_location: a?.destination ?? null,
        };
      });
    },
    receiptTimes: (from, to) =>
      all(
        'movements',
        { received: 1 },
        { received: { $gte: from, $lte: to } },
        { destination: 1, received: 1, expected: 1 },
      ),
    setDisposition: (id, disposition, status) => modifyAsset(id, { disposition, status }),
    saveInspection: (v) =>
      upsert('load_inspections', { trolley: v.trolley, version: v.version }, v),
    loadInspections: () =>
      aggregate('load_inspections', [
        { $sort: { version: -1 } },
        { $group: { _id: '$trolley', data: { $first: '$$ROOT' } } },
        { $replaceWith: '$data' },
      ]),
    lastArrivals: () =>
      aggregate('movements', [
        { $match: { state: 'Received' } },
        { $sort: { id: -1 } },
        {
          $group: {
            _id: '$trolley',
            trolley: { $first: '$trolley' },
            received: { $first: '$received' },
            received_by: { $first: '$received_by' },
            last_source: { $first: '$source' },
          },
        },
        ...joinName('received_by', 'last_receiver'),
      ]),
    incidents: () => all('incidents', { id: -1 }),
    incident: (id) => one('incidents', { id }),
    addIncident: (v) => numbered('incidents', { ...v, version: 1 }),
    editIncident: (id, v) => update('incidents', id, v, { version: 1 }),
    notices: (recipient) => all('notices', { id: -1 }, { recipient }, undefined, 100),
    notify: (recipient, trolley, message, created) =>
      numbered('notices', { recipient, trolley, message, created, seen: 0 }),
    readNotice: (recipient, id) =>
      collection('notices').updateOne({ recipient, id }, { $set: { seen: 1 } }, options()),
    lastReminder: async (recipient, trolley) =>
      (await all('notices', { id: -1 }, { recipient, trolley }, { created: 1 }, 1))[0],
    request,
    transaction: (action) => request(true, action),
    close: () => client.close(),
    healthy: () => db.command({ ping: 1 }),
    audit: (actor, action, entity, details) =>
      numbered('audit', {
        actor: actor.id,
        action,
        entity,
        detail: JSON.stringify(details),
        ts: Date.now(),
      }),
    firstUser: () => one('users', {}, { id: 1 }),
    insertUser: (username, name, role, salt, password) =>
      numbered('users', { username, name, role, salt, password, active: 1 }),
    loginUser: (username) => one('users', { username, active: 1 }),
    user,
    userExists: user,
    users: () => all('users', { id: 1 }, {}, { id: 1, username: 1, name: 1, role: 1, active: 1 }),
    disableUser: (id) => update('users', id, { active: 0 }),
    expireSessions: (now) => remove('sessions', { expires: { $lt: now } }),
    insertSession: (token, user_id, expires) => insert('sessions', { token, user_id, expires }),
    async sessionUser(token, now) {
      const session = await one('sessions', { token, expires: { $gt: now } });
      return (
        session &&
        one('users', { id: session.user_id, active: 1 }, { id: 1, username: 1, name: 1, role: 1 })
      );
    },
    deleteSession: (token) => remove('sessions', { token }),
    revokeSessions: (user_id) => remove('sessions', { user_id }),
    insertLocation: (id, name, external, minimum) =>
      insert('locations', { id, name, external, minimum }),
    insertProduct: (id, name, category, unit) => insert('products', { id, name, category, unit }),
    insertTrolley: (id, type, capacity, location, unit, home, kind, active) =>
      insert('trolleys', {
        id,
        type,
        capacity,
        location,
        unit,
        home,
        kind,
        active,
        version: 1,
        status: 'Available',
        ...empty,
        pm_days: null,
      }),
    setTrolleyDetails: (purchased, cost_centre, max_kg, id) =>
      update('trolleys', id, { purchased, cost_centre, max_kg }),
    conflictingTag: (tag, id) => one('trolley_tags', { tag, trolley: { $ne: id } }),
    conflictingId: (id, except) => (id === except ? null : trolley(id)),
    insertTag: (tag, trolley) => insert('trolley_tags', { tag, trolley }),
    async scan(code) {
      const found = await one('trolleys', { id: code }, { id: 1 });
      if (found) return found;
      const match = await tag(code);
      return match && { id: match.trolley };
    },
    location,
    locationExists: location,
    externalLocation: location,
    trolley,
    trolleyExists: trolley,
    activeTrolley: (id) => one('trolleys', { id, active: 1 }),
    product: (id) => one('products', { id }),
    productExists: (id) => one('products', { id }, { id: 1 }),
    locations: () => all('locations', { id: 1 }),
    products: () => all('products', { id: 1 }),
    fleet: () =>
      aggregate('trolleys', [
        { $sort: { id: 1 } },
        {
          $lookup: {
            from: collectionName('inspections'),
            localField: 'id',
            foreignField: 'trolley',
            pipeline: [{ $sort: { created: -1, id: -1 } }, { $limit: 1 }],
            as: 'latest',
          },
        },
        {
          $set: {
            inspection: { $first: '$latest.result' },
            checked: { $first: '$latest.created' },
          },
        },
        { $unset: 'latest' },
      ]),
    activeMovements: () =>
      aggregate('movements', [
        { $match: { state: { $in: openStates } } },
        { $sort: { id: -1 } },
        ...joinName('requested_by', 'requester'),
      ]),
    recentMovements: () => history('movements', { limit: 49 }),
    recentAudit: () => history('audit', { limit: 49 }),
    history,
    holds: () => all('movements', { id: 1 }, { judgement: 'Hold' }),
    movementForKey: (key) => one('movements', { key }),
    movement: (id) => one('movements', { id }),
    openMovement,
    insertMovement,
    insertReturn: (trolley, source, destination, product, batch, qty, ...args) =>
      insertMovement(trolley, source, destination, product, batch, qty, 'Pending', ...args),
    depart: (product, batch, qty, id) =>
      modifyAsset(id, { status: 'In Transit', product, batch, qty }),
    decide: (state, approved_by, decision_reason, id) =>
      update('movements', id, { state, approved_by, decision_reason }),
    async availableSpare(id, location) {
      if (await openMovement(id)) return null;
      return one('trolleys', { id, location, active: 1, status: 'Available' });
    },
    loadSpare: (product, batch, qty, id) =>
      modifyAsset(id, { product, batch, qty, status: 'In Use' }),
    clearLoad: (id) => update('trolleys', id, empty),
    async recordReceipt(
      state,
      received,
      received_by,
      judgement,
      receipt_note,
      spare,
      counted,
      receipt_issue,
      id,
    ) {
      const previous = await one('movements', { id });
      return update('movements', id, {
        state,
        received: previous.received ?? received,
        received_by: previous.received_by ?? received_by,
        judgement,
        receipt_note,
        spare,
        counted,
        receipt_issue,
      });
    },
    setLoad: (qty, product, batch, id) => update('trolleys', id, { qty, product, batch }),
    arrive: (location, status, id) => modifyAsset(id, { location, status }),
    openJob: (trolley) => one('jobs', { trolley, stage: { $nin: ['Scheduled', 'Closed'] } }),
    heldMovement: (trolley) => one('movements', { trolley, judgement: 'Hold' }),
    insertPhoto: (job, phase, photo, actor, created) =>
      numbered('job_photos', { job, phase, photo, actor, created }),
    photo: (id) => one('job_photos', { id: Number(id) }, { photo: 1 }),
    insertRepair: (id, issue, user, created, due) =>
      job(id, 'Repair', issue, user, created, due, 'Reported'),
    insertSchedule: (id, user, created, due) =>
      job(id, 'PM', 'Preventive maintenance', user, created, due, 'Scheduled'),
    setInterval: (pm_days, id) => update('trolleys', id, { pm_days }),
    insertInspection: (trolley, inspector, created, checks, result, note) =>
      numbered('inspections', { trolley, inspector, created, checks, result, note }),
    activate: (id) => update('trolleys', id, { active: 1 }),
    startJob: (technician, id) => update('jobs', id, { technician, stage: 'In repair' }),
    finishJob: (work, repaired, id) => update('jobs', id, { work, repaired, stage: 'Verify' }),
    reopenJob: (issue, id) =>
      update(
        'jobs',
        id,
        { issue, stage: 'Reported', technician: null, work: null, repaired: null },
        { reopens: 1 },
      ),
    closeJob: (closed, id) => update('jobs', id, { closed, stage: 'Closed' }),
    unload: (id) => modifyAsset(id, { ...empty, status: 'Available' }),
    job: (id, trolley) => one('jobs', { id, trolley }),
    advanceVersion: (id) => modifyAsset(id, {}),
    recentJobs: (since) =>
      aggregate('jobs', [
        { $match: { $or: [{ stage: { $ne: 'Closed' } }, { closed: { $gte: since } }] } },
        { $sort: { due: 1 } },
        ...joinName('reporter', 'reported_by'),
        ...joinName('technician', 'assigned_to'),
        {
          $lookup: {
            from: collectionName('job_photos'),
            localField: 'id',
            foreignField: 'job',
            pipeline: [{ $group: { _id: '$phase', id: { $max: '$id' } } }],
            as: 'photos',
          },
        },
        ...['Before', 'After'].map((phase) => ({
          $set: {
            [phase.toLowerCase() + '_photo']: {
              $first: {
                $map: {
                  input: { $filter: { input: '$photos', cond: { $eq: ['$$this._id', phase] } } },
                  in: '$$this.id',
                },
              },
            },
          },
        })),
        { $unset: 'photos' },
      ]),
    settings: () => one('plant_settings', { id: 1 }),
    limits: () => one('plant_settings', { id: 1 }, { transit_limit: 1, tolerance: 1 }),
    categories: () => all('trolley_categories', { trolley_type: 1, category: 1 }),
    routes: () => all('allowed_routes', { source: 1, destination: 1, category: 1 }),
    scopes: () => all('user_locations', { user_id: 1, location: 1 }),
    setPolicy: (enforce_routes, enforce_categories, scope_operations, transit_limit, tolerance) =>
      update('plant_settings', 1, {
        enforce_routes,
        enforce_categories,
        scope_operations,
        transit_limit,
        tolerance,
      }),
    addCategory: (trolley_type, category) =>
      upsert('trolley_categories', { trolley_type, category }, { category }),
    setRoute: (source, destination, category, requires_quality) =>
      upsert('allowed_routes', { source, destination, category }, { requires_quality }),
    setScope: (user_id, location, can_depart, can_receive) =>
      upsert('user_locations', { user_id, location }, { can_depart, can_receive }),
    transitCount: async () => ({
      n: await collection('movements').countDocuments({ state: 'In Transit' }, options()),
    }),
    scope: (user_id, location) => one('user_locations', { user_id, location }),
    category: (trolley_type, category) => one('trolley_categories', { trolley_type, category }),
    route: (source, destination, category) =>
      one('allowed_routes', { source, destination, category }),
    readers: () =>
      all(
        'readers',
        { id: 1 },
        {},
        { id: 1, name: 1, location: 1, active: 1, created: 1, last_seen: 1 },
      ),
    tags: () => all('trolley_tags', { tag: 1 }),
    readerEvents: () => all('reader_events', { id: -1 }, {}, { payload_hash: 0 }, 50),
    insertReader: (id, name, location, encrypted_secret, created_by, created) =>
      insert('readers', {
        id,
        name,
        location,
        encrypted_secret,
        created_by,
        created,
        active: 1,
        last_seen: null,
      }),
    readerEnabled: (id) => one('readers', { id, active: 1 }, { id: 1 }),
    readerExists: (id) => one('readers', { id }, { id: 1 }),
    rotateReader: (encrypted_secret, id) => update('readers', id, { encrypted_secret }),
    disableReader: (id) => update('readers', id, { active: 0 }),
    tag,
    ensureTag: (tag, trolley) => upsert('trolley_tags', { tag }, { trolley }),
    activeReader: (id) => one('readers', { id, active: 1 }),
    readerEvent: (reader, event_id) => one('reader_events', { reader, event_id }),
    insertReaderEvent: (
      reader,
      event_id,
      tag,
      trolley,
      observed_at,
      received_at,
      location,
      payload_hash,
    ) =>
      numbered('reader_events', {
        reader,
        event_id,
        tag,
        trolley,
        observed_at,
        received_at,
        location,
        payload_hash,
      }),
    readerSeen: (last_seen, id) => update('readers', id, { last_seen }),
    async totals(from, to) {
      const [result] = await aggregate('movements', [
        { $match: { created: { $gte: from, $lte: to } } },
        {
          $group: {
            _id: null,
            requested: { $sum: 1 },
            received: countState('Received'),
            rejected: countState('Rejected'),
            mean_receipt_ms: { $avg: { $subtract: ['$received', '$created'] } },
          },
        },
      ]);
      return result ?? { requested: 0, received: null, rejected: null, mean_receipt_ms: null };
    },
    performance: (from) =>
      byDay(
        { $gte: from },
        {
          requested: { $sum: 1 },
          received: countState('Received'),
          rejected: countState('Rejected'),
        },
      ),
    daily: (from, to) => byDay({ $gte: from, $lte: to }, { count: { $sum: 1 } }),
    pmReport: (now, from, to) =>
      aggregate('jobs', [
        { $match: { kind: 'PM', due: { $gte: from, $lt: to } } },
        lookup('trolleys', 'trolley', 'asset'),
        { $unwind: '$asset' },
        {
          $group: {
            _id: { kind: '$asset.kind', type: '$asset.type' },
            planned: { $sum: 1 },
            done: countState('Closed', 'stage'),
            on_time: {
              $sum: {
                $cond: [
                  { $and: [{ $ne: ['$closed', null] }, { $lte: ['$closed', '$due'] }] },
                  1,
                  0,
                ],
              },
            },
            overdue: {
              $sum: {
                $cond: [{ $and: [{ $eq: ['$closed', null] }, { $lt: ['$due', now] }] }, 1, 0],
              },
            },
          },
        },
        { $set: { kind: '$_id.kind', type: '$_id.type' } },
        { $sort: { kind: 1, type: 1 } },
      ]),
  };
  function countState(value, field = 'state') {
    return { $sum: { $cond: [{ $eq: ['$' + field, value] }, 1, 0] } };
  }
  function byDay(created, fields) {
    return aggregate('movements', [
      { $match: { created } },
      {
        $group: {
          _id: { $dateToString: { date: { $toDate: '$created' }, format: '%Y-%m-%d' } },
          ...fields,
        },
      },
      { $sort: { _id: 1 } },
      { $set: { day: '$_id' } },
    ]);
  }
}
