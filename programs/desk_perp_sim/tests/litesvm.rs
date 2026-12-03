//! C1 check (PRD §7): open, close and liquidation against the compiled program in LiteSVM,
//! plus an on-chain randomized check that the loss never exceeds margin + open fee.
//!
//! Needs `anchor build` first (loads target/deploy/desk_perp_sim.so).

use anchor_lang::{prelude::Pubkey, InstructionData, ToAccountMetas};
use desk_perp_sim::{accounts as acc, instruction as ix, MarketParams, PriceSource, RelayPrice, Side, CONFIG_SEED, MARKET_SEED, POSITION_SEED, VAULT_SEED};
use solana_instruction::AccountMeta;
use litesvm::LiteSVM;
use litesvm_token::{get_spl_account, spl_token::state::Account as TokenAccount, CreateAssociatedTokenAccount, CreateMint, MintTo};
use solana_account::Account;
use solana_clock::Clock;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;
use solana_transaction::Transaction;

const USDC: u64 = 1_000_000;
const PX: u64 = 100_000_000; // $1.00 in 8 dp
const NOW: i64 = 1_800_000_000;
const FEED: [u8; 32] = [7u8; 32];
const FEE_BPS: u16 = 5;
const MM_BPS: u16 = 400; // < 1/20x, else a 20x position is born liquidatable
const PYTH_RECEIVER: Pubkey = Pubkey::from_str_const("rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ");

fn pid() -> Pubkey {
    desk_perp_sim::ID
}
fn pda(seeds: &[&[u8]]) -> Pubkey {
    Pubkey::find_program_address(seeds, &pid()).0
}
fn sym(s: &str) -> [u8; 16] {
    let mut b = [0u8; 16];
    b[..s.len()].copy_from_slice(s.as_bytes());
    b
}

struct Env {
    svm: LiteSVM,
    admin: Keypair,
    oracle: Keypair,
    mint: Pubkey,
    config: Pubkey,
    vault: Pubkey,
    market: Pubkey,
}

struct User {
    kp: Keypair,
    ata: Pubkey,
}

impl Env {
    fn new(allow_override: bool) -> Self {
        let mut svm = LiteSVM::new();
        svm.add_program_from_file(pid(), concat!(env!("CARGO_MANIFEST_DIR"), "/../../target/deploy/desk_perp_sim.so"))
            .expect("run `anchor build` first");
        let admin = Keypair::new();
        svm.airdrop(&admin.pubkey(), 100_000_000_000).unwrap();
        let mint = CreateMint::new(&mut svm, &admin).decimals(6).send().unwrap();
        let oracle = Keypair::new();
        svm.airdrop(&oracle.pubkey(), 1_000_000_000).unwrap();
        let mut e = Env {
            svm,
            admin,
            oracle,
            mint,
            config: pda(&[CONFIG_SEED]),
            vault: pda(&[VAULT_SEED]),
            market: pda(&[MARKET_SEED, &sym("NVDA")]),
        };
        e.set_time(NOW);

        let a = e.admin.insecure_clone();
        e.send(&[e.ixn(
            acc::InitConfig {
                admin: a.pubkey(),
                config: e.config,
                mint: e.mint,
                vault: e.vault,
                token_program: litesvm_token::TOKEN_ID,
                system_program: solana_sdk_ids::system_program::ID,
            },
            ix::InitConfig { oracle_authority: e.oracle.pubkey(), pyth_receiver: PYTH_RECEIVER, max_price_age_s: 60, allow_override },
        )], &[&a])
        .unwrap();
        e.send(&[e.ixn(
            acc::InitMarket { admin: a.pubkey(), config: e.config, market: e.market, system_program: solana_sdk_ids::system_program::ID },
            ix::InitMarket { symbol: "NVDA".into(), params: params(0) },
        )], &[&a])
        .unwrap();

        // Seed the LP vault with $10,000.
        let lp = e.user(10_000 * USDC);
        e.send(&[e.ixn(
            acc::FundVault { funder: lp.kp.pubkey(), config: e.config, funder_token: lp.ata, vault: e.vault, mint: e.mint, token_program: litesvm_token::TOKEN_ID },
            ix::FundVault { amount: 10_000 * USDC },
        )], &[&lp.kp])
        .unwrap();
        e
    }

