mod native;
pub mod terms;

use borsh::{BorshDeserialize, BorshSerialize};
use pinocchio::{
    ProgramResult,
    account_info::AccountInfo,
    entrypoint,
    instruction::Signer,
    program_error::ProgramError,
    pubkey::Pubkey,
    seeds,
    sysvars::{Sysvar, clock::Clock, instructions::Instructions, rent::Rent},
};
use pinocchio_system::instructions::{Allocate, Assign, Transfer};
use pinocchio_token::{instructions::TransferChecked, state::TokenAccount};
use solana_pubkey::Pubkey as Address;

use crate::terms::{RuleError, State, Terms, classify_fill};

entrypoint!(process_instruction);

const COMPUTE_BUDGET: Pubkey =
    pinocchio_pubkey::pubkey!("ComputeBudget111111111111111111111111111111");
const OFFER_TAG: u8 = 1;
const OFFER_LEN: usize = 1 + 32 * 6 + 16 + 8 * 12 + 1;

impl From<RuleError> for ProgramError {
    fn from(error: RuleError) -> Self {
        Self::Custom(error as u32)
    }
}

#[derive(BorshDeserialize, BorshSerialize)]
pub struct Offer {
    maker: Pubkey,
    phoenix: Pubkey,
    mint: Pubkey,
    terms: Terms,
    state: State,
    fill_lots: u64,
    decided_at: i64,
}

#[derive(BorshDeserialize, BorshSerialize)]
pub enum Action {
    Fund(Terms),
    Accept { gti_count: u8 },
    Exercise { gti_count: u8 },
    Reclaim,
}

pub fn process_instruction(
    program: &Pubkey,
    accounts: &[AccountInfo],
    data: &[u8],
) -> ProgramResult {
    let action = Action::try_from_slice(data).map_err(|_| ProgramError::InvalidInstructionData)?;
    let now = Clock::get()?.unix_timestamp;
    match action {
        Action::Fund(terms) => fund(program, accounts, terms, now),
        Action::Accept { gti_count } => accept(program, accounts, now, usize::from(gti_count)),
        Action::Exercise { gti_count } => exercise(program, accounts, now, usize::from(gti_count)),
        Action::Reclaim => reclaim(program, accounts, now),
    }
}

