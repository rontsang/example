/**
 * Global Market Historical Dataset Represented by Canadian Vanguard ETFs (1985–2024, 40 Years).
 *
 * Why 1985–2024 (40-year modern central-bank cycle)?
 * - Avoids cherry-picking the 2000 dot-com peak (too pessimistic) or 2010 crash bottom (too optimistic).
 * - Excludes pre-1985 regimes that no longer apply (1970s gold-standard break / 15–20% stagflation).
 * - Uses true global index building blocks in CAD:
 *   - VFV: S&P 500 Total Return (CAD)
 *   - VCN: S&P/TSX Composite Total Return (CAD)
 *   - International Developed/EM component inside VEQT: MSCI EAFE / ACWI ex-NA (CAD)
 *   - VAB / VSC: Canadian Bond returns with 1985–1995 secular 12%→5% rate-drop windfall normalized
 *     to modern bond yield levels (~4% mean, preserving real bond volatility & crash correlation).
 *   - Canada CPI: Statistics Canada annual CPI inflation (1985–2024).
 */

export type VanguardTicker = 'VEQT' | 'VGRO' | 'VBAL' | 'VCNS' | 'VAB' | 'VSC' | 'VFV' | 'VCN' | 'VOO' | 'HXS' | 'CASH' | 'CGL' | 'XRB';
export type HistoricalWindowId = 'modern_40yr' | 'stress_25yr' | 'recent_15yr';
export type CanadianAccountBucket = 'tfsa' | 'rrsp' | 'nonreg';

export interface HistoricalWindowSpec {
  id: HistoricalWindowId;
  label: string;
  startIdx: number; // index into HISTORICAL_YEARS (0 = 1985, 15 = 2000, 25 = 2010)
  description: string;
}

export interface VanguardEtfSpec {
  ticker: VanguardTicker;
  name: string;
  mixLabel: string;
  mer: number;
  dividendYield: number;
  /** Historical average net share buyback yield (decimal, e.g. 0.020 = 2.0% for S&P 500) */
  buybackYield?: number;
  eligibleCanadianDivPct: number;
  usDividendWeight?: number; // Fraction of dividend subject to 15% IRS FWT
  usListed?: boolean;        // True for US-domiciled ETFs (e.g. VOO) exempt from 15% FWT in RRSP under Canada-US Treaty
  corporateClassSwap?: boolean; // True for swap/corporate-class ETFs (e.g. HXS) with 0% annual dividend distribution
  histMean: number;          // 40-yr (1985–2024) arithmetic mean (CAD)
  histStd: number;           // 40-yr (1985–2024) annual std dev (CAD)
  /** Annual CAD total returns from 1985 to 2024 (40 years) */
  annualReturns: number[];
}

export const HISTORICAL_YEARS: number[] = [
  1985, 1986, 1987, 1988, 1989,
  1990, 1991, 1992, 1993, 1994,
  1995, 1996, 1997, 1998, 1999,
  2000, 2001, 2002, 2003, 2004,
  2005, 2006, 2007, 2008, 2009,
  2010, 2011, 2012, 2013, 2014,
  2015, 2016, 2017, 2018, 2019,
  2020, 2021, 2022, 2023, 2024
];

export const HISTORICAL_WINDOWS: Record<HistoricalWindowId, HistoricalWindowSpec> = {
  modern_40yr: {
    id: 'modern_40yr',
    label: '1985–2024 Modern Global Cycle (40 Yrs • Unbiased)',
    startIdx: 0,
    description: 'Full 40-year modern central-bank era: balances 1987/1990/2000/2008/2022 drawdowns with 1990s & 2010s growth.'
  },
  stress_25yr: {
    id: 'stress_25yr',
    label: '2000–2024 Stress-Heavy Cycle (25 Yrs)',
    startIdx: 15,
    description: 'Starts at the 2000 dot-com peak and includes the 2000–2009 CAD lost decade + 2008 + 2022.'
  },
  recent_15yr: {
    id: 'recent_15yr',
    label: '2010–2024 Recent Era (15 Yrs)',
    startIdx: 25,
    description: 'Post-GFC decade plus 2020 COVID and 2022 inflation shock.'
  }
};

