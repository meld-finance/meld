import * as DocumentPicker from 'expo-document-picker';
import { Platform } from 'react-native';

export const MAX_REALIZED_GAINS_CSV_BYTES = 5_000_000;

export type PickedCsv = { filename: string; csv: string };

/** Lets the user choose a broker realized-gains CSV file and reads its UTF-8 text. */
export async function pickCsv(): Promise<PickedCsv | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ['text/csv', 'text/comma-separated-values', 'application/csv', 'application/vnd.ms-excel', 'text/plain'],
    copyToCacheDirectory: true,
  });
  if (result.canceled) return null;
  const asset = result.assets[0]!;
  if (asset.size !== undefined && asset.size > MAX_REALIZED_GAINS_CSV_BYTES) {
    throw new Error('This CSV file is larger than 5 MB. Export a single-year realized gains report.');
  }
  const csv =
    Platform.OS === 'web' && asset.file
      ? await asset.file.text()
      : await (await fetch(asset.uri)).text();
  if (csv.length > MAX_REALIZED_GAINS_CSV_BYTES) {
    throw new Error('This CSV file is larger than 5 MB. Export a single-year realized gains report.');
  }
  if (!csv.trim()) {
    throw new Error('The selected CSV file is empty.');
  }
  return { filename: asset.name, csv };
}
