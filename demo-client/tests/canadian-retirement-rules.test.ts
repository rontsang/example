import assert from 'node:assert/strict';
import {
  DEFAULT_CANADIAN_BENEFITS,
  OAS_CLAWBACK_THRESHOLD_2024,
  computeCanadianDividendTaxCredit,
  computeEventAdjustedBuybackCashflow,
  computeMaxDrawdownPct,
  computeOasClawback,
  computeStickyCrashDividend,
  computeTailRiskMetrics,
  evaluateEstateAtDeath,
  findParetoOptimalIds,
  getAnnualCppBenefit,
  getGrossAnnualOasBenefit,
  getMandatoryRrifMinimum,
  getRrifMinimumRate
} from '../src/app/services/canadian-retirement-rules';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  PASS: ${name}`);
}

console.log('Running Canadian Retirement Rules & Quantitative Tail-Risk Test Suite...');

test('CRA RRIF minimum withdrawal rates match statutory schedule', () => {
  assert.equal(getRrifMinimumRate(65), 0);
  assert.equal(getRrifMinimumRate(70), 0);
  assert.equal(getRrifMinimumRate(71), 0.0528);
  assert.equal(getRrifMinimumRate(75), 0.0582);
  assert.equal(getRrifMinimumRate(80), 0.0682);
  assert.equal(getRrifMinimumRate(90), 0.1192);
  assert.equal(getRrifMinimumRate(95), 0.20);
  assert.equal(getRrifMinimumRate(102), 0.20);
  assert.equal(getMandatoryRrifMinimum(71, 500000), 26400);
});

test('CPP actuarial early (-36% at 60) and deferred (+42% at 70) adjustments', () => {
  const base = { ...DEFAULT_CANADIAN_BENEFITS, cppBaseAt65Annual: 10000 };
  assert.equal(getAnnualCppBenefit(59, { ...base, cppStartAge: 60 }, 1.0), 0);
  assert.ok(Math.abs(getAnnualCppBenefit(60, { ...base, cppStartAge: 60 }, 1.0) - 6400) < 1e-6);
  assert.ok(Math.abs(getAnnualCppBenefit(65, { ...base, cppStartAge: 65 }, 1.0) - 10000) < 1e-6);
  assert.ok(Math.abs(getAnnualCppBenefit(70, { ...base, cppStartAge: 70 }, 1.0) - 14200) < 1e-6);
  // CPI inflation indexing
  assert.ok(Math.abs(getAnnualCppBenefit(70, { ...base, cppStartAge: 70 }, 1.5) - 21300) < 1e-6);
});

test('OAS deferral (+36% at 70) and statutory +10% boost at age 75+', () => {
  const base = { ...DEFAULT_CANADIAN_BENEFITS, oasBaseAt65Annual: 8000 };
  assert.equal(getGrossAnnualOasBenefit(64, { ...base, oasStartAge: 65 }, 1.0), 0);
  assert.ok(Math.abs(getGrossAnnualOasBenefit(65, { ...base, oasStartAge: 65 }, 1.0) - 8000) < 1e-6);
  assert.ok(Math.abs(getGrossAnnualOasBenefit(74, { ...base, oasStartAge: 65 }, 1.0) - 8000) < 1e-6);
  assert.ok(Math.abs(getGrossAnnualOasBenefit(75, { ...base, oasStartAge: 65 }, 1.0) - 8800) < 1e-6);
  assert.ok(Math.abs(getGrossAnnualOasBenefit(75, { ...base, oasStartAge: 70 }, 1.0) - 8000 * 1.36 * 1.10) < 1e-6);
});

test('OAS 15% recovery tax (clawback) respects CPI-indexed threshold and caps at gross OAS', () => {
  const grossOas = 8618;
  assert.equal(computeOasClawback(OAS_CLAWBACK_THRESHOLD_2024, grossOas, 1.0), 0);
  const clawback10k = computeOasClawback(OAS_CLAWBACK_THRESHOLD_2024 + 10000, grossOas, 1.0);
  assert.ok(Math.abs(clawback10k - 1500) < 1e-6);
  // Fully clawed back at very high income
  assert.equal(computeOasClawback(300000, grossOas, 1.0), grossOas);
  // Indexed threshold at 2x cumulative inflation
  assert.equal(computeOasClawback(OAS_CLAWBACK_THRESHOLD_2024 * 1.5, grossOas, 2.0), 0);
});

test('Tail risk invariant: CVaR-10% <= P10 <= P50 <= P90', () => {
  const sample = [
    100, 120, 150, 180, 200,
    250, 280, 300, 320, 350,
    400, 420, 450, 480, 500,
    550, 600, 700, 800, 950
  ];
  const m = computeTailRiskMetrics(sample);
  assert.ok(m.cvar10 <= m.p10, `Expected CVaR-10% (${m.cvar10}) <= P10 (${m.p10})`);
  assert.ok(m.p10 <= m.p50, `Expected P10 (${m.p10}) <= P50 (${m.p50})`);
  assert.ok(m.p50 <= m.p90, `Expected P50 (${m.p50}) <= P90 (${m.p90})`);
  // Worst 10% of 20 items = indices [0, 1] -> mean(100, 120) = 110
  assert.equal(m.cvar10, 110);
});

test('Max peak-to-trough drawdown computes exact percentage', () => {
  const path = [2_000_000, 2_500_000, 1_750_000, 2_200_000, 3_000_000];
  // Peak 2.5M -> trough 1.75M = 30% drawdown
  assert.ok(Math.abs(computeMaxDrawdownPct(path) - 30.0) < 1e-6);
});

test('Pareto Efficient Frontier retains only strictly non-dominated strategies', () => {
  const candidates = [
    { id: 'safe_bond', downsideFloor: 2_300_000, upsideMetric: 20 },      // Optimal (highest floor)
    { id: 'balanced', downsideFloor: 2_150_000, upsideMetric: 55 },       // Optimal (tradeoff)
    { id: 'dominated_mid', downsideFloor: 2_050_000, upsideMetric: 45 },  // Dominated by balanced
    { id: 'growth', downsideFloor: 1_900_000, upsideMetric: 75 },         // Optimal (highest upside)
    { id: 'dominated_low', downsideFloor: 1_850_000, upsideMetric: 70 }   // Dominated by growth
  ];
  const pareto = findParetoOptimalIds(candidates);
  assert.deepEqual([...pareto].sort(), ['balanced', 'growth', 'safe_bond']);
});

test('Estate at Death (100% Heirs): TFSA is 0% taxed while RRSP & Non-Reg gains incur terminal tax', () => {
  const tfsaOnly = evaluateEstateAtDeath({
    endTfsa: 1_000_000,
    endRrsp: 0,
    endMargPrincipal: 0,
    endMargCapGain: 0,
    province: 'Ontario',
    charityRatioPct: 0
  });
  assert.equal(tfsaOnly.terminalTaxPaid, 0);
  assert.equal(tfsaOnly.heirsReceived, 1_000_000);
  assert.equal(tfsaOnly.charityReceived, 0);

  const rrspOnly = evaluateEstateAtDeath({
    endTfsa: 0,
    endRrsp: 1_000_000,
    endMargPrincipal: 0,
    endMargCapGain: 0,
    province: 'Ontario',
    charityRatioPct: 0
  });
  // Large RRSP gets hit with high terminal tax (~48-50% average rate on $1M in Ontario)
  assert.ok(rrspOnly.terminalTaxPaid > 450_000, `Expected high RRSP terminal tax, got ${rrspOnly.terminalTaxPaid}`);
  assert.ok(rrspOnly.heirsReceived < 550_000);
});

test('Estate at Death (100% Charity): In-kind Non-Reg CG is 0% taxed & RRSP tax is neutralized by credit', () => {
  const res = evaluateEstateAtDeath({
    endTfsa: 500_000,
    endRrsp: 500_000,
    endMargPrincipal: 200_000,
    endMargCapGain: 800_000,
    province: 'Ontario',
    charityRatioPct: 100
  });
  // In-kind donation of Non-Reg eliminates 100% of capital gains tax
  assert.ok(res.inKindCapGainTaxSaved > 150_000, `Expected >$150k CG tax saved, got ${res.inKindCapGainTaxSaved}`);
  // Donation credit completely wipes out terminal tax on $500k RRSP
  assert.equal(res.terminalTaxPaid, 0);
  assert.equal(res.charityReceived, 2_000_000);
  assert.ok(res.totalCombinedLegacy >= res.naiveCombinedLegacy);

  // On a larger $5M estate where avg tax rate exceeds credit rate, in-kind routing saves extra terminal tax even at 100% charity
  const large = evaluateEstateAtDeath({
    endTfsa: 0,
    endRrsp: 2_500_000,
    endMargPrincipal: 500_000,
    endMargCapGain: 2_000_000,
    province: 'Ontario',
    charityRatioPct: 100
  });
  assert.ok(large.taxSavedByRouting > 25_000, `Expected >$25k saved on $5M estate, got ${large.taxSavedByRouting}`);
});

test('Estate at Death (Blended 40% Charity / 60% Heirs): Optimal routing prioritizes Non-Reg In-Kind & RRSP to charity and TFSA to heirs', () => {
  const res = evaluateEstateAtDeath({
    endTfsa: 1_000_000,
    endRrsp: 1_000_000,
    endMargPrincipal: 200_000,
    endMargCapGain: 800_000,
    province: 'Ontario',
    charityRatioPct: 40 // $1.2M charity target out of $3M gross estate
  });
  // Priority 1: entire $1M appreciated Non-Reg goes in-kind to charity
  assert.equal(res.routing.nonRegInKindToCharity, 1_000_000);
  // Priority 2: remaining $200k comes from RRSP
  assert.equal(res.routing.rrspToCharity, 200_000);
  // Priority 3: entire $1M TFSA stays 100% tax-free for heirs!
  assert.equal(res.routing.tfsaToHeirs, 1_000_000);
  assert.equal(res.routing.tfsaToCharity, 0);
  // Combined after-tax estate strictly beats naive proportional settlement
  assert.ok(res.totalCombinedLegacy > res.naiveCombinedLegacy);
  assert.ok(res.taxSavedByRouting > 100_000, `Expected >$100k saved vs naive, got ${res.taxSavedByRouting}`);
});

test('CRA Eligible Dividend Tax Credit (DTC): 38% gross-up and Ontario combined 25.02% credit', () => {
  const dtc = computeCanadianDividendTaxCredit(10_000, 'Ontario');
  assert.equal(Math.round(dtc.grossedUpAmount), 13_800);
  assert.ok(dtc.totalCredit > 3440 && dtc.totalCredit < 3465, `Expected ~$3,453 DTC, got ${dtc.totalCredit}`);
});

test('Sticky crash dividends hold up during -30% bear markets instead of collapsing with share price', () => {
  const crashDiv = computeStickyCrashDividend(30_000, 700_000, 0.03, -0.30);
  assert.equal(Math.round(crashDiv), 28_200);
  const boomDiv = computeStickyCrashDividend(30_000, 1_150_000, 0.03, 0.15);
  assert.equal(Math.round(boomDiv), 34_500);
});

test('Event-adjusted buybacks contract -55% in severe crashes, -25% in mild bears, and expand +20% in booms', () => {
  const crash = computeEventAdjustedBuybackCashflow(1_000_000, 0.02, -0.25);
  assert.equal(crash.regime, 'severe_crash');
  assert.equal(Math.round(crash.harvestableCash), 9_000); // 0.45 * $20k

  const mild = computeEventAdjustedBuybackCashflow(1_000_000, 0.02, -0.10);
  assert.equal(mild.regime, 'mild_bear');
  assert.equal(Math.round(mild.harvestableCash), 15_000); // 0.75 * $20k

  const normal = computeEventAdjustedBuybackCashflow(1_000_000, 0.02, 0.07);
  assert.equal(normal.regime, 'normal');
  assert.equal(Math.round(normal.harvestableCash), 20_000);

  const boom = computeEventAdjustedBuybackCashflow(1_000_000, 0.02, 0.22);
  assert.equal(boom.regime, 'boom');
  assert.equal(Math.round(boom.harvestableCash), 24_000); // 1.20 * $20k
});

console.log(`All ${passed} tests passed!`);