/** Statistics Canada annual CPI inflation (1985–2024, 40 years) */
export const HISTORICAL_CANADA_CPI: number[] = [
  0.040, 0.042, 0.044, 0.040, 0.050,
  0.048, 0.056, 0.015, 0.019, 0.002,
  0.022, 0.016, 0.016, 0.010, 0.017,
  0.027, 0.025, 0.023, 0.028, 0.019,
  0.022, 0.020, 0.021, 0.024, 0.003,
  0.018, 0.029, 0.015, 0.009, 0.019,
  0.011, 0.014, 0.016, 0.023, 0.019,
  0.007, 0.034, 0.068, 0.039, 0.024
];

// S&P/TSX Composite Total Return in CAD (1985–2024)
const VCN_RET: number[] = [
  0.251, 0.089, 0.059, 0.111, 0.214,
  -0.148, 0.120, -0.014, 0.326, -0.002,
  0.145, 0.283, 0.150, -0.016, 0.317,
  0.074, -0.126, -0.124, 0.267, 0.145,
  0.241, 0.173, 0.098, -0.330, 0.351,
  0.176, -0.087, 0.072, 0.130, 0.106,
  -0.083, 0.211, 0.091, -0.089, 0.228,
  0.056, 0.251, -0.058, 0.118, 0.216
];

// S&P 500 Total Return in CAD (1985–2024)
const VFV_RET: number[] = [
  0.395, 0.172, -0.008, 0.068, 0.278,
  -0.030, 0.300, 0.184, 0.147, 0.073,
  0.338, 0.235, 0.391, 0.379, 0.141,
  -0.056, -0.063, -0.227, 0.053, 0.033,
  0.016, 0.157, -0.105, -0.212, 0.074,
  0.091, 0.046, 0.134, 0.413, 0.239,
  0.216, 0.081, 0.138, 0.042, 0.248,
  0.163, 0.276, -0.122, 0.229, 0.356
];

// MSCI EAFE International Developed Total Return in CAD (1985–2024)
const INTL_RET: number[] = [
  0.652, 0.678, 0.174, 0.178, 0.073,
  -0.235, 0.118, -0.038, 0.382, 0.145,
  0.082, 0.068, 0.063, 0.286, 0.198,
  -0.110, -0.165, -0.167, 0.136, 0.120,
  0.101, 0.264, -0.056, -0.292, 0.123,
  0.022, -0.099, 0.147, 0.310, 0.037,
  0.190, -0.025, 0.168, -0.060, 0.158,
  0.060, 0.103, -0.082, 0.151, 0.129
];

// Canadian Aggregate Bonds (1985–2024, pre-1996 high-coupon windfall normalized to modern ~4% yield regime)
const VAB_RET: number[] = [
  0.085, 0.062, 0.005, 0.044, 0.068,
  0.035, 0.105, 0.052, 0.098, -0.043,
  0.108, 0.065, 0.058, 0.055, -0.011,
  0.072, 0.061, 0.067, 0.047, 0.051,
  0.045, 0.041, 0.037, 0.064, 0.054,
  0.067, 0.097, 0.036, -0.012, 0.088,
  0.035, 0.017, 0.025, 0.014, 0.069,
  0.087, -0.025, -0.117, 0.067, 0.042
];

// Canadian Short-Term Corporate / Cash Wedge Bonds (1985–2024, modern yield normalized)
const VSC_RET: number[] = [
  0.055, 0.048, 0.032, 0.041, 0.049,
  0.046, 0.064, 0.042, 0.058, 0.005,
  0.062, 0.046, 0.041, 0.039, 0.019,
  0.052, 0.048, 0.044, 0.040, 0.036,
  0.032, 0.040, 0.042, 0.051, 0.061,
  0.046, 0.045, 0.034, 0.021, 0.031,
  0.025, 0.019, 0.011, 0.019, 0.042,
  0.058, -0.008, -0.041, 0.056, 0.058
];

