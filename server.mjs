import { fileURLToPath } from 'node:url';
import { createApp } from './src/http/application.mjs';

export { createApp } from './src/http/application.mjs';

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 8080);
  let app;
  try {
    app = await createApp({
      production: process.argv.includes('--production') || process.env.NODE_ENV === 'production',
      mongoUri: process.env.MONGODB_URI,
      mongoDatabase: process.env.MONGODB_DB,
    });
  } catch (error) {
    if (!process.env.MONGODB_URI) throw error;
    console.error(
      'MongoDB startup failed. Check the connection, replica set, database name, permissions and bootstrap settings.',
    );
    process.exit(1);
  }
  const { server, repository } = app;
  server.listen(port, host, () => {
    console.log(
      JSON.stringify({
        event: 'started',
        host,
        port,
        storage: process.env.MONGODB_URI ? 'mongodb' : 'sqlite',
      }),
    );
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      console.log(JSON.stringify({ event: 'shutdown', signal }));
      server.close(async () => {
        await repository.close();
        process.exit(0);
      });
      setTimeout(() => {
        server.closeAllConnections();
      }, 5000).unref();
    });
  }
}
