//! slot-market — a Harberger-taxed timechain on Solana (devnet demo).
//!
//! Every Solana slot is an ownable asset. The owner names an asking price;
//! anyone can buy at that price at any time. The owner pays a 5%/year tax on
//! the price from a pre-funded escrow; if the escrow runs dry the slot is
//! delinquent and anyone can seize it for the accrued tax.
//!
//! Slot account (PDA, seeds = [b"slot", slot_number_le]):
//!   [0]       version = 1
//!   [1..33]   owner pubkey
//!   [33..41]  price u64 LE (lamports)
//!   [41..49]  escrow u64 LE (lamports available for tax)
//!   [49..57]  last_settle i64 LE (unix ts)
//!   [57..65]  claimed_at i64 LE (unix ts)
//!   [65]      bump
//!   [66..74]  slot number u64 LE
//!   [74..80]  padding
//! Account lamports = rent_exempt_min(72) + escrow.
//!
//! Instructions (data = [tag, slot u64 LE, arg u64 LE] except settle):
//!   0 claim(slot, price)        accounts: payer, slot, treasury, system
//!   1 buy(slot, new_price)      accounts: buyer, slot, owner, treasury, system
//!   2 revalue(slot, new_price)  accounts: owner, slot, treasury, system
//!   3 topup(slot, amount)       accounts: payer, slot, system
//!   4 seize(slot, new_price)    accounts: seizer, slot, treasury, system
//!   5 settle(slot)              accounts: slot, treasury
//!
//! Treasury = PDA [b"treasury"] (system-owned, lazily created on first claim).

use solana_program::{
    account_info::{next_account_info, AccountInfo},
    clock::Clock,
    entrypoint,
    entrypoint::ProgramResult,
    msg,
    program::invoke,
    program::invoke_signed,
    program_error::ProgramError,
    pubkey::Pubkey,
    rent::Rent,
    sysvar::Sysvar,
};
use solana_system_interface::{instruction as system_instruction, program as system_program};

entrypoint!(process_instruction);

pub const SLOT_SEED: &[u8] = b"slot";
pub const TREASURY_SEED: &[u8] = b"treasury";
pub const ACCOUNT_SIZE: usize = 80;
pub const TAX_BPS: u64 = 500; // 5% of price per year
pub const FEE_BPS: u64 = 200; // 2% of price per sale
pub const YEAR_SECS: i64 = 31_536_000;
pub const CLAIM_FEE: u64 = 5_000_000; // 0.005 SOL
const VERSION: u8 = 1;

const E_BAD_ACCOUNT: u32 = 1;
const E_ALREADY_CLAIMED: u32 = 2;
const E_NOT_OWNER: u32 = 3;
const E_ZERO_PRICE: u32 = 4;
const E_NOT_DELINQUENT: u32 = 5;
const E_FUTURE_SLOT: u32 = 6;
const E_BAD_TREASURY: u32 = 7;
const E_SELF_BUY: u32 = 8;
const E_OWNER_MISMATCH: u32 = 9;
const E_BAD_DATA: u32 = 10;
const E_ZERO_AMOUNT: u32 = 11;

#[derive(Clone, Copy)]
pub struct SlotState {
    pub owner: Pubkey,
    pub price: u64,
    pub escrow: u64,
    pub last_settle: i64,
    pub claimed_at: i64,
    pub bump: u8,
    pub slot: u64,
}

fn custom(code: u32) -> ProgramError {
    ProgramError::Custom(code)
}

fn read_slot(data: &[u8]) -> Result<SlotState, ProgramError> {
    if data.len() < ACCOUNT_SIZE || data[0] != VERSION {
        return Err(custom(E_BAD_DATA));
    }
    let mut owner_bytes = [0u8; 32];
    owner_bytes.copy_from_slice(&data[1..33]);
    Ok(SlotState {
        owner: Pubkey::new_from_array(owner_bytes),
        price: u64::from_le_bytes(data[33..41].try_into().unwrap()),
        escrow: u64::from_le_bytes(data[41..49].try_into().unwrap()),
        last_settle: i64::from_le_bytes(data[49..57].try_into().unwrap()),
        claimed_at: i64::from_le_bytes(data[57..65].try_into().unwrap()),
        bump: data[65],
        slot: u64::from_le_bytes(data[66..74].try_into().unwrap()),
    })
}

