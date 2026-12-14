import Fastify from 'fastify';
import 'dotenv/config';

const app = Fastify({ logger: true });

app.get('/health', async () => ({
  status: 'ok',
  service: 'core-service',
}));

const port = Number(process.env.PORT ?? 2026);
const host = process.env.HOST ?? '0.0.0.0';

app.listen({ port, host }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});