    fn ixn(&self, accounts: impl ToAccountMetas, data: impl InstructionData) -> Instruction {
        Instruction { program_id: pid(), accounts: accounts.to_account_metas(None), data: data.data() }
    }

    fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> Result<u64, String> {
        self.svm.expire_blockhash();
        let payer = signers[0].pubkey();
        let tx = Transaction::new(signers, Message::new(ixs, Some(&payer)), self.svm.latest_blockhash());
        self.svm
            .send_transaction(tx)
            .map(|m| m.compute_units_consumed)
            .map_err(|f| format!("{:?}\n{}", f.err, f.meta.logs.join("\n")))
    }

    fn set_time(&mut self, ts: i64) {
        let mut c: Clock = self.svm.get_sysvar();
        c.unix_timestamp = ts;
        self.svm.set_sysvar(&c);
    }

    fn user(&mut self, usdc: u64) -> User {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), 10_000_000_000).unwrap();
        let admin = self.admin.insecure_clone();
        let ata = CreateAssociatedTokenAccount::new(&mut self.svm, &kp, &self.mint).owner(&kp.pubkey()).send().unwrap();
        if usdc > 0 {
            MintTo::new(&mut self.svm, &admin, &self.mint, &ata, usdc).send().unwrap();
        }
        User { kp, ata }
    }

    fn balance(&self, ata: &Pubkey) -> u64 {
        get_spl_account::<TokenAccount>(&self.svm, ata).unwrap().amount
    }

    fn set_override(&mut self, price_e8: u64) -> Result<u64, String> {
        let a = self.admin.insecure_clone();
        self.send(&[self.ixn(
            acc::AdminMarket { admin: a.pubkey(), config: self.config, market: self.market },
            ix::SetPriceOverride { price_e8 },
        )], &[&a])
    }

    fn position(&self, owner: &Pubkey, nonce: u64) -> Pubkey {
        pda(&[POSITION_SEED, owner.as_ref(), &nonce.to_le_bytes()])
    }

    fn open(&mut self, u: &User, nonce: u64, side: Side, margin: u64, lev_bps: u32, delegate: Pubkey, oracle: Option<Pubkey>) -> Result<u64, String> {
        let ixn = self.ixn(
            acc::OpenIsolated {
                payer: u.kp.pubkey(),
                owner: u.kp.pubkey(),
                config: self.config,
                market: self.market,
                position: self.position(&u.kp.pubkey(), nonce),
                owner_token: u.ata,
                vault: self.vault,
                mint: self.mint,
                oracle,
                token_program: litesvm_token::TOKEN_ID,
                system_program: solana_sdk_ids::system_program::ID,
            },
            ix::OpenIsolated { nonce, side, margin, leverage_bps: lev_bps, delegate },
        );
        self.send(&[ixn], &[&u.kp])
    }

    fn settle(&mut self, signer: &Keypair, u: &User, nonce: u64, liquidate: bool, oracle: Option<Pubkey>) -> Result<u64, String> {
        let accounts = acc::Settle {
            signer: signer.pubkey(),
            config: self.config,
            market: self.market,
            position: self.position(&u.kp.pubkey(), nonce),
            owner: u.kp.pubkey(),
            owner_token: u.ata,
            vault: self.vault,
            mint: self.mint,
            oracle,
            token_program: litesvm_token::TOKEN_ID,
        };
        let ixn = if liquidate { self.ixn(accounts, ix::Liquidate {}) } else { self.ixn(accounts, ix::Close {}) };
        self.send(&[ixn], &[signer])
    }

    fn post(&mut self, signer: &Keypair, entries: &[(Pubkey, u64, i64)]) -> Result<u64, String> {
        let mut ixn = self.ixn(
            acc::PostPrices { oracle_authority: signer.pubkey(), config: self.config },
            ix::PostPrices { prices: entries.iter().map(|&(_, p, ts)| RelayPrice { price_e8: p, publish_ts: ts, source_slot: 477_000_000 }).collect() },
        );
        ixn.accounts.extend(entries.iter().map(|&(m, _, _)| AccountMeta::new(m, false)));
        self.send(&[ixn], &[signer])
    }

    fn market_relay(&self, market: &Pubkey) -> (u64, i64, u64) {
        let d = self.svm.get_account(market).unwrap().data;
        // 8 + symbol 16 + feed 32 + max_lev 4 + mm 2 + fee 2 + max_oi 8 + oi 8 + max_profit 4 + override 8 + source 1
        let o = 8 + 16 + 32 + 4 + 2 + 2 + 8 + 8 + 4 + 8 + 1;
        let r = |a: usize| u64::from_le_bytes(d[a..a + 8].try_into().unwrap());
        (r(o), r(o + 8) as i64, r(o + 16))
    }

    fn locked(&self) -> u64 {
        let a = self.svm.get_account(&self.config).unwrap();
        // 8 disc + admin + mint + vault + pyth_receiver (4×32) + max_price_age_s u32 + allow_override u8
        let off = 8 + 32 * 4 + 4 + 1;
        u64::from_le_bytes(a.data[off..off + 8].try_into().unwrap())
    }

    fn put_pyth(&mut self, key: Pubkey, owner: Pubkey, feed: [u8; 32], price: i64, expo: i32, ts: i64, full: bool) {
        self.svm
            .set_account(key, Account { lamports: 10_000_000, data: price_update(feed, price, expo, ts, full), owner, executable: false, rent_epoch: 0 })
            .unwrap();
    }
}

