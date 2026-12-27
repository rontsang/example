#[derive(Clone, Copy, Debug)]
pub struct TaxBracket {
    pub lower_bound: f64,
    pub upper_bound: Option<f64>,
    pub rate: f64,
}

pub const FEDERAL_BASIC_AMOUNT: f64 = 15000.0;
pub const FEDERAL_DIV_CREDIT_RATE: f64 = 0.150198;

pub const REAL_FEDERAL_BRACKETS: &[TaxBracket] = &[
    TaxBracket { lower_bound: 0.0, upper_bound: Some(57375.0), rate: 0.145 },
    TaxBracket { lower_bound: 57375.0, upper_bound: Some(114750.0), rate: 0.205 },
    TaxBracket { lower_bound: 114750.0, upper_bound: Some(177882.0), rate: 0.26 },
    TaxBracket { lower_bound: 177882.0, upper_bound: Some(253414.0), rate: 0.29 },
    TaxBracket { lower_bound: 253414.0, upper_bound: None, rate: 0.33 },
];

pub fn get_province_data(province: &str) -> (f64, &'static [TaxBracket], f64) {
    match province {
        "Alberta" => (
            21885.0,
            &[
                TaxBracket { lower_bound: 0.0, upper_bound: Some(148269.0), rate: 0.10 },
                TaxBracket { lower_bound: 148269.0, upper_bound: Some(177922.0), rate: 0.12 },
                TaxBracket { lower_bound: 177922.0, upper_bound: Some(237230.0), rate: 0.13 },
                TaxBracket { lower_bound: 237230.0, upper_bound: Some(355845.0), rate: 0.14 },
                TaxBracket { lower_bound: 355845.0, upper_bound: None, rate: 0.15 },
            ],
            0.0812,
        ),
        "British Columbia" => (
            12580.0,
            &[
                TaxBracket { lower_bound: 0.0, upper_bound: Some(47549.0), rate: 0.0506 },
                TaxBracket { lower_bound: 47549.0, upper_bound: Some(95098.0), rate: 0.077 },
                TaxBracket { lower_bound: 95098.0, upper_bound: Some(109130.0), rate: 0.105 },
                TaxBracket { lower_bound: 109130.0, upper_bound: Some(132506.0), rate: 0.1229 },
                TaxBracket { lower_bound: 132506.0, upper_bound: Some(181394.0), rate: 0.147 },
                TaxBracket { lower_bound: 181394.0, upper_bound: Some(252752.0), rate: 0.168 },
                TaxBracket { lower_bound: 252752.0, upper_bound: None, rate: 0.205 },
            ],
            0.0596,
        ),
        "Manitoba" => (
            15780.0,
            &[
                TaxBracket { lower_bound: 0.0, upper_bound: Some(47000.0), rate: 0.108 },
                TaxBracket { lower_bound: 47000.0, upper_bound: Some(100000.0), rate: 0.1275 },
                TaxBracket { lower_bound: 100000.0, upper_bound: None, rate: 0.174 },
            ],
            0.08,
        ),
        "Saskatchewan" => (
            18491.0,
            &[
                TaxBracket { lower_bound: 0.0, upper_bound: Some(52057.0), rate: 0.105 },
                TaxBracket { lower_bound: 52057.0, upper_bound: Some(148734.0), rate: 0.125 },
                TaxBracket { lower_bound: 148734.0, upper_bound: None, rate: 0.145 },
            ],
            0.11,
        ),
        "Quebec" => (
            18056.0,
            &[
                TaxBracket { lower_bound: 0.0, upper_bound: Some(51780.0), rate: 0.14 },
                TaxBracket { lower_bound: 51780.0, upper_bound: Some(103545.0), rate: 0.19 },
                TaxBracket { lower_bound: 103545.0, upper_bound: Some(126280.0), rate: 0.24 },
                TaxBracket { lower_bound: 126280.0, upper_bound: None, rate: 0.2575 },
            ],
            0.117,
        ),
        "New Brunswick" => (
            13083.0,
            &[
                TaxBracket { lower_bound: 0.0, upper_bound: Some(49835.0), rate: 0.094 },
                TaxBracket { lower_bound: 49835.0, upper_bound: Some(99672.0), rate: 0.14 },
                TaxBracket { lower_bound: 99672.0, upper_bound: Some(185064.0), rate: 0.16 },
                TaxBracket { lower_bound: 185064.0, upper_bound: None, rate: 0.195 },
            ],
            0.053,
        ),
        "Nova Scotia" => (
            11481.0,
            &[
                TaxBracket { lower_bound: 0.0, upper_bound: Some(29590.0), rate: 0.0879 },
                TaxBracket { lower_bound: 29590.0, upper_bound: Some(59180.0), rate: 0.1495 },
                TaxBracket { lower_bound: 59180.0, upper_bound: Some(93000.0), rate: 0.1667 },
                TaxBracket { lower_bound: 93000.0, upper_bound: Some(150000.0), rate: 0.175 },
                TaxBracket { lower_bound: 150000.0, upper_bound: None, rate: 0.21 },
            ],
            0.0885,
        ),
        "Prince Edward Island" => (
            13500.0,
            &[
                TaxBracket { lower_bound: 0.0, upper_bound: Some(32656.0), rate: 0.0965 },
                TaxBracket { lower_bound: 32656.0, upper_bound: Some(64313.0), rate: 0.1363 },
                TaxBracket { lower_bound: 64313.0, upper_bound: Some(105000.0), rate: 0.1665 },
                TaxBracket { lower_bound: 105000.0, upper_bound: Some(140000.0), rate: 0.18 },
                TaxBracket { lower_bound: 140000.0, upper_bound: None, rate: 0.1875 },
            ],
            0.105,
        ),
        "Newfoundland and Labrador" => (
            10826.0,
            &[
                TaxBracket { lower_bound: 0.0, upper_bound: Some(43198.0), rate: 0.087 },
                TaxBracket { lower_bound: 43198.0, upper_bound: Some(86395.0), rate: 0.145 },
                TaxBracket { lower_bound: 86395.0, upper_bound: Some(154244.0), rate: 0.158 },
                TaxBracket { lower_bound: 154244.0, upper_bound: Some(215943.0), rate: 0.173 },
                TaxBracket { lower_bound: 215943.0, upper_bound: None, rate: 0.183 },
            ],
            0.054,
        ),
        "Yukon" => (
            15000.0,
            &[
                TaxBracket { lower_bound: 0.0, upper_bound: Some(57375.0), rate: 0.064 },
                TaxBracket { lower_bound: 57375.0, upper_bound: Some(114750.0), rate: 0.09 },
                TaxBracket { lower_bound: 114750.0, upper_bound: Some(177882.0), rate: 0.109 },
                TaxBracket { lower_bound: 177882.0, upper_bound: Some(253414.0), rate: 0.128 },
                TaxBracket { lower_bound: 253414.0, upper_bound: None, rate: 0.15 },
            ],
            0.0602,
        ),
        "Northwest Territories" => (
            17373.0,
            &[
                TaxBracket { lower_bound: 0.0, upper_bound: Some(50597.0), rate: 0.059 },
                TaxBracket { lower_bound: 50597.0, upper_bound: Some(101198.0), rate: 0.086 },
                TaxBracket { lower_bound: 101198.0, upper_bound: Some(164525.0), rate: 0.122 },
                TaxBracket { lower_bound: 164525.0, upper_bound: None, rate: 0.1405 },
            ],
            0.115,
        ),
        "Nunavut" => (
            18767.0,
            &[
                TaxBracket { lower_bound: 0.0, upper_bound: Some(50789.0), rate: 0.04 },
                TaxBracket { lower_bound: 50789.0, upper_bound: Some(101577.0), rate: 0.07 },
                TaxBracket { lower_bound: 101577.0, upper_bound: Some(165129.0), rate: 0.09 },
                TaxBracket { lower_bound: 165129.0, upper_bound: None, rate: 0.115 },
            ],
            0.0285,
        ),
        // Default: Ontario
        _ => (
            11865.0,
            &[
                TaxBracket { lower_bound: 0.0, upper_bound: Some(52886.0), rate: 0.0505 },
                TaxBracket { lower_bound: 52886.0, upper_bound: Some(105775.0), rate: 0.0915 },
                TaxBracket { lower_bound: 105775.0, upper_bound: Some(150000.0), rate: 0.1116 },
                TaxBracket { lower_bound: 150000.0, upper_bound: Some(220000.0), rate: 0.1216 },
                TaxBracket { lower_bound: 220000.0, upper_bound: None, rate: 0.1316 },
            ],
            0.05702,
        ),
    }
}