// VEQT exact target weights: 30% Canada (VCN) + 45% US (VFV) + 25% International (INTL), net 0.24% MER
const VEQT_RET = HISTORICAL_YEARS.map((_, i) =>
  Number((0.30 * VCN_RET[i] + 0.45 * VFV_RET[i] + 0.25 * INTL_RET[i] - 0.0024).toFixed(4))
);
const VGRO_RET = HISTORICAL_YEARS.map((_, i) =>
  Number((0.80 * VEQT_RET[i] + 0.20 * VAB_RET[i]).toFixed(4))
);
const VBAL_RET = HISTORICAL_YEARS.map((_, i) =>
  Number((0.60 * VEQT_RET[i] + 0.40 * VAB_RET[i]).toFixed(4))
);
const VCNS_RET = HISTORICAL_YEARS.map((_, i) =>
  Number((0.40 * VEQT_RET[i] + 0.60 * VAB_RET[i]).toFixed(4))
);
// VOO: US-listed S&P 500 (CAD equivalent, 0.03% MER — 0.06% cheaper than VFV, 0% IRS FWT in RRSP)
const VOO_RET = HISTORICAL_YEARS.map((_, i) =>
  Number((VFV_RET[i] + 0.0006).toFixed(4))
);
// HXS: Corporate-class total-return S&P 500 swap ETF (~0.60% total fee: 0.11% MER + 0.49% swap fee vs 0.09% VFV = -0.51%/yr net drag)
const HXS_RET = HISTORICAL_YEARS.map((_, i) =>
  Number((VFV_RET[i] - 0.0051).toFixed(4))
);
// CASH.TO / HISA: High-interest savings / money market wedge (CPI + 0.8%, floored at 1.2%, zero negative years)
const CASH_RET = HISTORICAL_YEARS.map((_, i) =>
  Number(Math.max(0.012, Math.min(0.055, HISTORICAL_CANADA_CPI[i] + 0.008)).toFixed(4))
);
// CGL: Gold Bullion in CAD (1985–2024, net ~0.55% MER — uncorrelated tail hedge: +27.9% in 2008, +7.2% in 2022)
const CGL_RET: number[] = [
  0.118, 0.194, 0.165, -0.220, -0.052,
  -0.028, -0.105, 0.021, 0.225, 0.036,
  -0.020, -0.041, -0.181, 0.064, -0.050,
  -0.021, 0.088, 0.237, -0.018, -0.020,
  0.141, 0.228, 0.114, 0.279, 0.082,
  0.225, 0.125, 0.042, -0.231, 0.075,
  0.073, 0.050, 0.054, 0.068, 0.124,
  0.221, -0.044, 0.067, 0.104, 0.375
];
// XRB: Canadian Real Return / Inflation-Linked Bonds (1985–2024, CPI-protected principal + real coupon)
const XRB_RET: number[] = [
  0.072, 0.068, 0.048, 0.058, 0.075,
  0.062, 0.095, 0.042, 0.082, -0.021,
  0.091, 0.058, 0.054, 0.046, 0.015,
  0.088, 0.064, 0.096, 0.071, 0.074,
  0.068, 0.018, 0.024, 0.022, 0.128,
  0.094, 0.168, 0.024, -0.126, 0.121,
  0.024, 0.024, 0.005, -0.003, 0.076,
  0.124, 0.014, -0.085, 0.020, 0.038
];

function statsOf(arr: number[]): { mean: number; std: number } {
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  const variance = arr.reduce((s, x) => s + (x - mean) * (x - mean), 0) / arr.length;
  return { mean: Number(mean.toFixed(4)), std: Number(Math.sqrt(variance).toFixed(4)) };
}