fn params(max_oi: u64) -> MarketParams {
    MarketParams {
        feed_id: FEED,
        max_leverage_bps: 200_000,
        mm_bps: MM_BPS,
        taker_fee_bps: FEE_BPS,
        max_open_interest: max_oi,
        max_profit_bps: 5_000,
        price_source: PriceSource::Relay,
        active: true,
    }
}

fn fee(notional: u64) -> u64 {
    (notional * FEE_BPS as u64).div_ceil(10_000)
}

/// Same layout the program parses (see src/oracle.rs).
fn price_update(feed: [u8; 32], price: i64, expo: i32, ts: i64, full: bool) -> Vec<u8> {
    let mut v = vec![0x22, 0xf1, 0x23, 0x63, 0x9d, 0x7e, 0xf4, 0xcd];
    v.extend_from_slice(&[3u8; 32]);
    if full { v.push(1) } else { v.extend_from_slice(&[0, 5]) }
    v.extend_from_slice(&feed);
    v.extend_from_slice(&price.to_le_bytes());
    v.extend_from_slice(&1u64.to_le_bytes());
    v.extend_from_slice(&expo.to_le_bytes());
    v.extend_from_slice(&ts.to_le_bytes());
    v.extend_from_slice(&(ts - 1).to_le_bytes());
    v.extend_from_slice(&price.to_le_bytes());
    v.extend_from_slice(&1u64.to_le_bytes());
    v.extend_from_slice(&1u64.to_le_bytes());
    v
}

// ------------------------------------------------------------------ tests

#[test]
fn open_and_close_up_with_profit() {
    let mut e = Env::new(true);
    let u = e.user(100 * USDC);
    e.set_override(100 * PX).unwrap();
    let cu = e.open(&u, 1, Side::Up, 10 * USDC, 100_000, Pubkey::default(), None).unwrap();
    println!("open_isolated CU: {cu}");
    let n = 100 * USDC;
    assert_eq!(e.balance(&u.ata), 100 * USDC - 10 * USDC - fee(n));
    assert_eq!(e.locked(), 10 * USDC + n / 2);

    e.set_override(105 * PX).unwrap(); // +5% → +$5
    let cu = e.settle(&u.kp.insecure_clone(), &u, 1, false, None).unwrap();
    println!("close CU: {cu}");
    assert_eq!(e.balance(&u.ata), 100 * USDC - fee(n) + 5 * USDC - fee(n));
    assert_eq!(e.locked(), 0);
    assert!(e.svm.get_account(&e.position(&u.kp.pubkey(), 1)).map_or(true, |a| a.lamports == 0), "position closed");
}

#[test]
fn down_side_profits_on_drop() {
    let mut e = Env::new(true);
    let u = e.user(100 * USDC);
    e.set_override(100 * PX).unwrap();
    e.open(&u, 1, Side::Down, 10 * USDC, 50_000, Pubkey::default(), None).unwrap(); // 5x → $50
    e.set_override(96 * PX).unwrap(); // −4% → +$2 for DOWN
    e.settle(&u.kp.insecure_clone(), &u, 1, false, None).unwrap();
    assert_eq!(e.balance(&u.ata), 100 * USDC + 2 * USDC - 2 * fee(50 * USDC));
}

