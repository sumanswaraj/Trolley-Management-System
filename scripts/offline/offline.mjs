import { sample } from './sample.mjs';
const { server, db, password } = await sample();
server.listen(0, '127.0.0.1', () => {
  console.log(`
  Trolley Management Software   |   Offline test
  Open this address in your browser

  http://127.0.0.1:${server.address().port}

  Username   admin
  Password   ${password}

  Other test users   operator, supervisor, quality
  Use the same temporary password for each account.

  Keep this window open. Press Ctrl+C to stop.
  Sample data and edits reset when you stop the app.
 `);
});
process.on('SIGINT', () => {
  server.close(() => db.close());
  server.closeAllConnections();
});
