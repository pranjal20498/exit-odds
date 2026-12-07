use phoenix_rise_accounts::prelude::{
    ActiveTraderBuffer, GlobalConfig, GlobalTraderIndex, Orderbook, Trader,
    derive_active_trader_buffer_address, derive_global_trader_index_address,
    derive_spline_collection_address,
};
use phoenix_rise_ix::{
    constants::{BETA_PHOENIX_INSTRUCTION_ADDRESSES, PROD_PHOENIX_INSTRUCTION_ADDRESSES},
    cpi::{
        CpiScratch,
        phoenix::{PlaceMarketOrder, PlaceMarketOrderArgs},
    },
    types::{OrderFlags, SelfTradeBehavior, Side},
};
use pinocchio::{account_info::AccountInfo, program_error::ProgramError};
use solana_pubkey::Pubkey;

use crate::terms::{RuleError, Terms};

pub struct Market {
    pub asset: u32,
    pub lots_per_sol: u64,
    pub tick_size: u64,
    pub taker_fees: u64,
}

pub fn market(account: &AccountInfo) -> Result<Market, ProgramError> {
    let data = account.try_borrow_data()?;
    let view = Orderbook::try_from_account_bytes(&data).map_err(|_| RuleError::WrongAccount)?;
    let header = view.header();
    let symbol = header.asset_symbol;
    if !symbol.starts_with(b"SOL") || symbol[3..].iter().any(|byte| *byte != 0) {
        return Err(RuleError::WrongAccount.into());
    }
    let decimals = u32::try_from(header.base_lots_decimals).map_err(|_| RuleError::WrongAccount)?;
    let lots_per_sol = 10u64.checked_pow(decimals).ok_or(RuleError::WrongAccount)?;
    let tick_size = header.tick_size_in_quote_lots_per_base_lot.as_inner();
    if tick_size == 0 {
        return Err(RuleError::WrongAccount.into());
    }
    Ok(Market {
        asset: header.asset_id,
        lots_per_sol,
        tick_size,
        taker_fees: header.total_taker_quote_lot_fees.as_inner(),
    })
}

pub fn validate_deployment(
    program: &AccountInfo,
    config: &AccountInfo,
) -> Result<(), ProgramError> {
    let addresses = [
        PROD_PHOENIX_INSTRUCTION_ADDRESSES,
        BETA_PHOENIX_INSTRUCTION_ADDRESSES,
    ]
    .into_iter()
    .find(|deployment| deployment.program_id.as_array() == program.key())
    .ok_or(RuleError::WrongAccount)?;
    if !program.executable()
        || addresses.global_configuration.as_array() != config.key()
        || !config.is_owned_by(program.key())
    {
        return Err(RuleError::WrongAccount.into());
    }
    let data = config.try_borrow_data()?;
    let view = GlobalConfig::try_from_account_bytes(&data).map_err(|_| RuleError::WrongAccount)?;
    if view.account_key() != *config.key() || view.quote_decimals() != 6 {
        return Err(RuleError::WrongAccount.into());
    }
    Ok(())
}

pub struct NativeOrder<'a> {
    pub cpi: PlaceMarketOrder<'a>,
    pub market: Market,
}