#[test]
fn only_owner_or_delegate_can_close_and_funds_go_to_owner() {
    let mut e = Env::new(true);
    let u = e.user(100 * USDC);
    let delegate = Keypair::new();
    let stranger = Keypair::new();
    e.svm.airdrop(&delegate.pubkey(), 1_000_000_000).unwrap();
    e.svm.airdrop(&stranger.pubkey(), 1_000_000_000).unwrap();
    e.set_override(100 * PX).unwrap();
    e.open(&u, 7, Side::Up, 10 * USDC, 100_000, delegate.pubkey(), None).unwrap();

    let err = e.settle(&stranger, &u, 7, false, None).unwrap_err();
    assert!(err.contains("NotOwnerOrDelegate"), "{err}");

    let before = e.balance(&u.ata);
    e.settle(&delegate, &u, 7, false, None).unwrap();
    assert_eq!(e.balance(&u.ata), before + 10 * USDC - fee(100 * USDC));
}

#[test]
fn liquidation_only_below_maintenance() {
    let mut e = Env::new(true);
    let u = e.user(100 * USDC);
    let keeper = Keypair::new();
    e.svm.airdrop(&keeper.pubkey(), 1_000_000_000).unwrap();
    e.set_override(100 * PX).unwrap();
    e.open(&u, 1, Side::Up, 10 * USDC, 100_000, Pubkey::default(), None).unwrap();
    let after_open = e.balance(&u.ata);

    e.set_override(96 * PX).unwrap(); // equity $6 > maint $4
    let err = e.settle(&keeper, &u, 1, true, None).unwrap_err();
    assert!(err.contains("NotLiquidatable"), "{err}");

    e.set_override(94 * PX).unwrap(); // equity $4 ≤ maint $4
    e.settle(&keeper, &u, 1, true, None).unwrap();
    assert_eq!(e.balance(&u.ata), after_open + 4 * USDC - fee(100 * USDC));
    assert_eq!(e.locked(), 0);
}

#[test]
fn gap_through_liquidation_loses_exactly_margin_plus_open_fee() {
    let mut e = Env::new(true);
    let u = e.user(100 * USDC);
    e.set_override(100 * PX).unwrap();
    e.open(&u, 1, Side::Up, 10 * USDC, 200_000, Pubkey::default(), None).unwrap(); // 20x
    e.set_override(50 * PX).unwrap(); // −50% gap: raw loss $100 on $10 margin
    let anyone = Keypair::new();
    e.svm.airdrop(&anyone.pubkey(), 1_000_000_000).unwrap();
    e.settle(&anyone, &u, 1, true, None).unwrap();
    assert_eq!(100 * USDC - e.balance(&u.ata), 10 * USDC + fee(200 * USDC));
}

#[test]
fn profit_capped_at_reserve() {
    let mut e = Env::new(true);
    let u = e.user(100 * USDC);
    e.set_override(100 * PX).unwrap();
    e.open(&u, 1, Side::Up, 10 * USDC, 100_000, Pubkey::default(), None).unwrap();
    e.set_override(300 * PX).unwrap(); // +200%, cap is 50% of notional = $50
    e.settle(&u.kp.insecure_clone(), &u, 1, false, None).unwrap();
    assert_eq!(e.balance(&u.ata), 100 * USDC - fee(100 * USDC) + 50 * USDC);
}

