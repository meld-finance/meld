import { AlertSettings, DEFAULT_ALERT_SETTINGS } from '@meld/shared';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { alertSettings } from '../db/schema';
import { getSingletonSettings, saveSingletonSettings } from './settings';

export async function getAlertSettings(db: Db): Promise<AlertSettings> {
  return getSingletonSettings(
    alertSettings,
    AlertSettings,
    DEFAULT_ALERT_SETTINGS,
    () => db.query.alertSettings.findFirst({ where: eq(alertSettings.id, 1) }),
    true,
  );
}

export async function saveAlertSettings(db: Db, settings: AlertSettings): Promise<AlertSettings> {
  await saveSingletonSettings(db, alertSettings, settings);
  return settings;
}
