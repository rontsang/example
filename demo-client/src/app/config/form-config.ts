export const FORM_CONFIG = {
  defaults: {
    tfsaAmount: 500000,
    rrspAmount: 500000,
    margAmountPrincipal: 800000,
    margAmountCapitalGain: 400000,
    income: 25000,
    interestRate: 9.2,
    inflationRate: 2.5,
    amountPerYear: 85000,
    dividendYield: 3.1,
    variance: 10,
    province: 'Ontario',
    currentAge: 35,
    lifeExpectancy: 80,
    targetFutureAmount: 3000000,
    targetEndYear: new Date().getFullYear() + 5,
    charityRatioPct: 30,
    protectPrincipalP10: true,
    safetyFloorAmount: 2000000,
    safetyFloorWorstPct: 10,
    floorLockGuardrail: false,
    enableBackToWork: false,
    backToWorkYears: 10,
    backToWorkCrashPct: 20,
    backToWorkIncome: 40000,
    backToWorkUntilRecovery: true,
    backToWorkEndMode: 'recover',
    backToWorkRecoverPct: 100,
    maritalStatus: 'single',
    safetyMode: 'standard',
    enableSpendingSmile: false,
    enableDividendStability: true,
    enableBuybackYield: true,
    enableTailRiskShield: true
  },
  sliders: {
    tfsaAmount: {
      min: 0,
      max: 2000000,
      step: 10000
    },
    rrspAmount: {
      min: 0,
      max: 2000000,
      step: 10000
    },
    margAmountPrincipal: {
      min: 0,
      max: 2000000,
      step: 10000
    },
    margAmountCapitalGain: {
      min: 0,
      max: 2000000,
      step: 10000
    },
    income: {
      min: 0,
      maxDefault: 50000,
      step: 500
    },
    interestRate: {
      min: 0,
      max: 15,
      step: 0.5
    },
    inflationRate: {
      min: 0,
      max: 10,
      step: 0.1
    },
    amountPerYear: {
      min: 10000,
      max: 300000,
      step: 5000
    },
    dividendYield: {
      min: 0,
      max: 10,
      step: 0.1
    }
  }
};