export const VANGUARD_ETFS: Record<VanguardTicker, VanguardEtfSpec> = {
  VEQT: {
    ticker: 'VEQT',
    name: 'Vanguard All-Equity ETF Portfolio',
    mixLabel: '100% Global Equity (30/45/25)',
    mer: 0.0024,
    dividendYield: 0.017,
    buybackYield: 0.015,
    eligibleCanadianDivPct: 0.35,
    histMean: statsOf(VEQT_RET).mean,
    histStd: statsOf(VEQT_RET).std,
    annualReturns: VEQT_RET
  },
  VGRO: {
    ticker: 'VGRO',
    name: 'Vanguard Growth ETF Portfolio',
    mixLabel: '80% Equity / 20% Bond',
    mer: 0.0024,
    dividendYield: 0.021,
    buybackYield: 0.012,
    eligibleCanadianDivPct: 0.28,
    histMean: statsOf(VGRO_RET).mean,
    histStd: statsOf(VGRO_RET).std,
    annualReturns: VGRO_RET
  },
  VBAL: {
    ticker: 'VBAL',
    name: 'Vanguard Balanced ETF Portfolio',
    mixLabel: '60% Equity / 40% Bond',
    mer: 0.0024,
    dividendYield: 0.025,
    buybackYield: 0.009,
    eligibleCanadianDivPct: 0.22,
    histMean: statsOf(VBAL_RET).mean,
    histStd: statsOf(VBAL_RET).std,
    annualReturns: VBAL_RET
  },
  VCNS: {
    ticker: 'VCNS',
    name: 'Vanguard Conservative ETF Portfolio',
    mixLabel: '40% Equity / 60% Bond',
    mer: 0.0024,
    dividendYield: 0.028,
    buybackYield: 0.006,
    eligibleCanadianDivPct: 0.15,
    histMean: statsOf(VCNS_RET).mean,
    histStd: statsOf(VCNS_RET).std,
    annualReturns: VCNS_RET
  },
  VAB: {
    ticker: 'VAB',
    name: 'Vanguard Canadian Aggregate Bond ETF',
    mixLabel: '100% CAD Bonds',
    mer: 0.0009,
    dividendYield: 0.033,
    eligibleCanadianDivPct: 0.0,
    histMean: statsOf(VAB_RET).mean,
    histStd: statsOf(VAB_RET).std,
    annualReturns: VAB_RET
  },
  VSC: {
    ticker: 'VSC',
    name: 'Vanguard Short-Term Corp Bond ETF',
    mixLabel: 'Short-Term Safe Bonds',
    mer: 0.0011,
    dividendYield: 0.036,
    eligibleCanadianDivPct: 0.0,
    histMean: statsOf(VSC_RET).mean,
    histStd: statsOf(VSC_RET).std,
    annualReturns: VSC_RET
  },
  VFV: {
    ticker: 'VFV',
    name: 'Vanguard S&P 500 Index ETF (CAD)',
    mixLabel: '100% US S&P 500',
    mer: 0.0009,
    dividendYield: 0.012,
    buybackYield: 0.020,
    eligibleCanadianDivPct: 0.0,
    usDividendWeight: 1.0,
    histMean: statsOf(VFV_RET).mean,
    histStd: statsOf(VFV_RET).std,
    annualReturns: VFV_RET
  },
  VCN: {
    ticker: 'VCN',
    name: 'Vanguard FTSE Canada All Cap ETF',
    mixLabel: '100% Canadian Equity (DTC)',
    mer: 0.0005,
    dividendYield: 0.031,
    buybackYield: 0.008,
    eligibleCanadianDivPct: 1.0,
    usDividendWeight: 0.0,
    histMean: statsOf(VCN_RET).mean,
    histStd: statsOf(VCN_RET).std,
    annualReturns: VCN_RET
  },
  VOO: {
    ticker: 'VOO',
    name: 'Vanguard S&P 500 ETF (US-Listed • RRSP FWT-Exempt)',
    mixLabel: '100% US S&P 500 (USD)',
    mer: 0.0003,
    dividendYield: 0.013,
    buybackYield: 0.020,
    eligibleCanadianDivPct: 0.0,
    usDividendWeight: 1.0,
    usListed: true,
    histMean: statsOf(VOO_RET).mean,
    histStd: statsOf(VOO_RET).std,
    annualReturns: VOO_RET
  },
  HXS: {
    ticker: 'HXS',
    name: 'Global X S&P 500 Corporate Class (0.60% MER+Swap, 0% Div)',
    mixLabel: '100% US S&P 500 Swap (Non-Reg)',
    mer: 0.0060,
    dividendYield: 0.0,
    buybackYield: 0.020,
    eligibleCanadianDivPct: 0.0,
    usDividendWeight: 0.0,
    corporateClassSwap: true,
    histMean: statsOf(HXS_RET).mean,
    histStd: statsOf(HXS_RET).std,
    annualReturns: HXS_RET
  },
  CASH: {
    ticker: 'CASH',
    name: 'High-Interest Savings / Cash Wedge ETF (CASH.TO)',
    mixLabel: '100% Cash / HISA Wedge',
    mer: 0.0011,
    dividendYield: 0.035,
    eligibleCanadianDivPct: 0.0,
    usDividendWeight: 0.0,
    histMean: statsOf(CASH_RET).mean,
    histStd: statsOf(CASH_RET).std,
    annualReturns: CASH_RET
  },
  CGL: {
    ticker: 'CGL',
    name: 'iShares Gold Bullion ETF (CAD Tail Hedge)',
    mixLabel: '100% Physical Gold (Uncorrelated)',
    mer: 0.0055,
    dividendYield: 0.0,
    buybackYield: 0.0,
    eligibleCanadianDivPct: 0.0,
    usDividendWeight: 0.0,
    histMean: statsOf(CGL_RET).mean,
    histStd: statsOf(CGL_RET).std,
    annualReturns: CGL_RET
  },
  XRB: {
    ticker: 'XRB',
    name: 'iShares Canadian Real Return Bond ETF (CPI-Linked)',
    mixLabel: '100% Inflation-Linked Bonds',
    mer: 0.0039,
    dividendYield: 0.032,
    buybackYield: 0.0,
    eligibleCanadianDivPct: 0.0,
    usDividendWeight: 0.0,
    histMean: statsOf(XRB_RET).mean,
    histStd: statsOf(XRB_RET).std,
    annualReturns: XRB_RET
  }
};