fn calculate_bracket_tax(taxable_income: f64, brackets: &[TaxBracket], grossed_up_dividends: f64, div_credit_rate: f64) -> f64 {
    let mut tax_amount = 0.0;
    for bracket in brackets {
        if bracket.lower_bound > taxable_income {
            break;
        }
        let upper = bracket.upper_bound.unwrap_or(f64::INFINITY);
        if upper < taxable_income {
            tax_amount += (upper - bracket.lower_bound) * bracket.rate;
        } else {
            tax_amount += (taxable_income - bracket.lower_bound) * bracket.rate;
        }
    }
    let dividend_tax_credit = grossed_up_dividends * div_credit_rate;
    (tax_amount - dividend_tax_credit).max(0.0)
}

pub fn calculate_post_tax_amount(
    amount: f64,
    province: &str,
    grossed_up_dividends: f64,
) -> f64 {
    let (prov_basic, prov_brackets, prov_dtc_rate) = get_province_data(province);
    let prov_income = (amount - prov_basic).max(0.0);
    let fed_income = (amount - FEDERAL_BASIC_AMOUNT).max(0.0);

    let tax_prov = calculate_bracket_tax(prov_income, prov_brackets, grossed_up_dividends, prov_dtc_rate);
    let tax_fed = calculate_bracket_tax(fed_income, REAL_FEDERAL_BRACKETS, grossed_up_dividends, FEDERAL_DIV_CREDIT_RATE);

    amount - tax_prov - tax_fed
}

