import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../database.mjs';
import { fail, AppError } from '../errors.mjs';
import { sessionCookie } from '../security.mjs';
import { accountService } from '../services/accounts.mjs';
import { masterService } from '../services/masters.mjs';
import { movementService } from '../services/movements.mjs';
import { labelService } from '../services/labels.mjs';
import { policyService } from '../services/policies.mjs';
import { exportReport } from '../services/exports.mjs';
import { followUp, deadlines } from '../services/follow-up.mjs';
import { MANAGER_ROLES, requireRole } from '../security.mjs';
import { reportService, reportData } from '../services/reports.mjs';
import { readerService } from '../services/readers.mjs';
import { operations } from '../services/operations.mjs';
import { readJson } from './body.mjs';

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const STATIC_FILES = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/master-import.js': ['master-import.js', 'text/javascript'],
  '/insights.js': ['insights.js', 'text/javascript'],
  '/api.js': ['api.js', 'text/javascript'],
  '/ui.js': ['ui.js', 'text/javascript'],
  '/views.js': ['views.js', 'text/javascript'],
  '/operations.js': ['operations.js', 'text/javascript'],
  '/scanner.js': ['scanner.js', 'text/javascript'],
  '/policy-views.js': ['policy-views.js', 'text/javascript'],
  '/reader-views.js': ['reader-views.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
  '/warehouse.svg': ['warehouse.svg', 'image/svg+xml'],
};

