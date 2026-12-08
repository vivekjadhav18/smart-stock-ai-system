import 'dotenv/config';
import { createApp } from './src/server/app.ts';

async function startServer(): Promise<void> {
  const app = await createApp({ enableVite: true });
  const PORT = Number(process.env.PORT || 3000);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SmartStock AI server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SmartStock AI server:', err);
  process.exit(1);
});
