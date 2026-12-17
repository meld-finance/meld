import { describe, expect, it } from 'vitest';
import {
  CsvParseError,
  extractFilenameMask,
  normalizeTicker,
  parseRealizedGainsCsv,
  sanitizeImportFilename,
  tickerMatchKey,
} from './realized-gains-csv';

describe('realized-gains-csv helpers', () => {
  it('masks 6+ digit runs in uploaded filenames while keeping the basename', () => {
    expect(sanitizeImportFilename('C:\\Users\\demo\\Realized_Gain_Loss_Account_X12345678_987654321_allTerm.csv')).toBe(
      'Realized_Gain_Loss_Account_X••••5678_••••4321_allTerm.csv',
    );
    expect(sanitizeImportFilename('Realized_2026_1234.csv')).toBe('Realized_2026_1234.csv');
  });

  it('extracts 4-digit account masks from single-account filenames without false positives', () => {
    expect(extractFilenameMask('Realized_Gain_Loss_Account_X77763979_allTerm.csv')).toBe('3979');
    expect(extractFilenameMask('Realized_Gain_Loss_Account_638130977_allTerm.csv')).toBe('0977');
    expect(extractFilenameMask('Realized_Gain_Loss_Account_X••••3979_allTerm.csv')).toBe('3979');
    expect(extractFilenameMask('Realized_Gain_Loss_X11119876.csv')).toBe('9876');
    expect(extractFilenameMask('Schwab_Brokerage_...4321_2026.csv')).toBe('4321');
    expect(extractFilenameMask('Realized_2026_1234.csv')).toBeNull();
    expect(extractFilenameMask('realized_gains_20261217.csv')).toBeNull();
    expect(extractFilenameMask('Account_2026.csv')).toBeNull();
  });

  it('normalizes tickers and strips parenthesized CUSIPs', () => {
    expect(normalizeTicker(' msft(594918104) ')).toBe('MSFT');
    expect(normalizeTicker('brk.b')).toBe('BRK.B');
    expect(tickerMatchKey('BRK.B')).toBe('BRKB');
    expect(tickerMatchKey('brk/b')).toBe('BRKB');
  });
});

