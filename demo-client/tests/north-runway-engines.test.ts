import assert from 'node:assert/strict';
import {
  applyGuytonKlingerGuardrail,
  buildRegimeTransitionMatrix,
  calcHouseholdTax,
  evaluateCoupleIncomeSplitting,
  generateRegimeSwitchingPaths,
  getLifeEventBreakdown,
  getLifeEventsNetCashflow,
  getSpendingSmileMultiplier,
  optimizeCppOasTiming,
  optimizeUnifiedStrategy,
  solveBackwardInductionSdp,
  solveMaxSafeSpend,
  toRealDollars,
  updateTaxLossHarvesting
} from '../src/app/services/north-runway-engines';
import { VANGUARD_ETFS, foreignWithholdingTaxDrag } from '../src/app/services/vanguard-etfs';

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`  PASS: ${name}`);
}

console.log('Running NorthRunway Quantitative Engines Test Suite...');

test('Real vs. Nominal dollar conversion discounts accurately by CPI', () => {
  assert.equal(toRealDollars(1_000_000, 0, 0.025), 1_000_000);
  const real30 = toRealDollars(2_000_000, 30, 0.025);
  assert.ok(real30 > 900_000 && real30 < 1_000_000, `Expected ~$953k, got ${real30}`);
});

test('Guyton-Klinger guardrails trigger cut, raise, and inflation freeze properly', () => {
  const cut = applyGuytonKlingerGuardrail(1_000_000, 0.025, {
    initialWithdrawalRate: 0.04,
    lastSpend: 55_000, // 5.5% > 4.8% upper band
    lastMarketReturn: -0.15
  });
  assert.equal(cut.ruleTriggered, 'capital_preservation_cut');
  assert.ok(Math.abs(cut.nextSpend - 49_500) < 1e-6);

  const raise = applyGuytonKlingerGuardrail(2_000_000, 0.025, {
    initialWithdrawalRate: 0.04,
    lastSpend: 55_000, // 2.75% < 3.2% lower band
    lastMarketReturn: 0.18
  });
  assert.equal(raise.ruleTriggered, 'prosperity_raise');
  assert.ok(raise.nextSpend > 60_000);

  const freeze = applyGuytonKlingerGuardrail(1_200_000, 0.025, {
    initialWithdrawalRate: 0.04,
    lastSpend: 52_000, // 4.33% > 4.0% initial rate with negative prior return
    lastMarketReturn: -0.08
  });
  assert.equal(freeze.ruleTriggered, 'inflation_freeze');
  assert.equal(freeze.nextSpend, 52_000);
});

test('Markov regime-switching transition matrix is row-stochastic & generates valid paths', () => {
  const m = buildRegimeTransitionMatrix('modern_40yr');
  assert.equal(m.matrix.length, 3);
  for (const row of m.matrix) {
    const sum = row.reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1.0) < 1e-6, `Row sum expected 1.0, got ${sum}`);
  }
  const paths = generateRegimeSwitchingPaths(20, 40, 'modern_40yr', 123);
  assert.equal(paths.length, 20);
  assert.equal(paths[0].length, 40);
  assert.ok(paths[0].every(i => i >= 0 && i < 40));
});

test('Tax-loss harvesting banks losses and offsets future realized capital gains', () => {
  const tlh = { lossCarryForward: 0, totalTaxSaved: 0 };
  const netYear1 = updateTaxLossHarvesting(tlh, -40_000, 0.5, 0.35);
  assert.equal(netYear1, 0);
  assert.equal(tlh.lossCarryForward, 40_000);

  const netYear2 = updateTaxLossHarvesting(tlh, 60_000, 0.5, 0.35);
  assert.equal(netYear2, 20_000);
  assert.equal(tlh.lossCarryForward, 0);
  assert.ok(Math.abs(tlh.totalTaxSaved - 7_000) < 1e-6);
});

test('Couple pension income splitting (age 65+) strictly reduces combined tax vs single filer', () => {
  const pre65 = evaluateCoupleIncomeSplitting(10_000, 90_000, 10_000, 62, 'Ontario');
  assert.equal(pre65.annualTaxSaved, 0);

  const post65 = evaluateCoupleIncomeSplitting(10_000, 90_000, 10_000, 67, 'Ontario');
  assert.ok(post65.annualTaxSaved > 3_000, `Expected >$3k tax saved, got ${post65.annualTaxSaved}`);
  assert.ok(post65.coupleAnnualTax < post65.singleAnnualTax);
  assert.ok(post65.optimalSplitRatio > 0 && post65.optimalSplitRatio <= 0.5);
});

test('CPP/OAS timing optimizer evaluates all 6 combinations and picks a valid winner', () => {
  const res = optimizeCppOasTiming({
    tfsaBalance: 500_000,
    rrspBalance: 500_000,
    margBalance: 1_000_000,
    annualSpend: 85_000,
    otherIncome: 25_000,
    province: 'Ontario',
    currentAge: 35,
    lifeExpectancy: 80,
    historicalWindow: 'modern_40yr'
  });
  assert.equal(res.candidates.length, 6);
  assert.ok([60, 65, 70].includes(res.best.cppStartAge));
  assert.ok([65, 70].includes(res.best.oasStartAge));
  assert.ok(res.best.recommended);
});