pub fn get_pre_tax_withdrawals(
    post_tax_needed: f64,
    income: f64,
    dividend_yield: f64,
    province: &str,
    marg_principal: f64,
    marg_cap_gains: f64,
    target_pcts: [f64; 3], // [TFSA, RRSP, MARG]
) -> [f64; 3] {
    let target_tfsa_pct = target_pcts[0];
    let target_rrsp_pct = target_pcts[1];
    let target_marg_pct = target_pcts[2];

    let total_non_taxable = target_rrsp_pct + target_marg_pct;
    let marg_total = marg_principal + marg_cap_gains;
    let ratio_cg2p = if marg_total > 0.0 { marg_cap_gains / marg_total } else { 0.0 };
    let ratio_cg = 0.50;

    let dividends = marg_total * dividend_yield;
    let grossed_up_dividends = dividends * 1.38;

    let mut pre_tax_rrsp = (post_tax_needed - income - dividends) * target_rrsp_pct;
    let mut pre_tax_marg = (post_tax_needed - income - dividends) * target_marg_pct;
    let mut pre_tax_tfsa = (post_tax_needed - income - dividends) * target_tfsa_pct;

    if total_non_taxable != 0.0 {
        let tolerance = 50.0;
        let mut diff_total = f64::INFINITY;
        let mut iterations = 0;

        while diff_total.abs() > tolerance && iterations < 50 {
            iterations += 1;
            let taxable_rrsp = pre_tax_rrsp;
            let taxable_margin = pre_tax_marg * ratio_cg2p * ratio_cg;
            let pre_tax_total = income + taxable_rrsp + taxable_margin + grossed_up_dividends;

            let post_tax_total = calculate_post_tax_amount(pre_tax_total, province, grossed_up_dividends);
            let effective_rate = if pre_tax_total != 0.0 {
                1.0 - post_tax_total / pre_tax_total
            } else {
                0.0
            };

            let effective_income = income * (1.0 - effective_rate);
            let effective_rrsp = pre_tax_rrsp * (1.0 - effective_rate);
            let effective_marg = pre_tax_marg * (1.0 - ratio_cg2p)
                + pre_tax_marg * ratio_cg2p * (1.0 - ratio_cg)
                + pre_tax_marg * ratio_cg2p * (ratio_cg * (1.0 - effective_rate));
            let effective_dividends = dividends - grossed_up_dividends * effective_rate;
            let effective_tfsa = if target_tfsa_pct != 0.0 { pre_tax_tfsa } else { 0.0 };

            diff_total = post_tax_needed - effective_income - effective_rrsp - effective_marg - effective_tfsa - effective_dividends;

            let new_guess_total = pre_tax_rrsp + pre_tax_marg + pre_tax_tfsa + diff_total;
            pre_tax_rrsp = new_guess_total * target_rrsp_pct;
            pre_tax_marg = new_guess_total * target_marg_pct;
            pre_tax_tfsa = new_guess_total * target_tfsa_pct;
        }
    } else {
        let pre_tax_total = income + grossed_up_dividends;
        let post_tax_total = calculate_post_tax_amount(pre_tax_total, province, grossed_up_dividends);
        let effective_rate = if pre_tax_total != 0.0 {
            1.0 - post_tax_total / pre_tax_total
        } else {
            0.0
        };
        let effective_income = income * (1.0 - effective_rate);
        let effective_dividends = dividends - grossed_up_dividends * effective_rate;
        pre_tax_tfsa = post_tax_needed - effective_income - effective_dividends;
    }

    [pre_tax_tfsa.max(0.0), pre_tax_rrsp.max(0.0), pre_tax_marg.max(0.0)]
}
