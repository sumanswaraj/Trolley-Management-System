import { fail } from '../errors.mjs';

export async function readJson(request, maximum = 32768) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    fail(415, 'Use application/json');
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maximum) fail(413, 'Request too large');
    chunks.push(chunk);
  }
  const rawBody = Buffer.concat(chunks).toString('utf8');
  request.rawBody = rawBody;
  let body;
  try {
    body = JSON.parse(rawBody || '{}');
  } catch {
    fail(400, 'Invalid JSON');
  }
  if (!body || Array.isArray(body) || typeof body !== 'object') fail(400, 'Invalid request');
  return body;
}