test('Max Safe Spend binary search proves Guyton-Klinger guardrails >= Rigid spend', () => {
  const res = solveMaxSafeSpend({
    tfsaBalance: 500_000,
    rrspBalance: 500_000,
    margBalance: 1_000_000,
    currentAnnualSpend: 85_000,
    otherIncome: 25_000,
    province: 'Ontario',
    currentAge: 35,
    lifeExpectancy: 80,
    historicalWindow: 'modern_40yr',
    protectPrincipalP10: false,
    etfTicker: 'VBAL'
  });
  assert.ok(res.rigidMaxSafeSpend > 50_000);
  assert.ok(res.guardrailMaxSafeSpend >= res.rigidMaxSafeSpend);
});

test('Backward Induction SDP finds optimal withdrawal order for legacy maximization', () => {
  const sdp = solveBackwardInductionSdp({
    tfsaBalance: 500_000,
    rrspBalance: 500_000,
    margBalance: 1_000_000,
    margCapGain: 400_000,
    annualSpend: 85_000,
    otherIncome: 25_000,
    province: 'Ontario',
    currentAge: 35,
    lifeExpectancy: 80,
    charityRatioPct: 0
  });
  assert.ok(['RRSP_FIRST', 'MARG_FIRST', 'TFSA_FIRST', 'BALANCED'].includes(sdp.optimalYear0Action));
  assert.ok(sdp.expectedTerminalLegacy > 0);
});

test('Canadian Tax-Alpha FWT: VOO is 0% FWT in RRSP, HXS has 0% dividend drag, CASH has zero negative years', () => {
  assert.equal(foreignWithholdingTaxDrag('VOO', 'rrsp'), 0);
  assert.ok(foreignWithholdingTaxDrag('VFV', 'rrsp') > 0);
  assert.equal(foreignWithholdingTaxDrag('HXS', 'nonreg'), 0);
  assert.equal(VANGUARD_ETFS.HXS.dividendYield, 0);
  assert.ok(VANGUARD_ETFS.CASH.annualReturns.every(r => r > 0));
});

test('Couple household tax splitting lowers marginal tax vs single filer', () => {
  const singleTax = calcHouseholdTax(140_000, 'Ontario', 'single', 66);
  const marriedTax = calcHouseholdTax(140_000, 'Ontario', 'married', 66);
  assert.ok(marriedTax < singleTax, `Expected married tax (${marriedTax}) < single tax (${singleTax})`);
});

test('Spending smile and Life Events scale cashflows accurately by age', () => {
  assert.equal(getSpendingSmileMultiplier(50, true), 1.0);
  assert.equal(getSpendingSmileMultiplier(68, true), 0.90);
  assert.equal(getSpendingSmileMultiplier(78, true), 0.82);
  const net = getLifeEventsNetCashflow(45, [{ id: '1', label: 'Mortgage Paid', startAge: 45, endAge: 80, annualAmount: 24000 }], 1.2);
  assert.equal(Math.round(net), 28800);
  const mort = getLifeEventBreakdown(65, [{ id: 'm', label: 'Mortgage Paid', startAge: 65, endAge: 80, annualAmount: 24000 }], 1.0);
  assert.equal(mort.spendReduction, 24000);
  assert.equal(mort.lumpSumInflow, 0);
  const inh = getLifeEventBreakdown(50, [{ id: 'i', label: 'Inheritance', startAge: 50, endAge: 50, annualAmount: 250000 }], 1.0);
  assert.equal(inh.lumpSumInflow, 250000);
  assert.equal(inh.spendReduction, 0);
  const exp = getLifeEventBreakdown(40, [{ id: 'e', label: 'Tuition', startAge: 40, endAge: 43, annualAmount: -15000 }], 1.0);
  assert.equal(exp.extraExpense, 15000);
});

test('Unified Closed-Loop Optimizer searches tax-alpha, cash wedge, RRSP meltdown & guardrails', () => {
  const res = optimizeUnifiedStrategy({
    tfsaBalance: 500_000,
    rrspBalance: 500_000,
    margPrincipal: 800_000,
    margCapGain: 400_000,
    annualSpend: 85_000,
    otherIncome: 25_000,
    province: 'Ontario',
    currentAge: 35,
    lifeExpectancy: 80,
    targetAmount: 3_000_000,
    targetYears: 5,
    maritalStatus: 'single',
    historicalWindow: 'modern_40yr',
    cppStartAge: 65,
    oasStartAge: 65,
    charityRatioPct: 30,
    safetyRules: [{ amount: 1_800_000, worstPct: 10 }],
    lifeEvents: [{ id: 'ev1', label: 'Mortgage Paid', startAge: 45, endAge: 80, annualAmount: 20000 }],
    enableSpendingSmile: true,
    numPaths: 30
  });
  assert.ok(res.testedCount >= 20, `Expected >=20 tested genomes, got ${res.testedCount}`);
  assert.ok(res.winner.yearlyPlan.length === 46, `Expected 46 yearly plan entries, got ${res.winner.yearlyPlan.length}`);
  assert.ok(res.winner.p50TerminalLegacy > 0);
});

console.log(`All ${passed} tests passed!`);