#[inline(never)]
fn fund(program: &Pubkey, accounts: &[AccountInfo], terms: Terms, now: i64) -> ProgramResult {
    let [
        maker,
        state,
        vault,
        maker_token,
        mint,
        phoenix,
        config,
        market,
        system,
        token,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    verify_system(system)?;
    verify_token(token)?;
    verify_signer(maker)?;
    terms.validate(now)?;
    native::validate_deployment(phoenix, config)?;
    if terms.trader == *maker.key()
        || terms.market != *market.key()
        || !market.is_owned_by(phoenix.key())
        || native::market(market)?.lots_per_sol != terms.lots_per_sol
    {
        return Err(RuleError::WrongAccount.into());
    }

    let offer = Offer {
        maker: *maker.key(),
        phoenix: *phoenix.key(),
        mint: *mint.key(),
        terms,
        state: State::Offered,
        fill_lots: 0,
        decided_at: 0,
    };
    let nonce = offer.terms.nonce.to_le_bytes();
    let size = offer.terms.exit_lots.to_le_bytes();
    let (address, bump) = offer_address(program, &offer);
    if address.as_array() != state.key() {
        return Err(RuleError::WrongAccount.into());
    }
    let bump = [bump];
    let signer_seeds = seeds!(
        b"offer",
        &offer.maker,
        &offer.terms.trader_account,
        &nonce,
        &size,
        &bump
    );
    create_pda(
        maker,
        state,
        program,
        OFFER_LEN,
        Signer::from(&signer_seeds),
    )?;
    verify_vault(state, vault, mint, &offer, 0)?;
    verify_wallet_token(maker_token, &offer.maker, &offer.mint)?;
    transfer(maker_token, vault, mint, maker, offer.terms.funding()?, &[])?;
    save(state, &offer)
}

#[inline(never)]
fn accept(program: &Pubkey, accounts: &[AccountInfo], now: i64, gti_count: usize) -> ProgramResult {
    let [
        trader,
        state,
        lock,
        vault,
        trader_token,
        maker_token,
        mint,
        instructions,
        system,
        token,
        native_accounts @ ..,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    isolate(program, instructions)?;
    verify_system(system)?;
    verify_token(token)?;
    let mut offer = load(state, program)?;
    if offer.state != State::Offered {
        return Err(RuleError::WrongPhase.into());
    }
    if now >= offer.terms.offer_expires_at {
        return Err(RuleError::OutsideWindow.into());
    }
    let native = native::NativeOrder::load(
        native_accounts,
        gti_count,
        trader,
        &offer.terms,
        &offer.phoenix,
    )?;
    verify_vault(state, vault, mint, &offer, offer.terms.funding()?)?;
    verify_wallet_token(trader_token, &offer.terms.trader, &offer.mint)?;
    verify_wallet_token(maker_token, &offer.maker, &offer.mint)?;

    let nonce = offer.terms.nonce.to_le_bytes();
    let (address, bump) = Address::find_program_address(
        &[b"intent", &offer.terms.trader_account, &nonce],
        &Address::new_from_array(*program),
    );
    if address.as_array() != lock.key() {
        return Err(RuleError::WrongAccount.into());
    }
    let bump = [bump];
    let signer_seeds = seeds!(b"intent", &offer.terms.trader_account, &nonce, &bump);
    create_pda(trader, lock, program, 32, Signer::from(&signer_seeds))?;
    lock.try_borrow_mut_data()?.copy_from_slice(state.key());

    if native.position()? != offer.terms.initial_lots as i64 {
        return Err(RuleError::PositionChanged.into());
    }
    let trim = offer.terms.trim_lots();
    if trim > 0 {
        offer.terms.check_trim_cost(native.market.tick_size, 0)?;
        native.sell(trim, offer.terms.trim_limit_ticks, trim, offer.terms.nonce)?;
        if native.position()? != offer.terms.exit_lots as i64 {
            return Err(RuleError::PositionChanged.into());
        }
        let fees = native::market(native.cpi.orderbook)?
            .taker_fees
            .checked_sub(native.market.taker_fees)
            .ok_or(RuleError::TrimCostExceeded)?;
        offer.terms.check_trim_cost(native.market.tick_size, fees)?;
    }
    transfer(
        trader_token,
        maker_token,
        mint,
        trader,
        offer.terms.premium,
        &[],
    )?;
    offer.state = State::Accepted;
    save(state, &offer)
}

#[inline(never)]
fn exercise(
    program: &Pubkey,
    accounts: &[AccountInfo],
    now: i64,
    gti_count: usize,
) -> ProgramResult {
    let [
        trader,
        state,
        vault,
        trader_token,
        maker_token,
        mint,
        instructions,
        token,
        native_accounts @ ..,
    ] = accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    isolate(program, instructions)?;
    verify_token(token)?;
    let mut offer = load(state, program)?;
    if offer.state != State::Accepted {
        return Err(RuleError::WrongPhase.into());
    }
    if now < offer.terms.starts_at || now >= offer.terms.ends_at()? {
        return Err(RuleError::OutsideWindow.into());
    }
    let native = native::NativeOrder::load(
        native_accounts,
        gti_count,
        trader,
        &offer.terms,
        &offer.phoenix,
    )?;
    verify_vault(state, vault, mint, &offer, offer.terms.funding()?)?;
    if native.position()? != offer.terms.exit_lots as i64 {
        return Err(RuleError::PositionChanged.into());
    }
    native.sell(
        offer.terms.exit_lots,
        offer.terms.exit_limit_ticks,
        0,
        offer.terms.nonce,
    )?;
    let (result, fill) = classify_fill(offer.terms.exit_lots, native.position()?)?;
    let (recipient, wallet) = if result == State::Underfilled {
        (trader_token, &offer.terms.trader)
    } else {
        (maker_token, &offer.maker)
    };
    pay(program, state, vault, recipient, mint, &offer, wallet)?;
    offer.state = result;
    offer.fill_lots = fill;
    offer.decided_at = now;
    save(state, &offer)
}

#[inline(never)]
fn reclaim(program: &Pubkey, accounts: &[AccountInfo], now: i64) -> ProgramResult {
    let [state, vault, maker_token, mint, token] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    verify_token(token)?;
    let mut offer = load(state, program)?;
    let result = match offer.state {
        State::Offered if now >= offer.terms.offer_expires_at => State::Unclaimed,
        State::Accepted if now >= offer.terms.ends_at()? => State::Expired,
        State::Offered | State::Accepted => return Err(RuleError::OutsideWindow.into()),
        _ => return Err(RuleError::WrongPhase.into()),
    };
    verify_vault(state, vault, mint, &offer, offer.terms.funding()?)?;
    pay(
        program,
        state,
        vault,
        maker_token,
        mint,
        &offer,
        &offer.maker,
    )?;
    offer.state = result;
    offer.decided_at = now;
    save(state, &offer)
}

fn offer_address(program: &Pubkey, offer: &Offer) -> (Address, u8) {
    Address::find_program_address(
        &[
            b"offer",
            &offer.maker,
            &offer.terms.trader_account,
            &offer.terms.nonce.to_le_bytes(),
            &offer.terms.exit_lots.to_le_bytes(),
        ],
        &Address::new_from_array(*program),
    )
}

fn load(state: &AccountInfo, program: &Pubkey) -> Result<Offer, ProgramError> {
    if !state.is_owned_by(program) {
        return Err(RuleError::WrongAccount.into());
    }
    let data = state.try_borrow_data()?;
    let [OFFER_TAG, body @ ..] = &data[..] else {
        return Err(RuleError::WrongAccount.into());
    };
    let offer = Offer::try_from_slice(body).map_err(|_| ProgramError::InvalidAccountData)?;
    if offer_address(program, &offer).0.as_array() != state.key() {
        return Err(RuleError::WrongAccount.into());
    }
    Ok(offer)
}

fn save(state: &AccountInfo, offer: &Offer) -> ProgramResult {
    let mut data = state.try_borrow_mut_data()?;
    let [tag, body @ ..] = &mut data[..] else {
        return Err(ProgramError::InvalidAccountData);
    };
    *tag = OFFER_TAG;
    offer
        .serialize(&mut &mut body[..])
        .map_err(|_| ProgramError::InvalidAccountData)
}

fn isolate(program: &Pubkey, account: &AccountInfo) -> ProgramResult {
    let instructions = Instructions::try_from(account)?;
    let current = usize::from(instructions.load_current_index());
    for index in 0..usize::from(instructions.num_instructions()) {
        let expected = if index == current {
            program
        } else {
            &COMPUTE_BUDGET
        };
        if instructions.load_instruction_at(index)?.get_program_id() != expected {
            return Err(ProgramError::InvalidInstructionData);
        }
    }
    Ok(())
}

fn verify_system(system: &AccountInfo) -> ProgramResult {
    if system.key() != &pinocchio_system::ID || !system.executable() {
        return Err(RuleError::WrongAccount.into());
    }
    Ok(())
}

fn verify_token(token: &AccountInfo) -> ProgramResult {
    if token.key() != &pinocchio_token::ID || !token.executable() {
        return Err(RuleError::WrongAccount.into());
    }
    Ok(())
}

fn verify_signer(account: &AccountInfo) -> ProgramResult {
    if !account.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    Ok(())
}

fn verify_wallet_token(account: &AccountInfo, owner: &Pubkey, mint: &Pubkey) -> ProgramResult {
    let state = TokenAccount::from_account_info(account)?;
    if state.owner() != owner
        || state.mint() != mint
        || !state.is_initialized()
        || state.is_frozen()
    {
        return Err(RuleError::WrongAccount.into());
    }
    Ok(())
}

fn verify_vault(
    state: &AccountInfo,
    vault: &AccountInfo,
    mint: &AccountInfo,
    offer: &Offer,
    minimum: u64,
) -> ProgramResult {
    const ATA: Pubkey = pinocchio_pubkey::pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
    let (address, _) = Address::find_program_address(
        &[state.key(), &pinocchio_token::ID, &offer.mint],
        &Address::new_from_array(ATA),
    );
    if address.as_array() != vault.key() || mint.key() != &offer.mint {
        return Err(RuleError::WrongAccount.into());
    }
    verify_wallet_token(vault, state.key(), mint.key())?;
    let token = TokenAccount::from_account_info(vault)?;
    if token.amount() < minimum || token.has_delegate() || token.has_close_authority() {
        return Err(RuleError::WrongAccount.into());
    }
    Ok(())
}

fn create_pda(
    payer: &AccountInfo,
    account: &AccountInfo,
    program: &Pubkey,
    size: usize,
    signer: Signer<'_, '_>,
) -> ProgramResult {
    if !account.is_owned_by(&pinocchio_system::ID) || account.data_len() != 0 {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    let top_up = Rent::get()?
        .minimum_balance(size)
        .saturating_sub(account.lamports());
    if top_up > 0 {
        Transfer {
            from: payer,
            to: account,
            lamports: top_up,
        }
        .invoke()?;
    }
    Allocate {
        account,
        space: size as u64,
    }
    .invoke_signed(core::slice::from_ref(&signer))?;
    Assign {
        account,
        owner: program,
    }
    .invoke_signed(core::slice::from_ref(&signer))
}

#[allow(clippy::too_many_arguments)]
fn pay(
    program: &Pubkey,
    state: &AccountInfo,
    vault: &AccountInfo,
    recipient: &AccountInfo,
    mint: &AccountInfo,
    offer: &Offer,
    wallet: &Pubkey,
) -> ProgramResult {
    verify_wallet_token(recipient, wallet, &offer.mint)?;
    let nonce = offer.terms.nonce.to_le_bytes();
    let size = offer.terms.exit_lots.to_le_bytes();
    let bump = [offer_address(program, offer).1];
    let signer_seeds = seeds!(
        b"offer",
        &offer.maker,
        &offer.terms.trader_account,
        &nonce,
        &size,
        &bump
    );
    transfer(
        vault,
        recipient,
        mint,
        state,
        offer.terms.funding()?,
        &[Signer::from(&signer_seeds)],
    )
}

fn transfer<'a>(
    from: &'a AccountInfo,
    to: &'a AccountInfo,
    mint: &'a AccountInfo,
    authority: &'a AccountInfo,
    amount: u64,
    signers: &[Signer<'_, '_>],
) -> ProgramResult {
    if amount == 0 {
        return Ok(());
    }
    if from.key() == to.key() {
        return Err(RuleError::WrongAccount.into());
    }
    TransferChecked {
        from,
        to,
        mint,
        authority,
        amount,
        decimals: 6,
    }
    .invoke_signed(signers)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offer_layout_fits_the_allocated_account() {
        let offer = Offer {
            maker: [0; 32],
            phoenix: [0; 32],
            mint: [0; 32],
            terms: Terms {
                trader: [0; 32],
                trader_account: [0; 32],
                market: [0; 32],
                nonce: 0,
                starts_at: 0,
                offer_expires_at: 0,
                initial_lots: 0,
                exit_lots: 0,
                lots_per_sol: 0,
                exit_limit_ticks: 0,
                trim_limit_ticks: 0,
                reference_ticks: 0,
                max_trim_cost: 0,
                premium: 0,
            },
            state: State::Offered,
            fill_lots: 0,
            decided_at: 0,
        };
        assert_eq!(1 + borsh::to_vec(&offer).unwrap().len(), OFFER_LEN);
    }
}
