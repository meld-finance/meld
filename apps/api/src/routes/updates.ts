import type { UpdateInstallResponse, UpdateState } from '@meld/shared';
import type { FastifyInstance } from 'fastify';
import type { DesktopUpdater } from '../services/updater';

/** Desktop app update controls over HTTP (for phones and browsers connected to the desktop app). */
export async function registerUpdateRoutes(app: FastifyInstance, updater: DesktopUpdater) {
  app.get('/updates', async (): Promise<UpdateState> => updater.getState());
  app.post('/updates/check', async (): Promise<UpdateState> => updater.check());
  app.post('/updates/download', async (): Promise<UpdateState> => updater.download());
  app.post('/updates/install', async (): Promise<UpdateInstallResponse> => updater.install());
}