impl<'a> NativeOrder<'a> {
    pub fn load(
        accounts: &'a [AccountInfo],
        gti_count: usize,
        trader: &'a AccountInfo,
        terms: &Terms,
        phoenix: &[u8; 32],
    ) -> Result<Self, ProgramError> {
        let [
            program,
            log,
            config,
            trader_account,
            map,
            book,
            spline,
            arenas @ ..,
        ] = accounts
        else {
            return Err(ProgramError::NotEnoughAccountKeys);
        };
        if program.key() != phoenix
            || trader.key() != &terms.trader
            || !trader.is_signer()
            || trader_account.key() != &terms.trader_account
            || book.key() != &terms.market
            || gti_count == 0
            || gti_count >= arenas.len()
            || arenas.len() > 24
        {
            return Err(RuleError::WrongAccount.into());
        }
        validate_deployment(program, config)?;
        let program_key = Pubkey::new_from_array(*phoenix);
        let expected_log = if program_key == PROD_PHOENIX_INSTRUCTION_ADDRESSES.program_id {
            PROD_PHOENIX_INSTRUCTION_ADDRESSES.log_authority
        } else {
            BETA_PHOENIX_INSTRUCTION_ADDRESSES.log_authority
        };
        let config_data = config.try_borrow_data()?;
        let config_view = GlobalConfig::try_from_account_bytes(&config_data)
            .map_err(|_| RuleError::WrongAccount)?;
        if expected_log.as_array() != log.key()
            || config_view.perp_asset_map_key() != *map.key()
            || derive_spline_collection_address(&program_key, &Pubkey::new_from_array(*book.key()))
                .as_array()
                != spline.key()
            || [trader_account, map, book, spline]
                .into_iter()
                .chain(arenas)
                .any(|account| !account.is_owned_by(phoenix))
        {
            return Err(RuleError::WrongAccount.into());
        }
        let (gti, atb) = arenas.split_at(gti_count);
        if config_view.global_trader_index_header_key() != *gti[0].key()
            || config_view.active_trader_buffer_header_key() != *atb[0].key()
        {
            return Err(RuleError::WrongAccount.into());
        }
        for (index, account) in gti.iter().enumerate() {
            if derive_global_trader_index_address(&program_key, index as u16).as_array()
                != account.key()
            {
                return Err(RuleError::WrongAccount.into());
            }
        }
        for (index, account) in atb.iter().enumerate() {
            if derive_active_trader_buffer_address(&program_key, index as u16).as_array()
                != account.key()
            {
                return Err(RuleError::WrongAccount.into());
            }
        }
        let market = market(book)?;
        if market.lots_per_sol != terms.lots_per_sol {
            return Err(RuleError::WrongAccount.into());
        }
        Ok(Self {
            cpi: PlaceMarketOrder {
                phoenix_program: program,
                log_authority: log,
                global_config: config,
                trader,
                trader_account,
                perp_asset_map: map,
                orderbook: book,
                spline_collection: spline,
                global_trader_index: gti,
                active_trader_buffer: atb,
            },
            market,
        })
    }

    pub fn position(&self) -> Result<i64, ProgramError> {
        let data = self.cpi.trader_account.try_borrow_data()?;
        let trader = Trader::try_from_account_bytes(&data).map_err(|_| RuleError::WrongAccount)?;
        let header = trader.header();
        let (address, _) = Pubkey::find_program_address(
            &[
                b"trader",
                &header.authority,
                &[header.trader_pda_index, header.trader_subaccount_index],
            ],
            &Pubkey::new_from_array(*self.cpi.phoenix_program.key()),
        );
        if header.authority != *self.cpi.trader.key()
            || header.key != *self.cpi.trader_account.key()
            || address.as_array() != self.cpi.trader_account.key()
        {
            return Err(RuleError::WrongAccount.into());
        }

        let asset = self.market.asset;
        let gti_data = self
            .cpi
            .global_trader_index
            .iter()
            .map(AccountInfo::try_borrow_data)
            .collect::<Result<Vec<_>, _>>()?;
        let gti =
            GlobalTraderIndex::try_from_account_buffers(gti_data.iter().map(|bytes| &bytes[..]))
                .map_err(|_| RuleError::WrongAccount)?;
        let trader_key = Pubkey::new_from_array(header.key);
        let node = gti.index(&trader_key);
        if node.is_some() != header.trader_state.is_hot() {
            return Err(RuleError::WrongAccount.into());
        }
        if let Some(node) = node {
            let atb_data = self
                .cpi
                .active_trader_buffer
                .iter()
                .map(AccountInfo::try_borrow_data)
                .collect::<Result<Vec<_>, _>>()?;
            let atb = ActiveTraderBuffer::try_from_account_buffers(
                atb_data.iter().map(|bytes| &bytes[..]),
            )
            .map_err(|_| RuleError::WrongAccount)?;
            let position = atb
                .iter_positions(node)
                .find(|(id, _)| id.asset_id() == asset);
            Ok(position.map_or(0, |(_, active)| {
                active.position.base_lot_position.as_inner()
            }))
        } else {
            Ok(trader
                .positions()
                .find(|(id, _)| *id == u64::from(asset))
                .map_or(0, |(_, position)| position.base_lot_position().as_inner()))
        }
    }

    #[inline(never)]
    pub fn sell(
        &self,
        size: u64,
        limit: u64,
        minimum_fill: u64,
        client_order_id: u128,
    ) -> Result<(), ProgramError> {
        let args = PlaceMarketOrderArgs {
            side: Side::Ask,
            price_in_ticks: Some(limit),
            num_base_lots: size,
            num_quote_lots: None,
            min_base_lots_to_fill: minimum_fill,
            min_quote_lots_to_fill: 0,
            self_trade_behavior: SelfTradeBehavior::Abort,
            match_limit: None,
            client_order_id,
            last_valid_slot: None,
            order_flags: OrderFlags::ReduceOnly,
            cancel_existing: false,
        };
        let mut scratch =
            CpiScratch::<32, { PlaceMarketOrder::MAX_DATA_LEN }>::new(self.cpi.phoenix_program);
        self.cpi.invoke(args, &mut scratch)
    }
}