fn write_slot(data: &mut [u8], s: &SlotState) {
    data[0] = VERSION;
    data[1..33].copy_from_slice(s.owner.as_ref());
    data[33..41].copy_from_slice(&s.price.to_le_bytes());
    data[41..49].copy_from_slice(&s.escrow.to_le_bytes());
    data[49..57].copy_from_slice(&s.last_settle.to_le_bytes());
    data[57..65].copy_from_slice(&s.claimed_at.to_le_bytes());
    data[65] = s.bump;
    data[66..74].copy_from_slice(&s.slot.to_le_bytes());
}

/// One year of tax on `price`.
fn one_year_tax(price: u64) -> u64 {
    ((price as u128 * TAX_BPS as u128) / 10_000u128) as u64
}

/// Tax accrued between `last_settle` and `now`.
fn accrued_tax(price: u64, last_settle: i64, now: i64) -> u64 {
    if now <= last_settle || price == 0 {
        return 0;
    }
    let elapsed = (now - last_settle) as u128;
    let due = (price as u128 * TAX_BPS as u128 * elapsed)
        / (10_000u128 * YEAR_SECS as u128);
    due.min(u64::MAX as u128) as u64
}

/// Protocol fee on a sale (2% of price).
fn sale_fee(price: u64) -> u64 {
    ((price as u128 * FEE_BPS as u128) / 10_000u128) as u64
}

/// Direct lamport move between two accounts in the same instruction.
fn move_lamports(from: &AccountInfo, to: &AccountInfo, amount: u64) -> Result<(), ProgramError> {
    if amount == 0 {
        return Ok(());
    }
    let mut f = from.try_borrow_mut_lamports()?;
    let mut t = to.try_borrow_mut_lamports()?;
    if **f < amount {
        return Err(ProgramError::InsufficientFunds);
    }
    **f -= amount;
    **t = t
        .checked_add(amount)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    Ok(())
}

fn slot_pda(program_id: &Pubkey, slot: u64) -> (Pubkey, u8, [u8; 8]) {
    let slot_le = slot.to_le_bytes();
    let (pda, bump) = Pubkey::find_program_address(&[SLOT_SEED, &slot_le], program_id);
    (pda, bump, slot_le)
}