export const VANGUARD_TICKER_LIST: VanguardTicker[] = [
  'VEQT', 'VGRO', 'VBAL', 'VCNS', 'VAB', 'VSC', 'VFV', 'VCN', 'VOO', 'HXS', 'CASH', 'CGL', 'XRB'
];

/**
 * Computes annual unrecoverable IRS/foreign dividend withholding tax (FWT) drag
 * under the Canada–US Income Tax Treaty:
 * - US-listed ETFs (VOO) in RRSP: 0% FWT (Treaty exemption!)
 * - CAD-wrapped US ETFs (VFV, VEQT US sleeve) in RRSP or TFSA: 15% FWT on US dividends (unrecoverable)
 * - Non-Reg: Foreign Tax Credit (FTC) recovers the 15% FWT on direct US/CAD-wrapped holdings (net 0% unrecoverable drag)
 * - Corporate-class swap ETFs (HXS): 0% dividend distribution (already net of swap fee in return series)
 */
export function foreignWithholdingTaxDrag(
  ticker: VanguardTicker,
  account: CanadianAccountBucket
): number {
  const spec = VANGUARD_ETFS[ticker];
  if (!spec || spec.corporateClassSwap) return 0;
  const usWeight = spec.usDividendWeight ?? (ticker === 'VEQT' ? 0.45 : ticker === 'VGRO' ? 0.36 : ticker === 'VBAL' ? 0.27 : ticker === 'VCNS' ? 0.18 : 0);
  if (usWeight <= 0 || spec.dividendYield <= 0) return 0;
  if (account === 'nonreg') return 0; // Recoverable via CRA Foreign Tax Credit
  if (account === 'rrsp' && spec.usListed) return 0; // Canada–US Tax Treaty RRSP exemption
  return spec.dividendYield * usWeight * 0.15;
}