#[test]
fn pyth_price_path_and_rejections() {
    let mut e = Env::new(true);
    let u = e.user(100 * USDC);
    let px = Pubkey::new_unique();
    let a = e.admin.insecure_clone();
    let mut p = params(0);
    p.price_source = PriceSource::Pyth;
    let upd = e.ixn(acc::AdminMarket { admin: a.pubkey(), config: e.config, market: e.market }, ix::UpdateMarket { params: p });
    e.send(&[upd], &[&a]).unwrap();

    // No override and no oracle account.
    let err = e.open(&u, 1, Side::Up, USDC, 20_000, Pubkey::default(), None).unwrap_err();
    assert!(err.contains("OracleMissing"), "{err}");

    // Wrong owner.
    e.put_pyth(px, Pubkey::new_unique(), FEED, 18_312_345, -5, NOW, true);
    assert!(e.open(&u, 1, Side::Up, USDC, 20_000, Pubkey::default(), Some(px)).unwrap_err().contains("OracleOwner"));
    // Wrong feed.
    e.put_pyth(px, PYTH_RECEIVER, [1u8; 32], 18_312_345, -5, NOW, true);
    assert!(e.open(&u, 1, Side::Up, USDC, 20_000, Pubkey::default(), Some(px)).unwrap_err().contains("OracleFeedMismatch"));
    // Partially verified.
    e.put_pyth(px, PYTH_RECEIVER, FEED, 18_312_345, -5, NOW, false);
    assert!(e.open(&u, 1, Side::Up, USDC, 20_000, Pubkey::default(), Some(px)).unwrap_err().contains("OracleUnverified"));
    // Stale (61 s > 60 s).
    e.put_pyth(px, PYTH_RECEIVER, FEED, 18_312_345, -5, NOW - 61, true);
    assert!(e.open(&u, 1, Side::Up, USDC, 20_000, Pubkey::default(), Some(px)).unwrap_err().contains("OracleStale"));

    // Good: $183.12345, 2x on $1 → notional $2; close +10% later.
    e.put_pyth(px, PYTH_RECEIVER, FEED, 18_312_345, -5, NOW, true);
    e.open(&u, 1, Side::Up, USDC, 20_000, Pubkey::default(), Some(px)).unwrap();
    e.set_time(NOW + 30);
    e.put_pyth(px, PYTH_RECEIVER, FEED, 20_143_579, -5, NOW + 30, true);
    e.settle(&u.kp.insecure_clone(), &u, 1, false, Some(px)).unwrap();
    // pnl = 2 × (201.43579 − 183.12345)/183.12345 = 0.2 → floor in base units
    let pnl = (2 * USDC as i128 * (20_143_579 - 18_312_345)).div_euclid(18_312_345) as u64;
    assert_eq!(e.balance(&u.ata), 100 * USDC + pnl - 2 * fee(2 * USDC));
}

#[test]
fn override_disabled_in_production_config() {
    let mut e = Env::new(false);
    let err = e.set_override(100 * PX).unwrap_err();
    assert!(err.contains("OverrideDisabled"), "{err}");
}

#[test]
fn guards() {
    let mut e = Env::new(true);
    let u = e.user(10_000 * USDC);
    e.set_override(100 * PX).unwrap();
    // Above max leverage (20x) and below 1x.
    assert!(e.open(&u, 1, Side::Up, USDC, 200_001, Pubkey::default(), None).unwrap_err().contains("BadLeverage"));
    assert!(e.open(&u, 1, Side::Up, USDC, 9_999, Pubkey::default(), None).unwrap_err().contains("BadLeverage"));
    assert!(e.open(&u, 1, Side::Up, 0, 20_000, Pubkey::default(), None).unwrap_err().contains("ZeroMargin"));
    // $5,000 margin at 20x reserves $50,000 profit: vault has $10,000.
    assert!(e.open(&u, 1, Side::Up, 5_000 * USDC, 200_000, Pubkey::default(), None).unwrap_err().contains("VaultInsufficient"));

    // Locked collateral can't be withdrawn.
    e.open(&u, 2, Side::Up, 100 * USDC, 100_000, Pubkey::default(), None).unwrap(); // locks 100 + 500
    let a = e.admin.insecure_clone();
    let to = CreateAssociatedTokenAccount::new(&mut e.svm, &a, &e.mint).owner(&a.pubkey()).send().unwrap();
    let vault_bal = e.balance(&e.vault);
    let w = |amount| ix::WithdrawVault { amount };
    let accts = || acc::WithdrawVault { admin: a.pubkey(), config: e.config, to, vault: e.vault, mint: e.mint, token_program: litesvm_token::TOKEN_ID };
    let free = vault_bal - e.locked();
    let (too_much, exact) = (e.ixn(accts(), w(free + 1)), e.ixn(accts(), w(free)));
    let err = e.send(&[too_much], &[&a]).unwrap_err();
    assert!(err.contains("WithdrawLocked"), "{err}");
    e.send(&[exact], &[&a]).unwrap();

    // Only admin can move prices.
    let mallory = e.user(0);
    let err = e
        .send(&[e.ixn(acc::AdminMarket { admin: mallory.kp.pubkey(), config: e.config, market: e.market }, ix::SetPriceOverride { price_e8: 1 })], &[&mallory.kp])
        .unwrap_err();
    assert!(err.contains("NotAdmin"), "{err}");
}

