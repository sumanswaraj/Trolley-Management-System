import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { fail } from '../errors.mjs';
import { requiredText, integer } from '../validation.mjs';
import { requireRole } from '../security.mjs';

/** Secrets are encrypted at rest; the wrapping key is supplied by the deployment. */
export function readerService(repository, encryptionKey) {
  if (encryptionKey && !/^[a-f0-9]{64}$/i.test(encryptionKey))
    throw new Error('DEVICE_ENCRYPTION_KEY must contain 64 hex characters');
  const key = encryptionKey ? Buffer.from(encryptionKey, 'hex') : null;
  const requireKey = () => {
    if (!key) fail(503, 'Configure DEVICE_ENCRYPTION_KEY before provisioning readers');
  };
  const encrypt = (secret) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
    return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('hex')).join('.');
  };
  const decrypt = (value) => {
    const [iv, tag, ciphertext] = value.split('.').map((part) => Buffer.from(part, 'hex'));
    const cipher = createDecipheriv('aes-256-gcm', key, iv);
    cipher.setAuthTag(tag);
    return Buffer.concat([cipher.update(ciphertext), cipher.final()]).toString('utf8');
  };
  const generateSecret = () => randomBytes(32).toString('hex');
  return {
    async list(user) {
      requireRole(user, ['Admin']);
      return {
        configured: Boolean(key),
        readers: await repository.readers(),
        tags: await repository.tags(),
        events: await repository.readerEvents(),
      };
    },
    async create(user, input) {
      requireRole(user, ['Admin']);
      requireKey();
      const id = requiredText(input.id, 'reader ID', 40);
      const name = requiredText(input.name, 'reader name');
      const location = requiredText(input.location, 'reader location');
      if (!(await repository.locationExists(location))) fail(400, 'Unknown reader location');
      const secret = generateSecret();
      await repository.transaction(async () => {
        await repository.insertReader(id, name, location, encrypt(secret), user.id, Date.now());
        await repository.audit(user, 'Reader provisioned', id, { location });
      });
      return { id, secret }; // Returned once; never included in list responses or logs.
    },
    async rotate(user, input) {
      requireRole(user, ['Admin']);
      requireKey();
      const id = requiredText(input.id, 'reader ID');
      if (!(await repository.readerEnabled(id))) fail(404, 'Active reader not found');
      const secret = generateSecret();
      await repository.transaction(async () => {
        await repository.rotateReader(encrypt(secret), id);
        await repository.audit(user, 'Reader credential rotated', id, {});
      });
      return { id, secret };
    },
    async deactivate(user, input) {
      requireRole(user, ['Admin']);
      const id = requiredText(input.id, 'reader ID');
      if (!(await repository.readerExists(id))) fail(404, 'Reader not found');
      await repository.transaction(async () => {
        await repository.disableReader(id);
        await repository.audit(user, 'Reader deactivated', id, {});
      });
    },
    async assignTag(user, input) {
      requireRole(user, ['Admin']);
      const tag = requiredText(input.tag, 'RFID / QR tag', 128);
      const trolley = requiredText(input.trolley, 'trolley');
      if (!(await repository.trolleyExists(trolley))) fail(400, 'Unknown trolley');
      await repository.transaction(async () => {
        if (await repository.conflictingId(tag, trolley))
          fail(409, 'Tag conflicts with another ID');
        const previous = await repository.tag(tag);
        if (previous && previous.trolley !== trolley)
          fail(409, 'Tag is already assigned to another trolley');
        await repository.ensureTag(tag, trolley);
        await repository.audit(user, 'Tag assigned', trolley, { tag });
      });
    },
    async ingest(headers, rawBody, input) {
      requireKey();
      const id = requiredText(headers['x-device-id'], 'reader ID', 40);
      const timestamp = Number(headers['x-device-timestamp']);
      const signature = headers['x-device-signature'];
      const reader = await repository.activeReader(id);
      if (
        !reader ||
        !Number.isSafeInteger(timestamp) ||
        Math.abs(Date.now() - timestamp) > 300000 ||
        typeof signature !== 'string' ||
        !/^[a-f0-9]{64}$/i.test(signature)
      )
        fail(401, 'Invalid reader signature or timestamp');
      const expected = createHmac('sha256', decrypt(reader.encrypted_secret))
        .update(`${timestamp}.${rawBody}`)
        .digest();
      if (!timingSafeEqual(expected, Buffer.from(signature, 'hex')))
        fail(401, 'Invalid reader signature or timestamp');
      const eventId = requiredText(input.eventId, 'event ID', 100);
      const tag = requiredText(input.tag, 'tag', 128);
      const observedAt = integer(input.observedAt, 'observation timestamp');
      const now = Date.now();
      const payloadHash = createHash('sha256')
        .update(JSON.stringify({ eventId, tag, observedAt }))
        .digest('hex');
      return await repository.transaction(async () => {
        const previous = await repository.readerEvent(id, eventId);
        if (previous) {
          if (previous.payload_hash !== payloadHash)
            fail(409, 'Event ID already used for another observation');
          return { id: previous.id, trolley: previous.trolley, duplicate: true };
        }
        if (observedAt > now + 300000 || observedAt < now - 7 * 86400000)
          fail(400, 'Observation must be within the last seven days');
        const mapping = await repository.tag(tag);
        const trolley = mapping?.trolley || (await repository.trolleyExists(tag))?.id || null;
        const inserted = await repository.insertReaderEvent(
          id,
          eventId,
          tag,
          trolley,
          observedAt,
          now,
          reader.location,
          payloadHash,
        );
        await repository.readerSeen(now, id);
        // Observations never silently change trolley location or confirm receipt.
        return { id: Number(inserted.lastInsertRowid), trolley, duplicate: false };
      });
    },
  };
}
