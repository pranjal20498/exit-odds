use borsh::{BorshDeserialize, BorshSerialize};

pub const ONE_USDC: u64 = 1_000_000;
pub const MAX_SOL: u64 = 100;
pub const WINDOW_SECONDS: i64 = 30;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum RuleError {
    InvalidTerms = 1,
    WrongPhase,
    OutsideWindow,
    PositionChanged,
    TrimCostExceeded,
    WrongAccount,
}

#[derive(BorshDeserialize, BorshSerialize, Clone, Copy, Debug, Eq, PartialEq)]
pub enum State {
    Offered,
    Accepted,
    Underfilled,
    Filled,
    Expired,
    Unclaimed,
}

#[derive(BorshDeserialize, BorshSerialize, Clone, Debug, Eq, PartialEq)]
pub struct Terms {
    pub trader: [u8; 32],
    pub trader_account: [u8; 32],
    pub market: [u8; 32],
    pub nonce: u128,
    pub starts_at: i64,
    pub offer_expires_at: i64,
    pub initial_lots: u64,
    pub exit_lots: u64,
    pub lots_per_sol: u64,
    pub exit_limit_ticks: u64,
    pub trim_limit_ticks: u64,
    pub reference_ticks: u64,
    pub max_trim_cost: u64,
    pub premium: u64,
}

impl Terms {
    pub fn ends_at(&self) -> Result<i64, RuleError> {
        self.starts_at
            .checked_add(WINDOW_SECONDS)
            .ok_or(RuleError::InvalidTerms)
    }

    pub fn funding(&self) -> Result<u64, RuleError> {
        if self.lots_per_sol == 0 || !self.exit_lots.is_multiple_of(self.lots_per_sol) {
            return Err(RuleError::InvalidTerms);
        }

        let whole_sol = self.exit_lots / self.lots_per_sol;
        if !(1..=MAX_SOL).contains(&whole_sol) {
            return Err(RuleError::InvalidTerms);
        }
        Ok(whole_sol * ONE_USDC)
    }

    pub fn validate(&self, now: i64) -> Result<(), RuleError> {
        let funding = self.funding()?;
        self.ends_at()?;
        if self.offer_expires_at <= now
            || self.offer_expires_at > self.starts_at
            || self.initial_lots < self.exit_lots
            || self.initial_lots > i64::MAX as u64
            || self.exit_limit_ticks == 0
            || self.premium > funding
            || self.premium.checked_add(self.max_trim_cost).is_none()
        {
            return Err(RuleError::InvalidTerms);
        }

        if self.trim_lots() == 0 {
            if self.trim_limit_ticks != 0 || self.max_trim_cost != 0 || self.reference_ticks != 0 {
                return Err(RuleError::InvalidTerms);
            }
        } else if self.trim_limit_ticks == 0 || self.reference_ticks == 0 {
            return Err(RuleError::InvalidTerms);
        }
        Ok(())
    }

    pub fn trim_lots(&self) -> u64 {
        self.initial_lots - self.exit_lots
    }

    pub fn check_trim_cost(&self, tick_size: u64, fees: u64) -> Result<(), RuleError> {
        // The IOC's limit is a conservative lower bound on gross sale proceeds.
        let adverse_ticks = self.reference_ticks.saturating_sub(self.trim_limit_ticks);
        let cost = u128::from(adverse_ticks)
            .checked_mul(u128::from(tick_size))
            .and_then(|per_lot| per_lot.checked_mul(u128::from(self.trim_lots())))
            .and_then(|cost| cost.checked_add(u128::from(fees)))
            .ok_or(RuleError::TrimCostExceeded)?;
        if cost > u128::from(self.max_trim_cost) {
            return Err(RuleError::TrimCostExceeded);
        }
        Ok(())
    }
}

pub fn classify_fill(order_lots: u64, remaining_lots: i64) -> Result<(State, u64), RuleError> {
    let remaining = u64::try_from(remaining_lots).map_err(|_| RuleError::PositionChanged)?;
    let fill = order_lots
        .checked_sub(remaining)
        .ok_or(RuleError::PositionChanged)?;
    let state = if u128::from(fill) * 5 < u128::from(order_lots) * 4 {
        State::Underfilled
    } else {
        State::Filled
    };
    Ok((state, fill))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settles_each_side_of_the_strict_boundary() {
        for (filled, state) in [
            (0, State::Underfilled),
            (4200, State::Underfilled),
            (5599, State::Underfilled),
            (5600, State::Filled),
            (6400, State::Filled),
        ] {
            assert_eq!(
                classify_fill(7000, 7000 - filled),
                Ok((state, filled as u64))
            );
        }
        assert_eq!(classify_fill(7000, 7001), Err(RuleError::PositionChanged));
        assert_eq!(classify_fill(7000, -1), Err(RuleError::PositionChanged));
    }

    #[test]
    fn converts_whole_sol_and_enforces_the_pilot_cap() {
        let mut terms = quote();
        assert_eq!(terms.funding(), Ok(70 * ONE_USDC));
        terms.exit_lots += 1;
        assert_eq!(terms.funding(), Err(RuleError::InvalidTerms));
        terms.exit_lots = 10_100;
        assert_eq!(terms.funding(), Err(RuleError::InvalidTerms));
    }

    #[test]
    fn bounds_the_trim_at_the_worst_price_plus_fees() {
        let terms = quote();
        assert_eq!(terms.validate(100), Ok(()));
        assert_eq!(terms.validate(150), Err(RuleError::InvalidTerms));
        assert_eq!(terms.ends_at(), Ok(210));
        assert_eq!(terms.check_trim_cost(100, 4_400_000), Ok(()));
        assert_eq!(
            terms.check_trim_cost(100, 4_400_001),
            Err(RuleError::TrimCostExceeded)
        );
    }

    fn quote() -> Terms {
        Terms {
            trader: [1; 32],
            trader_account: [2; 32],
            market: [3; 32],
            nonce: 1,
            starts_at: 180,
            offer_expires_at: 150,
            initial_lots: 10_000,
            exit_lots: 7000,
            lots_per_sol: 100,
            exit_limit_ticks: 5988,
            trim_limit_ticks: 5988,
            reference_ticks: 6000,
            max_trim_cost: 8 * ONE_USDC,
            premium: 21 * ONE_USDC,
        }
    }
}