#[test]
fn open_interest_cap() {
    let mut e = Env::new(true);
    let a = e.admin.insecure_clone();
    e.send(&[e.ixn(acc::AdminMarket { admin: a.pubkey(), config: e.config, market: e.market }, ix::UpdateMarket { params: params(150 * USDC) })], &[&a])
        .unwrap();
    let u = e.user(1_000 * USDC);
    e.set_override(100 * PX).unwrap();
    e.open(&u, 1, Side::Up, 10 * USDC, 100_000, Pubkey::default(), None).unwrap(); // OI 100
    assert!(e.open(&u, 2, Side::Up, 10 * USDC, 100_000, Pubkey::default(), None).unwrap_err().contains("OpenInterestCap"));
    e.settle(&u.kp.insecure_clone(), &u, 1, false, None).unwrap(); // OI back to 0
    e.open(&u, 2, Side::Up, 10 * USDC, 100_000, Pubkey::default(), None).unwrap();
}

/// On-chain fuzz: random side, margin, leverage and exit price; the owner's realized loss
/// is never more than margin + open fee, and the vault reserve always returns to zero.
#[test]
fn fuzz_loss_never_exceeds_margin_on_chain() {
    let mut e = Env::new(true);
    let u = e.user(1_000_000 * USDC);
    // Deep LP vault so random winners never exhaust the reserve (covered by `guards`).
    let lp = e.user(1_000_000 * USDC);
    let fund = e.ixn(
        acc::FundVault { funder: lp.kp.pubkey(), config: e.config, funder_token: lp.ata, vault: e.vault, mint: e.mint, token_program: litesvm_token::TOKEN_ID },
        ix::FundVault { amount: 1_000_000 * USDC },
    );
    e.send(&[fund], &[&lp.kp]).unwrap();
    let mut seed: u64 = 0x9E3779B97F4A7C15;
    let mut rnd = |m: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % m
    };
    for nonce in 0..200u64 {
        let side = if rnd(2) == 0 { Side::Up } else { Side::Down };
        let margin = (1 + rnd(250)) * USDC;
        let lev = 10_000 + rnd(190_001) as u32;
        let entry = (1 + rnd(1_000)) * PX;
        // exit anywhere from −100% to +200%
        let exit = (entry as u128 * rnd(30_001) as u128 / 10_000).max(1) as u64;

        e.set_override(entry).unwrap();
        let before = e.balance(&u.ata);
        e.open(&u, nonce, side, margin, lev, Pubkey::default(), None).unwrap();
        e.set_override(exit).unwrap();
        let liq = e.settle(&u.kp.insecure_clone(), &u, nonce, true, None).is_ok();
        if !liq {
            e.settle(&u.kp.insecure_clone(), &u, nonce, false, None).unwrap();
        }
        let notional = margin as u128 * lev as u128 / 10_000;
        let open_fee = fee(notional as u64);
        let loss = before as i128 - e.balance(&u.ata) as i128;
        assert!(loss <= (margin + open_fee) as i128, "nonce {nonce}: loss {loss} > margin {margin} + fee {open_fee}");
        assert_eq!(e.locked(), 0);
    }
}

#[test]
fn relayed_prices_drive_open_and_close() {
    let mut e = Env::new(true);
    let u = e.user(100 * USDC);
    let o = e.oracle.insecure_clone();
    let m = e.market;

    // Nothing posted yet.
    assert!(e.open(&u, 1, Side::Up, 10 * USDC, 100_000, Pubkey::default(), None).unwrap_err().contains("OracleMissing"));

    let cu = e.post(&o, &[(m, 148_64000000, NOW)]).unwrap();
    println!("post_prices (1 market) CU: {cu}");
    assert_eq!(e.market_relay(&m), (148_64000000, NOW, 477_000_000));
    e.open(&u, 1, Side::Up, 10 * USDC, 100_000, Pubkey::default(), None).unwrap();

    // +2% half a minute later.
    e.set_time(NOW + 30);
    e.post(&o, &[(m, 151_61280000, NOW + 30)]).unwrap();
    e.settle(&u.kp.insecure_clone(), &u, 1, false, None).unwrap();
    assert_eq!(e.balance(&u.ata), 100 * USDC + 2 * USDC - 2 * fee(100 * USDC));
}