pub fn process_instruction(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    input: &[u8],
) -> ProgramResult {
    if input.len() < 9 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let tag = input[0];
    let slot = u64::from_le_bytes(input[1..9].try_into().unwrap());
    let arg = if input.len() >= 17 {
        u64::from_le_bytes(input[9..17].try_into().unwrap())
    } else {
        0
    };
    match tag {
        0 => claim(program_id, accounts, slot, arg),
        1 => buy(program_id, accounts, slot, arg),
        2 => revalue(program_id, accounts, slot, arg),
        3 => topup(program_id, accounts, slot, arg),
        4 => seize(program_id, accounts, slot, arg),
        5 => settle(program_id, accounts, slot),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

fn claim(program_id: &Pubkey, accounts: &[AccountInfo], slot: u64, price: u64) -> ProgramResult {
    let it = &mut accounts.iter();
    let payer = next_account_info(it)?;
    let slot_acc = next_account_info(it)?;
    let treasury = next_account_info(it)?;
    let system = next_account_info(it)?;

    if !payer.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if price == 0 {
        return Err(custom(E_ZERO_PRICE));
    }
    let clock = Clock::get()?;
    if slot >= clock.slot {
        return Err(custom(E_FUTURE_SLOT));
    }
    let (pda, bump, slot_le) = slot_pda(program_id, slot);
    if pda != *slot_acc.key {
        return Err(custom(E_BAD_ACCOUNT));
    }
    if slot_acc.owner != &system_program::id() || !slot_acc.data_is_empty() {
        return Err(custom(E_ALREADY_CLAIMED));
    }

    // Treasury PDA, lazily created on the first claim.
    let (t_pda, t_bump) = Pubkey::find_program_address(&[TREASURY_SEED], program_id);
    if t_pda != *treasury.key {
        return Err(custom(E_BAD_TREASURY));
    }
    if treasury.lamports() == 0 {
        invoke_signed(
            &system_instruction::create_account(
                payer.key,
                treasury.key,
                Rent::get()?.minimum_balance(0),
                0,
                &system_program::id(),
            ),
            &[payer.clone(), treasury.clone(), system.clone()],
            &[&[TREASURY_SEED, &[t_bump]]],
        )?;
    }

    let rent = Rent::get()?.minimum_balance(ACCOUNT_SIZE);
    let escrow = one_year_tax(price);
    let lamports = rent
        .checked_add(escrow)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    invoke_signed(
        &system_instruction::create_account(
            payer.key,
            slot_acc.key,
            lamports,
            ACCOUNT_SIZE as u64,
            program_id,
        ),
        &[payer.clone(), slot_acc.clone(), system.clone()],
        &[&[SLOT_SEED, &slot_le, &[bump]]],
    )?;

    invoke(
        &system_instruction::transfer(payer.key, treasury.key, CLAIM_FEE),
        &[payer.clone(), treasury.clone(), system.clone()],
    )?;

    let st = SlotState {
        owner: *payer.key,
        price,
        escrow,
        last_settle: clock.unix_timestamp,
        claimed_at: clock.unix_timestamp,
        bump,
        slot,
    };
    write_slot(&mut slot_acc.try_borrow_mut_data()?, &st);
    Ok(())
}

fn buy(program_id: &Pubkey, accounts: &[AccountInfo], slot: u64, new_price: u64) -> ProgramResult {
    let it = &mut accounts.iter();
    let buyer = next_account_info(it)?;
    let slot_acc = next_account_info(it)?;
    let owner_acc = next_account_info(it)?;
    let treasury = next_account_info(it)?;
    let system = next_account_info(it)?;

    if !buyer.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if new_price == 0 {
        return Err(custom(E_ZERO_PRICE));
    }
    if slot_acc.owner != program_id {
        return Err(custom(E_BAD_ACCOUNT));
    }
    let (pda, _, _) = slot_pda(program_id, slot);
    if pda != *slot_acc.key {
        return Err(custom(E_BAD_ACCOUNT));
    }
    let mut st = read_slot(&slot_acc.try_borrow_data()?)?;
    if st.owner == *buyer.key {
        return Err(custom(E_SELF_BUY));
    }
    if st.owner != *owner_acc.key {
        return Err(custom(E_OWNER_MISMATCH));
    }

    let now = Clock::get()?.unix_timestamp;
    let due = accrued_tax(st.price, st.last_settle, now);
    let paid = due.min(st.escrow);
    let escrow_after = st.escrow - paid;

    let price = st.price;
    let fee = sale_fee(price);
    let new_escrow = one_year_tax(new_price);

    // CPIs first: the runtime checks that each callee's account subset is
    // balanced since the previous checkpoint, so all direct lamport moves
    // must come after the last invoke.
    invoke(
        &system_instruction::transfer(buyer.key, owner_acc.key, price),
        &[buyer.clone(), owner_acc.clone(), system.clone()],
    )?;
    if fee > 0 {
        invoke(
            &system_instruction::transfer(buyer.key, treasury.key, fee),
            &[buyer.clone(), treasury.clone(), system.clone()],
        )?;
    }
    if new_escrow > 0 {
        invoke(
            &system_instruction::transfer(buyer.key, slot_acc.key, new_escrow),
            &[buyer.clone(), slot_acc.clone(), system.clone()],
        )?;
    }

    // Settle accrued tax and refund the old owner's remaining escrow.
    if paid > 0 {
        move_lamports(slot_acc, treasury, paid)?;
    }
    if escrow_after > 0 {
        move_lamports(slot_acc, owner_acc, escrow_after)?;
    }

    st.owner = *buyer.key;
    st.price = new_price;
    st.escrow = new_escrow;
    st.last_settle = now;
    write_slot(&mut slot_acc.try_borrow_mut_data()?, &st);
    Ok(())
}

fn revalue(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    slot: u64,
    new_price: u64,
) -> ProgramResult {
    let it = &mut accounts.iter();
    let owner = next_account_info(it)?;
    let slot_acc = next_account_info(it)?;
    let treasury = next_account_info(it)?;
    let system = next_account_info(it)?;

    if !owner.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if new_price == 0 {
        return Err(custom(E_ZERO_PRICE));
    }
    if slot_acc.owner != program_id {
        return Err(custom(E_BAD_ACCOUNT));
    }
    let (pda, _, _) = slot_pda(program_id, slot);
    if pda != *slot_acc.key {
        return Err(custom(E_BAD_ACCOUNT));
    }
    let mut st = read_slot(&slot_acc.try_borrow_data()?)?;
    if st.owner != *owner.key {
        return Err(custom(E_NOT_OWNER));
    }

    let now = Clock::get()?.unix_timestamp;
    let due = accrued_tax(st.price, st.last_settle, now);
    let paid = due.min(st.escrow);
    let escrow_after = st.escrow - paid;

    let req = one_year_tax(new_price);
    if escrow_after < req {
        let need = req - escrow_after;
        invoke(
            &system_instruction::transfer(owner.key, slot_acc.key, need),
            &[owner.clone(), slot_acc.clone(), system.clone()],
        )?;
    }

    // Direct lamport moves after the last CPI.
    if paid > 0 {
        move_lamports(slot_acc, treasury, paid)?;
    }
    if escrow_after > req {
        let back = escrow_after - req;
        move_lamports(slot_acc, owner, back)?;
    }

    st.price = new_price;
    st.escrow = req;
    st.last_settle = now;
    write_slot(&mut slot_acc.try_borrow_mut_data()?, &st);
    Ok(())
}

fn topup(program_id: &Pubkey, accounts: &[AccountInfo], slot: u64, amount: u64) -> ProgramResult {
    let it = &mut accounts.iter();
    let payer = next_account_info(it)?;
    let slot_acc = next_account_info(it)?;
    let system = next_account_info(it)?;

    if !payer.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if amount == 0 {
        return Err(custom(E_ZERO_AMOUNT));
    }
    if slot_acc.owner != program_id {
        return Err(custom(E_BAD_ACCOUNT));
    }
    let (pda, _, _) = slot_pda(program_id, slot);
    if pda != *slot_acc.key {
        return Err(custom(E_BAD_ACCOUNT));
    }
    let mut st = read_slot(&slot_acc.try_borrow_data()?)?;

    invoke(
        &system_instruction::transfer(payer.key, slot_acc.key, amount),
        &[payer.clone(), slot_acc.clone(), system.clone()],
    )?;
    st.escrow = st
        .escrow
        .checked_add(amount)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    write_slot(&mut slot_acc.try_borrow_mut_data()?, &st);
    Ok(())
}

fn seize(program_id: &Pubkey, accounts: &[AccountInfo], slot: u64, new_price: u64) -> ProgramResult {
    let it = &mut accounts.iter();
    let seizer = next_account_info(it)?;
    let slot_acc = next_account_info(it)?;
    let treasury = next_account_info(it)?;
    let system = next_account_info(it)?;

    if !seizer.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if new_price == 0 {
        return Err(custom(E_ZERO_PRICE));
    }
    if slot_acc.owner != program_id {
        return Err(custom(E_BAD_ACCOUNT));
    }
    let (pda, _, _) = slot_pda(program_id, slot);
    if pda != *slot_acc.key {
        return Err(custom(E_BAD_ACCOUNT));
    }
    let mut st = read_slot(&slot_acc.try_borrow_data()?)?;
    let now = Clock::get()?.unix_timestamp;
    let due = accrued_tax(st.price, st.last_settle, now);
    if due <= st.escrow {
        return Err(custom(E_NOT_DELINQUENT));
    }

    let new_escrow = one_year_tax(new_price);
    if new_escrow > 0 {
        invoke(
            &system_instruction::transfer(seizer.key, slot_acc.key, new_escrow),
            &[seizer.clone(), slot_acc.clone(), system.clone()],
        )?;
    }
    // Leftover escrow goes to the treasury (after the CPI).
    if st.escrow > 0 {
        move_lamports(slot_acc, treasury, st.escrow)?;
    }

    st.owner = *seizer.key;
    st.price = new_price;
    st.escrow = new_escrow;
    st.last_settle = now;
    write_slot(&mut slot_acc.try_borrow_mut_data()?, &st);
    Ok(())
}

fn settle(program_id: &Pubkey, accounts: &[AccountInfo], slot: u64) -> ProgramResult {
    let it = &mut accounts.iter();
    let slot_acc = next_account_info(it)?;
    let treasury = next_account_info(it)?;

    if slot_acc.owner != program_id {
        return Err(custom(E_BAD_ACCOUNT));
    }
    let (pda, _, _) = slot_pda(program_id, slot);
    if pda != *slot_acc.key {
        return Err(custom(E_BAD_ACCOUNT));
    }
    let mut st = read_slot(&slot_acc.try_borrow_data()?)?;
    let now = Clock::get()?.unix_timestamp;
    let due = accrued_tax(st.price, st.last_settle, now);
    let paid = due.min(st.escrow);
    if paid > 0 {
        move_lamports(slot_acc, treasury, paid)?;
        st.escrow -= paid;
    }
    st.last_settle = now;
    write_slot(&mut slot_acc.try_borrow_mut_data()?, &st);
    Ok(())
}