export async function createApp({
  mongoUri,
  mongoDatabase,
  production = false,
  dbPath = join(projectRoot, 'data', 'trolley.sqlite'),
  adminPassword = process.env.ADMIN_PASSWORD,
  secureCookie = process.env.SECURE_COOKIE === 'true',
  deviceEncryptionKey = process.env.DEVICE_ENCRYPTION_KEY,
  logger = (record) => console.log(JSON.stringify(record)),
} = {}) {
  if (production && (!mongoUri?.trim() || !mongoDatabase?.trim() || !secureCookie))
    throw new Error('Production requires MONGODB_URI, MONGODB_DB and SECURE_COOKIE=true.');
  if (mongoDatabase && !mongoUri) throw new Error('MONGODB_DB requires MONGODB_URI');
  const repository = mongoUri
    ? await (await import('../mongo.mjs')).openMongo(mongoUri, mongoDatabase, production)
    : openDatabase(dbPath);
  let accounts;
  try {
    accounts = await repository.transaction(() => accountService(repository, adminPassword));
  } catch (error) {
    await repository.close();
    throw error;
  }
  const policies = policyService(repository);
  const masters = masterService(repository, policies);
  const movements = movementService(repository, policies);
  const plant = operations(repository, policies);
  const reports = reportService(repository);
  const labels = labelService(repository);
  let readers;
  try {
    readers = readerService(repository, deviceEncryptionKey);
  } catch (error) {
    await repository.close();
    throw error;
  }

  const server = http.createServer(async (request, response) => {
    const startedAt = Date.now();
    const requestId = randomUUID();
    let pathname = '/';
    const send = (status, data, headers = {}) => {
      response.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...headers,
      });
      response.end(JSON.stringify(data));
    };
    response.setHeader('X-Request-ID', requestId);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    response.setHeader('X-Frame-Options', 'DENY');
    response.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    response.on('finish', () =>
      logger({
        event: 'http_request',
        requestId,
        method: request.method,
        path: pathname,
        status: response.statusCode,
        durationMs: Date.now() - startedAt,
      }),
    );
    try {
      const url = new URL(request.url, 'http://localhost');
      pathname = url.pathname;
      if (!pathname.startsWith('/api/')) {
        if (request.method !== 'GET') fail(405, 'Method not allowed');
        if (pathname === '/vendor/jsqr.js') {
          const content = readFileSync(join(projectRoot, 'node_modules/jsqr/dist/jsQR.js'));
          response.setHeader('Cache-Control', 'public, max-age=3600');
          response.writeHead(200, { 'Content-Type': 'text/javascript' });
          return response.end(content);
        }
        const file = STATIC_FILES[pathname];
        if (!file) fail(404, 'Page not found');
        const content = readFileSync(join(projectRoot, 'public', file[0]));
        response.setHeader(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
        );
        response.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-cache' });
        return response.end(content);
      }
      if (!['GET', 'POST'].includes(request.method)) fail(405, 'Method not allowed');
      if (pathname === '/api/health' && request.method === 'GET') {
        await repository.healthy();
        return send(200, { status: 'ok' });
      }
      // Do not trust forwarded headers. The reverse proxy must preserve Host.
      const expectedOrigin = `${secureCookie ? 'https' : 'http'}://${request.headers.host}`;
      if (
        request.method === 'POST' &&
        (request.headers['sec-fetch-site'] === 'cross-site' ||
          (request.headers.origin !== undefined && request.headers.origin !== expectedOrigin))
      ) {
        fail(403, 'Cross-origin request blocked');
      }
      const bulk = pathname === '/api/masters/import' && request.method === 'POST';
      if (bulk)
        await repository.request(false, async () => {
          const { user } = await accounts.authenticate(request.headers.cookie);
          requireRole(user, MANAGER_ROLES);
        });
      const input =
        request.method === 'POST' ? await readJson(request, bulk ? 1048576 : 32768) : {};
      const result = await repository.request(request.method === 'POST', async () => {
        const reply =
          (...args) =>
          () =>
            send(...args);
        if (pathname === '/api/login' && request.method === 'POST') {
          const result = await accounts.login(input, request.socket.remoteAddress);
          return reply(200, result.user, {
            'Set-Cookie': sessionCookie(result.token, secureCookie),
          });
        }
        if (pathname === '/api/reader-events' && request.method === 'POST') {
          return reply(201, await readers.ingest(request.headers, request.rawBody, input));
        }
        const { user, token } = await accounts.authenticate(request.headers.cookie);
        if (
          request.method === 'POST' &&
          [
            '/api/inspections',
            '/api/trolleys/status',
            '/api/locations/area',
            '/api/products/details',
          ].includes(pathname)
        ) {
          await masters.update(user, pathname.slice(5), input);
          return reply(200, { ok: true });
        }
        if (bulk) return reply(200, await masters.import(user, input));
        if (pathname === '/api/masters/edit' && request.method === 'POST') {
          await masters.edit(user, input);
          return reply(200, { ok: true });
        }
        if (pathname === '/api/asset-photo' && request.method === 'GET')
          return reply(200, (await repository.assetPhoto(url.searchParams.get('id'))) || {});
        if (pathname === '/api/follow-up' && request.method === 'POST')
          return reply(200, (await followUp(repository, user, input)) ?? { ok: true });
        if (pathname === '/api/deadlines' && request.method === 'GET')
          return reply(200, await deadlines(repository));
        if (pathname === '/api/reports/data' && request.method === 'GET') {
          const report = await reportData(repository, plant, url.searchParams);
          const format = url.searchParams.get('format');
          if (!format) return reply(200, report);
          return async () => {
            const file = await exportReport(report, format);
            response.writeHead(200, {
              'Content-Type': file.type,
              'Content-Disposition': 'attachment; filename="' + file.filename + '"',
              'Cache-Control': 'no-store',
            });
            response.end(file.buffer);
          };
        }
        const labelRoute = pathname.match(/^\/api\/(trolleys|locations)\/([^/]+)\/label$/);
        if (labelRoute && request.method === 'GET') {
          let id;
          try {
            id = decodeURIComponent(labelRoute[2]);
          } catch {
            fail(400, 'Invalid label ID');
          }
          const svg = await labels.svg(id, labelRoute[1]);
          return () => {
            response.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
            response.writeHead(200, {
              'Content-Type': 'image/svg+xml',
              'Cache-Control': 'no-store',
            });
            response.end(svg);
          };
        }
        if (pathname === '/api/me' && request.method === 'GET') return reply(200, user);
        if (pathname === '/api/logout' && request.method === 'POST') {
          await accounts.logout(user, token);
          return reply(200, { ok: true }, { 'Set-Cookie': sessionCookie('', secureCookie, 0) });
        }
        if (pathname === '/api/state' && request.method === 'GET')
          return reply(200, await masters.state(user));
        const photo = pathname.match(/^\/api\/job-photos\/(\d+)$/);
        if (photo && request.method === 'GET') {
          const row = await repository.photo(photo[1]);
          if (!row) fail(404, 'Photo not found');
          return () => {
            response.writeHead(200, {
              'Content-Type': 'image/jpeg',
              'Cache-Control': 'no-store',
              'Content-Security-Policy': "default-src 'none'; sandbox",
              'Cross-Origin-Resource-Policy': 'same-origin',
            });
            response.end(row.photo);
          };
        }
        if (pathname === '/api/operations' && request.method === 'POST') {
          await plant.save(user, input);
          return reply(200, { ok: true });
        }
        if (pathname === '/api/scan' && request.method === 'GET') {
          const code = url.searchParams.get('code') || '';
          const match = await labels.scan(code);
          if (url.searchParams.has('station') && match.kind !== 'location')
            return reply(
              200,
              await movements.atStation(user, url.searchParams.get('station'), match.id),
            );
          return reply(200, match);
        }
        if (pathname === '/api/reports/pm' && request.method === 'GET')
          return reply(200, await plant.report(url.searchParams));
        if (pathname === '/api/policies' && request.method === 'GET')
          return reply(200, await policies.describe(user));
        if (pathname === '/api/policies/settings' && request.method === 'POST') {
          await policies.configure(user, input);
          return reply(200, { ok: true });
        }
        const policyRoute = pathname.match(/^\/api\/policies\/(categories|routes|scopes)$/);
        if (policyRoute && request.method === 'POST') {
          await policies.addRule(user, policyRoute[1], input);
          return reply(200, { ok: true });
        }
        if (pathname === '/api/history' && request.method === 'GET')
          return reply(200, await reports.history(user, 'movements', url.searchParams));
        if (pathname === '/api/audit' && request.method === 'GET')
          return reply(200, await reports.history(user, 'audit', url.searchParams));
        if (pathname === '/api/reports/summary' && request.method === 'GET')
          return reply(200, await reports.summary(user, url.searchParams));
        if (pathname === '/api/readers' && request.method === 'GET')
          return reply(200, await readers.list(user));
        if (pathname === '/api/readers' && request.method === 'POST')
          return reply(201, await readers.create(user, input));
        if (pathname === '/api/readers/rotate' && request.method === 'POST')
          return reply(200, await readers.rotate(user, input));
        if (pathname === '/api/readers/deactivate' && request.method === 'POST') {
          await readers.deactivate(user, input);
          return reply(200, { ok: true });
        }
        if (pathname === '/api/tags' && request.method === 'POST') {
          await readers.assignTag(user, input);
          return reply(200, { ok: true });
        }
        if (pathname === '/api/users' && request.method === 'GET')
          return reply(200, await accounts.list(user));
        if (pathname === '/api/users' && request.method === 'POST') {
          await accounts.create(user, input);
          return reply(201, { ok: true });
        }
        if (pathname === '/api/users/deactivate' && request.method === 'POST') {
          await accounts.deactivate(user, input);
          return reply(200, { ok: true });
        }
        const masterRoute = pathname.match(/^\/api\/(locations|products|trolleys)$/);
        if (masterRoute && request.method === 'POST') {
          await masters.create(user, masterRoute[1], input);
          return reply(201, { ok: true });
        }
        if (pathname === '/api/movements/check' && request.method === 'POST')
          return reply(200, await movements.request(user, input, true));
        if (pathname === '/api/movements' && request.method === 'POST') {
          return reply(201, await movements.request(user, input));
        }
        const actionRoute = pathname.match(
          /^\/api\/movements\/(\d+)\/(approve|reject|correct|receive|resolve)$/,
        );
        if (actionRoute && request.method === 'POST') {
          return reply(
            200,
            await movements.transition(user, Number(actionRoute[1]), actionRoute[2], input),
          );
        }
        fail(404, 'API route not found');
      });
      await result();
    } catch (error) {
      const conflict = error.code === 11000 || /UNIQUE constraint/.test(error.message);
      const status = error instanceof AppError ? error.status : conflict ? 409 : 500;
      if (status === 500)
        logger({
          event: 'server_error',
          requestId,
          error: mongoUri ? 'Database or service error' : error.message,
        });
      send(status, {
        error:
          status === 500
            ? 'Server error'
            : conflict
              ? 'This record already exists or the trolley has an open movement'
              : error.message,
        requestId,
      });
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;
  return { server, db: repository.raw, repository };
}