describe('parseRealizedGainsCsv', () => {
  it('parses Fidelity CSV with tabs, CUSIP tickers, trailing commas, multi-account, broker ST/LT override, and disclaimers', () => {
    const csv = [
      'Account,Symbol(CUSIP),Security Description,Quantity,Date Acquired,Date Sold,Proceeds,Cost Basis,Short Term Gain/Loss,Long Term Gain/Loss',
      '"\t11112222",VTI(922908769),VANGUARD INDEX FDS TOTAL STK MKT,2.0000,01/15/2026,04/10/2026,$500.00,$550.00, --, -$50.00,',
      '"\tX88889999",ACME(000111222),ACME CORP,10.5000,02/01/2021,11/18/2026,"$2,100.00","$1,000.00", --,"+$1,100.00",',
      '"\tX88889999",ACME(000111222),ACME CORP,5.0000,05/16/2022,11/18/2026,"$1,000.00","$600.00", --,"+$400.00",',
      '"\tX88889999",ACME(000111222),ACME CORP,4.0000,Various,07/15/2026,$800.00,$900.00, -$100.00, --,',
      '',
      '"The data and information in this spreadsheet is provided for informational purposes only."',
      'Date downloaded Dec-01-2026 11:00 p.m. ET',
    ].join('\r\n');

    const parsed = parseRealizedGainsCsv(csv);
    expect(parsed.broker).toBe('fidelity');
    expect(parsed.detectedYears).toEqual([2026]);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.lots).toHaveLength(4);

    // Note: VTI acquired 01/15/2026 and sold 04/10/2026 honors Fidelity's Long Term column directly.
    expect(parsed.lots[0]).toEqual({
      accountKey: 'csv-0',
      accountMask: '2222',
      symbol: 'VTI',
      securityName: 'VANGUARD INDEX FDS TOTAL STK MKT',
      quantity: 2,
      dateAcquired: '2026-01-15',
      dateSold: '2026-04-10',
      proceeds: 500,
      costBasis: 550,
      shortTermGain: 0,
      longTermGain: -50,
      washSaleDisallowed: 0,
    });
    expect(parsed.lots[1]).toMatchObject({
      accountKey: 'csv-1',
      accountMask: '9999',
      symbol: 'ACME',
      quantity: 10.5,
      proceeds: 2100,
      costBasis: 1000,
      shortTermGain: 0,
      longTermGain: 1100,
    });
    expect(parsed.lots[3]).toMatchObject({
      accountKey: 'csv-1',
      accountMask: '9999',
      symbol: 'ACME',
      dateAcquired: null,
      dateSold: '2026-07-15',
      shortTermGain: -100,
      longTermGain: 0,
    });
    // Raw account numbers are never returned anywhere.
    expect(JSON.stringify(parsed)).not.toContain('11112222');
    expect(JSON.stringify(parsed)).not.toContain('X88889999');

    // Multi-account CSV with an Account column must not be overridden by options.filename.
    const withFilename = parseRealizedGainsCsv(csv, { filename: 'Realized_Gain_Loss_Account_X77763979_allTerm.csv' });
    expect(withFilename.lots[0]!.accountMask).toBe('2222');
    expect(withFilename.lots[1]!.accountMask).toBe('9999');
  });

  it('parses single-account Fidelity CSV (no Account column) and uses filename account mask fallback', () => {
    const csv = [
      'Symbol(CUSIP),Security Description,Quantity,Date Acquired,Date Sold,Proceeds,Cost Basis,Short Term Gain/Loss,Long Term Gain/Loss',
      'MSFT(594918104),MICROSOFT CORP,42.5690,08/16/2021,11/18/2026,"$21,628.86","$12,466.33", --,"+$9,162.53",',
      'MSFT(594918104),MICROSOFT CORP,36.0190,08/15/2025,05/12/2026,"$14,926.68","$18,819.21"," -$3,892.53", --,',
      '',
      'Date downloaded Dec-17-2026 12:34 p.m. ET',
    ].join('\r\n');

    const parsed = parseRealizedGainsCsv(csv, { filename: 'Realized_Gain_Loss_Account_X77763979_allTerm.csv' });
    expect(parsed.broker).toBe('fidelity');
    expect(parsed.lots).toHaveLength(2);
    expect(parsed.lots[0]).toMatchObject({
      accountKey: 'csv-0',
      accountMask: '3979',
      symbol: 'MSFT',
      shortTermGain: 0,
      longTermGain: 9162.53,
    });
    expect(parsed.lots[1]).toMatchObject({
      accountKey: 'csv-0',
      accountMask: '3979',
      symbol: 'MSFT',
      shortTermGain: -3892.53,
      longTermGain: 0,
    });
    expect(JSON.stringify(parsed)).not.toContain('77763979');
  });

  it('parses Charles Schwab CSV with preamble mask, Term column, parentheses negatives, and Total rows', () => {
    const csv = [
      '"Realized Gain/Loss for Brokerage ...4321 from 01/01/2026 to 12/01/2026"',
      'Symbol,Name,Opened Date,Closed Date,Quantity,Proceeds,Cost Basis (CB),Gain/Loss ($),Term,Disallowed Loss',
      'VXUS,VANGUARD TOTAL INTL,01/10/2026,06/15/2026,50,$3000.00,$3400.00,($400.00),Short Term,$0.00',
      'VOO,VANGUARD S&P 500,01/10/2023,08/20/2026,10,$5000.00,$3500.00,$1500.00,Long Term,$0.00',
      'Total,,, ,60,$8000.00,$6900.00,$1100.00,,',
    ].join('\n');

    const parsed = parseRealizedGainsCsv(csv);
    expect(parsed.broker).toBe('schwab');
    expect(parsed.lots).toHaveLength(2);
    expect(parsed.lots[0]).toMatchObject({
      accountKey: 'csv-0',
      accountMask: '4321',
      symbol: 'VXUS',
      quantity: 50,
      shortTermGain: -400,
      longTermGain: 0,
    });
    expect(parsed.lots[1]).toMatchObject({
      accountMask: '4321',
      symbol: 'VOO',
      shortTermGain: 0,
      longTermGain: 1500,
    });
  });

  it('parses Vanguard Realized Gains CSV, E*TRADE CSV, and generic CSV with wash sales', () => {
    const vanguardCsv = [
      'Account Number,Investment Name,Symbol,Shares,Acquisition Date,Disposal Date,Proceeds,Cost Basis,Short-Term Gain/Loss,Long-Term Gain/Loss',
      '99887766,Vanguard 500 Index,VFIAX,12.5,2024-01-05,2026-03-10,6000.00,4500.00,0.00,1500.00',
    ].join('\n');
    const vg = parseRealizedGainsCsv(vanguardCsv);
    expect(vg.broker).toBe('vanguard');
    expect(vg.lots[0]).toMatchObject({
      accountMask: '7766',
      symbol: 'VFIAX',
      quantity: 12.5,
      dateAcquired: '2024-01-05',
      dateSold: '2026-03-10',
      longTermGain: 1500,
    });
    expect(JSON.stringify(vg)).not.toContain('99887766');

    const etradeCsv = [
      'Symbol,Qty.,Date Acquired,Date Sold,Total Proceeds,Adjusted Cost,Adjusted Gain/Loss,Term,Wash Sale Loss Disallowed',
      'XYZ,20,03/01/2026,05/01/2026,1800,2200,-100,Short,300',
    ].join('\n');
    const et = parseRealizedGainsCsv(etradeCsv);
    expect(et.broker).toBe('etrade');
    expect(et.lots[0]).toMatchObject({
      symbol: 'XYZ',
      proceeds: 1800,
      costBasis: 2200,
      shortTermGain: -100,
      washSaleDisallowed: 300,
    });

    const genericCsv = [
      'Ticker,Date Acquired,Date Sold,Proceeds,Cost Basis',
      'SPY,2024-01-01,2026-02-01,5500,4000',
      'QQQ,2026-01-01,2026-02-01,3000,3200',
    ].join('\n');
    const gen = parseRealizedGainsCsv(genericCsv);
    expect(gen.broker).toBe('generic');
    expect(gen.lots[0]).toMatchObject({ symbol: 'SPY', longTermGain: 1500, shortTermGain: 0 });
    expect(gen.lots[1]).toMatchObject({ symbol: 'QQQ', shortTermGain: -200, longTermGain: 0 });
  });

  it('detects Vanguard Activity/OFX downloads and explains where to export Realized Gains', () => {
    const ofxCsv = [
      'Account Number,Investment Name,Symbol,Shares,Share Price,Total Value,',
      '12345678,SAMPLE INDEX FUND,VTI,10,250,2500,',
      '',
      'Account Number,Trade Date,Settlement Date,Transaction Type,Transaction Description,Investment Name,Symbol,Shares,Share Price,Principal Amount,Commissions and Fees,Net Amount,Accrued Interest,Account Type,',
      '12345678,2026-11-30,2026-12-01,Sell,Sell,SAMPLE INDEX FUND,VTI,-5.0,250.0,1250.00,0.0,1250.00,0.0,CASH,',
    ].join('\n');

    expect(() => parseRealizedGainsCsv(ofxCsv)).toThrowError(CsvParseError);
    try {
      parseRealizedGainsCsv(ofxCsv);
    } catch (err) {
      expect(err).toBeInstanceOf(CsvParseError);
      expect((err as CsvParseError).code).toBe('activity_only_vanguard');
      expect((err as CsvParseError).message).toContain('Portfolio → Cost Basis → Realized gains/losses');
      expect((err as CsvParseError).message).toContain('expand each account');
      expect((err as CsvParseError).message).toContain('Download center');
    }
  });

  it('parses Vanguard Cost Basis Realized Summary CSV with preamble, Symbol/Cusip, and standalone wash-sale rows', () => {
    const vgSummary = [
      '"Generated 12/01/2026"',
      '""',
      '"1. Wash sales may only reflect activity in this account."',
      '"Vanguard does not provide tax advice."',
      '""',
      '"Account","Symbol/Cusip","Name","Position type","Date sold","Date acquired","Covered/Noncovered","Event","Cost basis method","Quantity","Total cost","Proceeds","Short-term gain/loss","Long-term gain/loss","Total gain/loss"',
      '"11223344","VTI","Sample Stock ETF"," - ","10/15/2026","02/01/2023","Covered","Sell","SpecID","10","2000.00","1500.00"," - ","-500.00","-500.00"',
      '"11223344","VTI","Sample Stock ETF"," - "," - "," - "," - ","Wash sale adjustments from transactions on 10/15/2026"," - "," - "," - "," - ","0.00","125.50","125.50"',
    ].join('\n');

    const res = parseRealizedGainsCsv(vgSummary);
    expect(res.broker).toBe('vanguard');
    expect(res.warnings).toEqual([]);
    expect(res.lots).toHaveLength(2);
    expect(res.lots[1]).toMatchObject({
      accountMask: '3344',
      symbol: 'VTI',
      quantity: 0,
      dateAcquired: null,
      dateSold: '2026-10-15',
      proceeds: 0,
      costBasis: 0,
      shortTermGain: 0,
      longTermGain: 125.5,
      washSaleDisallowed: 125.5,
    });
    expect(JSON.stringify(res)).not.toContain('11223344');

    // Without Vanguard preamble, Symbol/Cusip + Covered/Noncovered still detects Vanguard instead of Fidelity.
    const noPreamble = [
      '"Account","Symbol/Cusip","Name","Position type","Date sold","Date acquired","Covered/Noncovered","Event","Cost basis method","Quantity","Total cost","Proceeds","Short-term gain/loss","Long-term gain/loss","Total gain/loss"',
      '"55667788","VXUS","Sample Intl ETF"," - "," - "," - "," - ","Wash sale adjustments from transactions on 11/2/2026"," - "," - "," - "," - ","0.00","80.00","80.00"',
      '"55667788","VXUS","Sample Intl ETF"," - ","11/04/2026","01/10/2024","Covered","Sell","SpecID","5","300.00","200.00"," - ","-100.00","-100.00"',
      '"55667788","BND","Sample Bond ETF"," - "," - "," - "," - ","Wash sale adjustments from transactions on 11/2/2026"," - "," - "," - "," - ","40.00","0.00","40.00"',
    ].join('\n');
    const np = parseRealizedGainsCsv(noPreamble);
    expect(np.broker).toBe('vanguard');
    expect(np.warnings).toEqual([]);
    expect(np.lots).toHaveLength(3);
    // Deferred VXUS wash row attaches to the later closed lot date (2026-11-04); standalone BND falls back to 2026-11-02.
    expect(np.lots.find((l) => l.symbol === 'VXUS' && l.quantity === 0)?.dateSold).toBe('2026-11-04');
    expect(np.lots.find((l) => l.symbol === 'BND')).toMatchObject({
      dateSold: '2026-11-02',
      shortTermGain: 40,
      washSaleDisallowed: 40,
    });

    // Multi-date same-symbol sales: wash sale event date (11/2/2026) attaches to 2026-11-02 rather than the newer/later row (03/10/2026).
    const multiDate = [
      '"Account","Symbol/Cusip","Name","Position type","Date sold","Date acquired","Covered/Noncovered","Event","Cost basis method","Quantity","Total cost","Proceeds","Short-term gain/loss","Long-term gain/loss","Total gain/loss"',
      '"55667788","VOO","Sample S&P ETF"," - ","11/02/2026","01/10/2024","Covered","Sell","SpecID","5","1000.00","900.00"," - ","-100.00","-100.00"',
      '"55667788","VOO","Sample S&P ETF"," - ","03/10/2026","01/10/2024","Covered","Sell","SpecID","5","1000.00","1100.00"," - ","100.00","100.00"',
      '"55667788","VOO","Sample S&P ETF"," - "," - "," - "," - ","Wash sale adjustments from transactions on 11/2/2026"," - "," - "," - "," - ","0.00","50.00","50.00"',
    ].join('\n');
    const md = parseRealizedGainsCsv(multiDate);
    expect(md.lots[2]).toMatchObject({
      symbol: 'VOO',
      quantity: 0,
      dateSold: '2026-11-02',
      longTermGain: 50,
      washSaleDisallowed: 50,
    });
  });

  it('throws clear errors on empty or missing-column CSVs', () => {
    expect(() => parseRealizedGainsCsv('   \n  ')).toThrowError(/empty/i);
    expect(() => parseRealizedGainsCsv('Date,Symbol,Amount\n2026-01-01,VTI,100')).toThrowError(/doesn't include realized gains/i);
  });
});