#[test]
fn relay_guards() {
    let mut e = Env::new(true);
    let o = e.oracle.insecure_clone();
    let m = e.market;
    let mallory = e.user(0);

    let err = e.post(&mallory.kp, &[(m, PX, NOW)]).unwrap_err();
    assert!(err.contains("NotOracleAuthority"), "{err}");
    let err = e.post(&o, &[(m, PX, NOW + 31)]).unwrap_err();
    assert!(err.contains("RelayFromFuture"), "{err}");
    let err = e.post(&o, &[(m, 0, NOW)]).unwrap_err();
    assert!(err.contains("OracleBadPrice"), "{err}");
    // Not a SimMarket (the config account) is rejected.
    let cfg = e.config;
    assert!(e.post(&o, &[(cfg, PX, NOW)]).is_err());
    // Account count must match.
    let mut bad = e.ixn(
        acc::PostPrices { oracle_authority: o.pubkey(), config: e.config },
        ix::PostPrices { prices: vec![RelayPrice { price_e8: PX, publish_ts: NOW, source_slot: 1 }] },
    );
    assert!(e.send(&[bad.clone()], &[&o]).unwrap_err().contains("RelayAccounts"));
    // Read-only market is rejected.
    bad.accounts.push(AccountMeta::new_readonly(m, false));
    assert!(e.send(&[bad], &[&o]).unwrap_err().contains("RelayAccounts"));

    // A repeated or older tick is skipped, not an error.
    e.post(&o, &[(m, 100 * PX, NOW)]).unwrap();
    e.post(&o, &[(m, 999 * PX, NOW)]).unwrap();
    e.post(&o, &[(m, 999 * PX, NOW - 5)]).unwrap();
    assert_eq!(e.market_relay(&m).0, 100 * PX);

    // Stale after max_price_age_s (60 s).
    let u = e.user(100 * USDC);
    e.set_time(NOW + 61);
    let err = e.open(&u, 1, Side::Up, USDC, 20_000, Pubkey::default(), None).unwrap_err();
    assert!(err.contains("OracleStale"), "{err}");

    // Only admin rotates the relayer key.
    let rot = |by: &Keypair, cfg: Pubkey| (acc::AdminConfig { admin: by.pubkey(), config: cfg }, ix::SetOracleAuthority { oracle_authority: by.pubkey() });
    let (a1, d1) = rot(&mallory.kp, e.config);
    let i1 = e.ixn(a1, d1);
    assert!(e.send(&[i1], &[&mallory.kp]).unwrap_err().contains("NotAdmin"));
}

#[test]
fn relay_batch_across_markets() {
    let mut e = Env::new(true);
    let a = e.admin.insecure_clone();
    let o = e.oracle.insecure_clone();
    let mut markets = vec![e.market];
    for s in ["AAPL", "MSFT", "TSLA", "META", "AMZN", "GOOGL", "ORCL", "MU", "AMD", "INTC", "SPY", "QQQ", "TLT", "PLTR", "COIN", "HOOD", "NFLX", "CRM"] {
        let m = pda(&[MARKET_SEED, &sym(s)]);
        let i = e.ixn(
            acc::InitMarket { admin: a.pubkey(), config: e.config, market: m, system_program: solana_sdk_ids::system_program::ID },
            ix::InitMarket { symbol: s.into(), params: params(0) },
        );
        e.send(&[i], &[&a]).unwrap();
        markets.push(m);
    }
    let entries: Vec<_> = markets.iter().enumerate().map(|(i, m)| (*m, (100 + i as u64) * PX, NOW)).collect();
    let cu = e.post(&o, &entries).unwrap();
    println!("post_prices ({} markets) CU: {cu}", entries.len());
    for (i, m) in markets.iter().enumerate() {
        assert_eq!(e.market_relay(m).0, (100 + i as u64) * PX);
    }
}
