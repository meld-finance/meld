import { deterministicId } from '../hash';
import { parseOfx } from '../parsers/ofx';
import type { SyncEnvelope } from '../types';

export type DirectOfxInstitutionPreset = {
  id: string;
  name: string;
  url: string;
  org: string;
  fid: string;
  brokerId?: string;
  kind: 'bank' | 'credit' | 'investment';
};

export const DIRECT_OFX_PRESETS: DirectOfxInstitutionPreset[] = [
  {
    id: 'fidelity-ofx',
    name: 'Fidelity Investments (Direct OFX)',
    url: 'https://ofx.fidelity.com/ftgw/OFX/clients/download',
    org: 'fidelity.com',
    fid: '7776',
    brokerId: 'fidelity.com',
    kind: 'investment',
  },
  {
    id: 'vanguard-ofx',
    name: 'Vanguard (Direct OFX)',
    url: 'https://vesnc.vanguard.com/us/OfxDirectConnectServlet',
    org: 'Vanguard',
    fid: '15103',
    brokerId: 'vanguard.com',
    kind: 'investment',
  },
  {
    id: 'amex-ofx',
    name: 'American Express (Direct OFX)',
    url: 'https://online.americanexpress.com/myca/ofxdl/desktop/desktopDownload.do?request_type=nl_ofxdownload',
    org: 'AMEX',
    fid: '3101',
    kind: 'credit',
  },
  {
    id: 'chase-ofx',
    name: 'JPMorgan Chase (Legacy OFX)',
    url: 'https://ofx.chase.com',
    org: 'B1',
    fid: '10898',
    kind: 'credit',
  },
];

export type DirectOfxConfig = {
  institutionName: string;
  url: string;
  org: string;
  fid: string;
  username: string;
  password: string;
  accountId: string;
  routingId?: string;
  brokerId?: string;
  accountKind: 'checking' | 'savings' | 'credit' | 'investment';
  clientUid?: string;
  appId?: string;
  appVer?: string;
  daysBack?: number;
};

function formatOfxTimestamp(date: Date): string {
  return date.toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

function escapeOfxValue(val: string): string {
  return val.replace(/[<>&]/g, '');
}

/**
 * Builds an OFX 1.03 Direct Connect SGML request envelope for bank, credit card, or brokerage accounts.
 */
export function buildDirectOfxRequest(config: DirectOfxConfig, now = new Date()): string {
  const dtNow = formatOfxTimestamp(now);
  const start = new Date(now.getTime() - (config.daysBack ?? 730) * 86_400_000);
  const dtStart = formatOfxTimestamp(start).slice(0, 8);
  const trnUid = deterministicId('trn', config.accountId, dtNow).slice(0, 32);
  const clientUid = config.clientUid ?? deterministicId('uid', config.username, config.org).slice(4, 36).toUpperCase();
  const appId = config.appId ?? 'QWIN';
  const appVer = config.appVer ?? '2700';

  let messageSet = '';
  if (config.accountKind === 'credit') {
    messageSet = `<CREDITCARDMSGSRQV1>
<CCSTMTTRNRQ>
<TRNUID>${trnUid}
<CCSTMTRQ>
<CCACCTFROM>
<ACCTID>${escapeOfxValue(config.accountId)}
</CCACCTFROM>
<INCTRAN>
<DTSTART>${dtStart}
<INCLUDE>Y
</INCTRAN>
</CCSTMTRQ>
</CCSTMTTRNRQ>
</CREDITCARDMSGSRQV1>`;
  } else if (config.accountKind === 'investment') {
    messageSet = `<INVSTMTMSGSRQV1>
<INVSTMTTRNRQ>
<TRNUID>${trnUid}
<INVSTMTRQ>
<INVACCTFROM>
<BROKERID>${escapeOfxValue(config.brokerId || config.org)}
<ACCTID>${escapeOfxValue(config.accountId)}
</INVACCTFROM>
<INCTRAN>
<DTSTART>${dtStart}
<INCLUDE>Y
</INCTRAN>
<INCOO>Y
<INCPOS>
<INCLUDE>Y
</INCPOS>
<INCBAL>Y
</INVSTMTRQ>
</INVSTMTTRNRQ>
</INVSTMTMSGSRQV1>`;
  } else {
    const acctType = config.accountKind === 'savings' ? 'SAVINGS' : 'CHECKING';
    messageSet = `<BANKMSGSRQV1>
<STMTTRNRQ>
<TRNUID>${trnUid}
<STMTRQ>
<BANKACCTFROM>
<BANKID>${escapeOfxValue(config.routingId || '000000000')}
<ACCTID>${escapeOfxValue(config.accountId)}
<ACCTTYPE>${acctType}
</BANKACCTFROM>
<INCTRAN>
<DTSTART>${dtStart}
<INCLUDE>Y
</INCTRAN>
</STMTRQ>
</STMTTRNRQ>
</BANKMSGSRQV1>`;
  }

  return `OFXHEADER:100
DATA:OFXSGML
VERSION:103
SECURITY:NONE
ENCODING:USASCII
CHARSET:1252
COMPRESSION:NONE
OLDFILEUID:NONE
NEWFILEUID:${trnUid}

<OFX>
<SIGNONMSGSRQV1>
<SONRQ>
<DTCLIENT>${dtNow}
<USERID>${escapeOfxValue(config.username)}
<USERPASS>${escapeOfxValue(config.password)}
<LANGUAGE>ENG
<FI>
<ORG>${escapeOfxValue(config.org)}
<FID>${escapeOfxValue(config.fid)}
</FI>
<APPID>${escapeOfxValue(appId)}
<APPVER>${escapeOfxValue(appVer)}
<CLIENTUID>${escapeOfxValue(clientUid)}
</SONRQ>
</SIGNONMSGSRQV1>
${messageSet}
</OFX>`;
}

/**
 * Connects directly to an institution's OFX server over HTTPS and parses the returned statement.
 */
export async function syncDirectOfx(
  config: DirectOfxConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<SyncEnvelope> {
  const body = buildDirectOfxRequest(config);
  const res = await fetchImpl(config.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-ofx',
      Accept: '*/*, application/x-ofx',
    },
    body,
  });
  if (!res.ok) {
    throw new Error(`Direct OFX server returned HTTP ${res.status}`);
  }
  const text = await res.text();
  const signonCodeMatch = text.match(/<SONRS>[\s\S]*?<STATUS>[\s\S]*?<CODE>(\d+)/i);
  if (signonCodeMatch && signonCodeMatch[1] !== '0') {
    const msgMatch = text.match(/<SONRS>[\s\S]*?<STATUS>[\s\S]*?<MESSAGE>([^<\r\n]+)/i);
    throw new Error(`OFX sign-on rejected (${signonCodeMatch[1]}): ${msgMatch?.[1]?.trim() ?? 'Check credentials or client UID'}`);
  }
  return parseOfx(text, { provider: 'direct_ofx', institutionName: config.institutionName });
}
