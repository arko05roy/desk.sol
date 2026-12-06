//! D2 check (PRD §7): the router against the compiled sim and the real pm-AMM program
//! (dumped from devnet), in LiteSVM.
//!
//! Needs `anchor build` and `scripts/dump-fixtures.sh` first.

use anchor_lang::{prelude::Pubkey, AccountDeserialize, InstructionData, ToAccountMetas};
use desk_perp_sim::{accounts as sim_acc, instruction as sim_ix, MarketParams, PriceSource, Side};
use desk_router::{
    accounts as acc, instruction as ix, ConfigArgs, EventTrade, HourBook, HourConfigArgs, HourPosition, HourPositionState, InitHourBookArgs,
    Cover, CoverState, OpenArgs, ProtectArgs, RefundLink, TakeHourArgs, TouchDir, TradeState,
};
use litesvm::LiteSVM;
use litesvm_token::{get_spl_account, spl_token::state::Account as TokenAccount, CreateAssociatedTokenAccount, CreateMint, MintTo};
use solana_clock::Clock;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;
use solana_transaction::Transaction;

const USDC: u64 = 1_000_000;
const PX: u64 = 100 * 100_000_000; // $100.00, 8 dp
const NOW: i64 = 1_800_000_000;
const WINDOW: i64 = 600;
const PM_END: i64 = 1_200;
const GRACE: u32 = 300;
const CAP: u64 = 250 * USDC;
const FEE_BPS: u16 = 5;
const MM_BPS: u16 = 250;

const TOKEN: Pubkey = litesvm_token::TOKEN_ID;
const ATA: Pubkey = Pubkey::from_str_const("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM: Pubkey = Pubkey::from_str_const("11111111111111111111111111111111");
const RENT: Pubkey = Pubkey::from_str_const("SysvarRent111111111111111111111111111111111");
const PM: Pubkey = Pubkey::from_str_const("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const MPL: Pubkey = Pubkey::from_str_const("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const DAO: Pubkey = Pubkey::from_str_const("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");
const CU_PROGRAM: Pubkey = Pubkey::from_str_const("ComputeBudget111111111111111111111111111111");
const MOMENT: &str = "NVDA-2026Q4-EARN";

fn root(p: &str) -> String {
    format!("{}/../../{p}", env!("CARGO_MANIFEST_DIR"))
}
fn pda(seeds: &[&[u8]], program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(seeds, program).0
}
fn ata(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    pda(&[owner.as_ref(), TOKEN.as_ref(), mint.as_ref()], &ATA)
}
fn moment() -> [u8; 32] {
    let mut b = [0u8; 32];
    b[..MOMENT.len()].copy_from_slice(MOMENT.as_bytes());
    b
}
fn sym(s: &str) -> [u8; 16] {
    let mut b = [0u8; 16];
    b[..s.len()].copy_from_slice(s.as_bytes());
    b
}
fn cu_limit(units: u32) -> Instruction {
    let mut data = vec![2u8];
    data.extend_from_slice(&units.to_le_bytes());
    Instruction { program_id: CU_PROGRAM, accounts: vec![], data }
}
fn disc(name: &str) -> Vec<u8> {
    // Anchor: sha256("global:<name>")[..8]; values copied from the pm-AMM IDL.
    match name {
        "initialize_market" => vec![35, 35, 189, 193, 155, 48, 170, 203],
        "deposit_liquidity" => vec![245, 99, 59, 25, 151, 71, 233, 249],
        "resolve_market" => vec![155, 23, 80, 173, 46, 74, 23, 239],
        _ => unreachable!(),
    }
}

#[derive(Clone, Copy)]
struct Pm {
    market: Pubkey,
    yes: Pubkey,
    no: Pubkey,
    vault: Pubkey,
}

struct Env {
    svm: LiteSVM,
    admin: Keypair,
    keeper: Keypair,
    creator: Keypair,
    mint: Pubkey,
    sim_config: Pubkey,
    sim_vault: Pubkey,
    sim_market: Pubkey,
    config: Pubkey,
    pm: Pm,
}

struct User {
    kp: Keypair,
    ata: Pubkey,
}

#[derive(Debug)]
struct Trade {
    pda: Pubkey,
    position: Pubkey,
}

impl Env {
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        svm.add_program_from_file(desk_perp_sim::ID, root("target/deploy/desk_perp_sim.so")).expect("anchor build");
        svm.add_program_from_file(desk_router::ID, root("target/deploy/desk_router.so")).expect("anchor build");
        svm.add_program_from_file(PM, root("tests/fixtures/pm_amm.so")).expect("scripts/dump-fixtures.sh");
        svm.add_program_from_file(MPL, root("tests/fixtures/mpl_token_metadata.so")).expect("scripts/dump-fixtures.sh");

        let admin = Keypair::new();
        let keeper = Keypair::new();
        let creator = Keypair::new();
        for k in [&admin, &keeper, &creator] {
            svm.airdrop(&k.pubkey(), 100_000_000_000).unwrap();
        }
        let mint = CreateMint::new(&mut svm, &admin).decimals(6).send().unwrap();
        let mut e = Env {
            svm,
            sim_config: pda(&[b"config"], &desk_perp_sim::ID),
            sim_vault: pda(&[b"vault"], &desk_perp_sim::ID),
            sim_market: pda(&[b"market", &sym("NVDA")], &desk_perp_sim::ID),
            config: pda(&[b"config"], &desk_router::ID),
            pm: Pm { market: Pubkey::default(), yes: Pubkey::default(), no: Pubkey::default(), vault: Pubkey::default() },
            admin,
            keeper,
            creator,
            mint,
        };
        e.set_time(NOW);

        // ---- sim: config, NVDA market, override price, $10k LP.
        let a = e.admin.insecure_clone();
        let sim = |accs: &dyn ToAccountMetas, data: &dyn Fn() -> Vec<u8>| Instruction {
            program_id: desk_perp_sim::ID,
            accounts: accs.to_account_metas(None),
            data: data(),
        };
        let init_cfg = sim(
            &sim_acc::InitConfig { admin: a.pubkey(), config: e.sim_config, mint, vault: e.sim_vault, token_program: TOKEN, system_program: SYSTEM },
            &|| sim_ix::InitConfig { oracle_authority: a.pubkey(), pyth_receiver: Pubkey::new_unique(), max_price_age_s: 60, allow_override: true }.data(),
        );
        let init_mkt = sim(
            &sim_acc::InitMarket { admin: a.pubkey(), config: e.sim_config, market: e.sim_market, system_program: SYSTEM },
            &|| {
                sim_ix::InitMarket {
                    symbol: "NVDA".into(),
                    params: MarketParams {
                        feed_id: [1; 32],
                        max_leverage_bps: 200_000,
                        mm_bps: MM_BPS,
                        taker_fee_bps: FEE_BPS,
                        max_open_interest: 0,
                        max_profit_bps: 5_000,
                        price_source: PriceSource::Relay,
                        active: true,
                    },
                }
                .data()
            },
        );
        e.send(&[init_cfg, init_mkt], &[&a]).unwrap();
        e.set_price(PX);
        let lp = e.user(10_000 * USDC);
        let fund = sim(
            &sim_acc::FundVault { funder: lp.kp.pubkey(), config: e.sim_config, funder_token: lp.ata, vault: e.sim_vault, mint, token_program: TOKEN },
            &|| sim_ix::FundVault { amount: 10_000 * USDC }.data(),
        );
        e.send(&[fund], &[&lp.kp]).unwrap();

        // ---- pm-AMM: a GAP_DOWN market from our creator, seeded with $2,000.
        e.pm = e.create_pm_market(7, 2_000 * USDC);
        let creator = e.creator.pubkey();
        for owner in [DAO, creator] {
            e.fund_ata(&owner, 0);
        }

        // ---- router config.
        let ixn = Instruction {
            program_id: desk_router::ID,
            accounts: acc::InitConfig { admin: a.pubkey(), config: e.config, mint, system_program: SYSTEM }.to_account_metas(None),
            data: ix::InitConfig { args: e.config_args(false) }.data(),
        };
        e.send(&[ixn], &[&a]).unwrap();
        e
    }

    fn config_args(&self, paused: bool) -> ConfigArgs {
        ConfigArgs {
            keeper: self.keeper.pubkey(),
            market_creator: self.creator.pubkey(),
            sim_program: desk_perp_sim::ID,
            pm_program: PM,
            max_loss_cap: CAP,
            force_close_grace_s: GRACE,
            paused,
        }
    }

    fn create_pm_market(&mut self, id: u64, seed: u64) -> Pm {
        self.create_pm_market_at(id, seed, NOW + PM_END, 1_500)
    }

    fn create_pm_market_at(&mut self, id: u64, seed: u64, end_ts: i64, initial_price_bps: u16) -> Pm {
        let c = self.creator.insecure_clone();
        let (pm, init, deposit) = self.pm_market_ixs(id, seed, end_ts, initial_price_bps);
        let cu_init = self.send(&[cu_limit(1_400_000), init], &[&c]).unwrap();
        let cu_dep = self.send(&[cu_limit(1_400_000), deposit], &[&c]).unwrap();
        println!("pm initialize_market: {cu_init} CU, deposit_liquidity: {cu_dep} CU");
        pm
    }

    /// initialize_market + deposit_liquidity (funds the creator's ATA with `seed`).
    fn pm_market_ixs(&mut self, id: u64, seed: u64, end_ts: i64, initial_price_bps: u16) -> (Pm, Instruction, Instruction) {
        let c = self.creator.insecure_clone();
        let market = pda(&[b"market", &id.to_le_bytes()], &PM);
        let yes = pda(&[b"yes_mint", market.as_ref()], &PM);
        let no = pda(&[b"no_mint", market.as_ref()], &PM);
        let vault = pda(&[b"vault", market.as_ref()], &PM);
        let meta = |m: &Pubkey| pda(&[b"metadata", MPL.as_ref(), m.as_ref()], &MPL);
        let name = "NVDA gap down 5%";
        let mut data = disc("initialize_market");
        data.extend_from_slice(&id.to_le_bytes());
        data.extend_from_slice(&end_ts.to_le_bytes());
        data.extend_from_slice(&(name.len() as u32).to_le_bytes());
        data.extend_from_slice(name.as_bytes());
        data.extend_from_slice(&initial_price_bps.to_le_bytes());
        let init = Instruction {
            program_id: PM,
            accounts: vec![
                AccountMeta::new(c.pubkey(), true),
                AccountMeta::new(market, false),
                AccountMeta::new_readonly(self.mint, false),
                AccountMeta::new(yes, false),
                AccountMeta::new(no, false),
                AccountMeta::new(vault, false),
                AccountMeta::new(meta(&yes), false),
                AccountMeta::new(meta(&no), false),
                AccountMeta::new_readonly(MPL, false),
                AccountMeta::new_readonly(SYSTEM, false),
                AccountMeta::new_readonly(TOKEN, false),
                AccountMeta::new_readonly(RENT, false),
            ],
            data,
        };
        let creator_ata = self.fund_ata(&c.pubkey(), seed);
        let mut data = disc("deposit_liquidity");
        data.extend_from_slice(&seed.to_le_bytes());
        let deposit = Instruction {
            program_id: PM,
            accounts: vec![
                AccountMeta::new(c.pubkey(), true),
                AccountMeta::new(market, false),
                AccountMeta::new_readonly(self.mint, false),
                AccountMeta::new(vault, false),
                AccountMeta::new(creator_ata, false),
                AccountMeta::new(pda(&[b"lp", market.as_ref(), c.pubkey().as_ref()], &PM), false),
                AccountMeta::new_readonly(SYSTEM, false),
                AccountMeta::new_readonly(TOKEN, false),
            ],
            data,
        };
        (Pm { market, yes, no, vault }, init, deposit)
    }

    fn resolve(&mut self, yes_wins: bool) {
        let m = self.pm.market;
        self.resolve_market(&m, yes_wins);
    }

    fn resolve_market(&mut self, market: &Pubkey, yes_wins: bool) {
        let c = self.creator.insecure_clone();
        let mut data = disc("resolve_market");
        data.push(if yes_wins { 0 } else { 1 });
        let ixn = Instruction {
            program_id: PM,
            accounts: vec![AccountMeta::new_readonly(c.pubkey(), true), AccountMeta::new(*market, false)],
            data,
        };
        self.send(&[ixn], &[&c]).unwrap();
    }

    fn fund_ata(&mut self, owner: &Pubkey, amount: u64) -> Pubkey {
        let a = self.admin.insecure_clone();
        let addr = ata(owner, &self.mint);
        if self.svm.get_account(&addr).is_none() {
            CreateAssociatedTokenAccount::new(&mut self.svm, &a, &self.mint).owner(owner).send().unwrap();
        }
        if amount > 0 {
            MintTo::new(&mut self.svm, &a, &self.mint, &addr, amount).send().unwrap();
        }
        addr
    }

    fn user(&mut self, usdc: u64) -> User {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), 10_000_000_000).unwrap();
        let ata = self.fund_ata(&kp.pubkey(), usdc);
        User { kp, ata }
    }

    fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> Result<u64, String> {
        self.svm.expire_blockhash();
        let tx = Transaction::new(signers, Message::new(ixs, Some(&signers[0].pubkey())), self.svm.latest_blockhash());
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

    fn set_price(&mut self, price_e8: u64) {
        let a = self.admin.insecure_clone();
        let ixn = Instruction {
            program_id: desk_perp_sim::ID,
            accounts: sim_acc::AdminMarket { admin: a.pubkey(), config: self.sim_config, market: self.sim_market }.to_account_metas(None),
            data: sim_ix::SetPriceOverride { price_e8 }.data(),
        };
        self.send(&[ixn], &[&a]).unwrap();
    }

    fn balance(&self, a: &Pubkey) -> u64 {
        get_spl_account::<TokenAccount>(&self.svm, a).unwrap().amount
    }

    fn trade(&self, t: &Trade) -> EventTrade {
        let d = self.svm.get_account(&t.pda).expect("trade account").data;
        EventTrade::try_deserialize(&mut d.as_slice()).unwrap()
    }

    fn addrs(&self, u: &User, nonce: u64) -> Trade {
        let user = u.kp.pubkey();
        Trade {
            pda: pda(&[b"trade", user.as_ref(), &moment(), &nonce.to_le_bytes()], &desk_router::ID),
            position: pda(&[b"position", user.as_ref(), &nonce.to_le_bytes()], &desk_perp_sim::ID),
        }
    }

    fn open(&mut self, u: &User, nonce: u64, side: Side, margin: u64, premium: u64, max_loss: u64, min_yes_out: u64) -> Result<Trade, String> {
        let ixn = self.open_ix(u, nonce, side, margin, 50_000, premium, max_loss, min_yes_out, &Pm { ..self.pm }, NOW + WINDOW);
        let t = self.addrs(u, nonce);
        let cu = self.send(&[cu_limit(1_400_000), ixn], &[&u.kp])?;
        println!("open_event_trade: {cu} CU");
        Ok(t)
    }

    #[allow(clippy::too_many_arguments)]
    fn open_ix(&self, u: &User, nonce: u64, side: Side, margin: u64, leverage_bps: u32, premium: u64, max_loss: u64, min_yes_out: u64, pm: &Pm, window_close: i64) -> Instruction {
        let t = self.addrs(u, nonce);
        let user = u.kp.pubkey();
        Instruction {
            program_id: desk_router::ID,
            accounts: acc::OpenEventTrade {
                user,
                config: self.config,
                trade: t.pda,
                user_usdc: u.ata,
                mint: self.mint,
                sim_program: desk_perp_sim::ID,
                sim_config: self.sim_config,
                sim_market: self.sim_market,
                sim_position: t.position,
                sim_vault: self.sim_vault,
                oracle: None,
                pm_program: PM,
                pm_market: pm.market,
                yes_mint: pm.yes,
                no_mint: pm.no,
                pm_vault: pm.vault,
                escrow_usdc: ata(&t.pda, &self.mint),
                escrow_yes: ata(&t.pda, &pm.yes),
                escrow_no: ata(&t.pda, &pm.no),
                dao_usdc: ata(&DAO, &self.mint),
                creator_usdc: ata(&self.creator.pubkey(), &self.mint),
                token_program: TOKEN,
                associated_token_program: ATA,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: ix::OpenEventTrade {
                args: OpenArgs { nonce, moment_id: moment(), side, margin, leverage_bps, premium, min_yes_out, max_loss, window_close },
            }
            .data(),
        }
    }

    fn close_ix(&self, caller: &Pubkey, u: &User, t: &Trade, data: Vec<u8>) -> Instruction {
        Instruction {
            program_id: desk_router::ID,
            accounts: acc::ClosePerp {
                caller: *caller,
                config: self.config,
                trade: t.pda,
                user: u.kp.pubkey(),
                user_usdc: u.ata,
                mint: self.mint,
                sim_program: desk_perp_sim::ID,
                sim_config: self.sim_config,
                sim_market: self.sim_market,
                sim_position: t.position,
                sim_vault: self.sim_vault,
                oracle: None,
                token_program: TOKEN,
            }
            .to_account_metas(None),
            data,
        }
    }

    fn close(&mut self, caller: &Keypair, u: &User, t: &Trade) -> Result<u64, String> {
        let i = self.close_ix(&caller.pubkey(), u, t, ix::CloseEventTrade {}.data());
        self.send(&[i], &[caller])
    }
    fn force_close(&mut self, caller: &Keypair, u: &User, t: &Trade) -> Result<u64, String> {
        let i = self.close_ix(&caller.pubkey(), u, t, ix::ForceClose {}.data());
        self.send(&[i], &[caller])
    }
    fn liquidate(&mut self, caller: &Keypair, u: &User, t: &Trade) -> Result<u64, String> {
        let i = self.close_ix(&caller.pubkey(), u, t, ix::LiquidateEventTrade {}.data());
        self.send(&[i], &[caller])
    }

    fn claim(&mut self, caller: &Keypair, u: &User, t: &Trade) -> Result<u64, String> {
        let ixn = Instruction {
            program_id: desk_router::ID,
            accounts: acc::ClaimProtection {
                caller: caller.pubkey(),
                config: self.config,
                trade: t.pda,
                user: u.kp.pubkey(),
                user_usdc: u.ata,
                mint: self.mint,
                pm_program: PM,
                pm_market: self.pm.market,
                yes_mint: self.pm.yes,
                no_mint: self.pm.no,
                pm_vault: self.pm.vault,
                escrow_usdc: ata(&t.pda, &self.mint),
                escrow_yes: ata(&t.pda, &self.pm.yes),
                escrow_no: ata(&t.pda, &self.pm.no),
                token_program: TOKEN,
            }
            .to_account_metas(None),
            data: ix::ClaimProtection {}.data(),
        };
        let cu = self.send(&[cu_limit(1_400_000), ixn], &[caller])?;
        println!("claim_protection: {cu} CU");
        Ok(cu)
    }

    fn stranger(&mut self) -> Keypair {
        let k = Keypair::new();
        self.svm.airdrop(&k.pubkey(), 1_000_000_000).unwrap();
        k
    }
}

fn assert_err(r: Result<impl std::fmt::Debug, String>, needle: &str) {
    match r {
        Ok(v) => panic!("expected failure containing {needle:?}, got Ok({v:?})"),
        Err(e) => assert!(e.contains(needle), "expected {needle:?} in:\n{e}"),
    }
}

/// Full loop: open, keeper close after a gap down, YES resolves, anyone claims for the user.
#[test]
fn full_loop_gap_down_protection_pays() {
    let mut e = Env::new();
    let u = e.user(1_000 * USDC);
    let start = e.balance(&u.ata);
    let (margin, premium, max_loss) = (40 * USDC, 10 * USDC, 51 * USDC);

    let t = e.open(&u, 1, Side::Up, margin, premium, max_loss, 1).unwrap();
    let tr = e.trade(&t);
    let notional = margin * 5;
    let open_fee = (notional * FEE_BPS as u64).div_ceil(10_000);
    assert_eq!(tr.debit, margin + open_fee + premium);
    assert_eq!(start - e.balance(&u.ata), tr.debit);
    assert!(tr.debit <= max_loss);
    assert!(tr.yes_amount > premium, "YES at ~15c should buy more tokens than USDC spent");
    assert_eq!(tr.state, TradeState::Open);
    assert_eq!(e.balance(&ata(&t.pda, &e.pm.yes)), tr.yes_amount);

    // Only the user, or the keeper after window close, can close.
    let s = e.stranger();
    assert_err(e.close(&s, &u, &t), "NotKeeperOrUser");
    let k = e.keeper.insecure_clone();
    assert_err(e.close(&k, &u, &t), "NotKeeperOrUser");
    // And nobody can go around the router on the sim.
    let direct = Instruction {
        program_id: desk_perp_sim::ID,
        accounts: sim_acc::Settle {
            signer: s.pubkey(),
            config: e.sim_config,
            market: e.sim_market,
            position: t.position,
            owner: u.kp.pubkey(),
            owner_token: u.ata,
            vault: e.sim_vault,
            mint: e.mint,
            oracle: None,
            token_program: TOKEN,
        }
        .to_account_metas(None),
        data: sim_ix::Close {}.data(),
    };
    assert_err(e.send(&[direct], &[&s]), "NotOwnerOrDelegate");

    // Gap down 10% at window close: 5x UP loses 50% of margin.
    e.set_time(NOW + WINDOW);
    e.set_price(PX * 90 / 100);
    let before = e.balance(&u.ata);
    e.close(&k, &u, &t).unwrap();
    let perp_payout = e.balance(&u.ata) - before;
    let close_fee = open_fee;
    assert_eq!(perp_payout, margin - margin / 2 - close_fee);
    assert_eq!(e.trade(&t).state, TradeState::PerpClosed);
    assert_err(e.close(&k, &u, &t), "PerpAlreadyClosed");

    // Claim before resolution fails; after YES, a stranger claims and the user gets paid.
    assert_err(e.claim(&s, &u, &t), "NotResolved");
    e.set_time(NOW + PM_END + 1);
    e.resolve(true);
    let before = e.balance(&u.ata);
    let lamports_before = e.svm.get_account(&u.kp.pubkey()).unwrap().lamports;
    e.claim(&s, &u, &t).unwrap();
    let tr = e.trade(&t);
    assert_eq!(e.balance(&u.ata) - before, tr.protection_payout);
    assert_eq!(tr.protection_payout, tr.yes_amount, "each YES pays $1");
    assert!(e.svm.get_account(&ata(&t.pda, &e.mint)).is_none(), "escrows closed");
    assert!(e.svm.get_account(&u.kp.pubkey()).unwrap().lamports > lamports_before, "escrow rent refunded");
    assert_eq!(tr.state, TradeState::Settled);
    // Escrows are gone, so a second claim fails at account validation (3012).
    assert_err(e.claim(&s, &u, &t), "Custom(3012)");

    // The invariant.
    let returned = tr.perp_payout + tr.protection_payout;
    assert_eq!(e.balance(&u.ata), start - tr.debit + returned);
    assert!(tr.debit - returned.min(tr.debit) <= max_loss);
}

/// If the pm-AMM leg fails, nothing happens: no position, no trade, no debit.
#[test]
fn open_is_atomic() {
    let mut e = Env::new();
    let u = e.user(1_000 * USDC);
    let start = e.balance(&u.ata);
    assert_err(e.open(&u, 1, Side::Up, 40 * USDC, 10 * USDC, 51 * USDC, u64::MAX), "custom program error");
    let t = e.addrs(&u, 1);
    assert_eq!(e.balance(&u.ata), start);
    assert!(e.svm.get_account(&t.position).is_none());
    assert!(e.svm.get_account(&t.pda).is_none());
    // The same nonce still works afterwards.
    e.open(&u, 1, Side::Up, 40 * USDC, 10 * USDC, 51 * USDC, 1).unwrap();
}

#[test]
fn caps_are_enforced() {
    let mut e = Env::new();
    let u = e.user(1_000 * USDC);
    // Above the per-trade cap.
    assert_err(e.open(&u, 1, Side::Up, 200 * USDC, 60 * USDC, CAP + 1, 1), "MaxLossCap");
    // margin + premium fits ($50.00), but the $0.10 open fee pushes the debit over max_loss.
    assert_err(e.open(&u, 2, Side::Up, 40 * USDC, 10 * USDC, 50 * USDC + 100_000 - 1, 1), "MaxLossExceeded");
    // margin + premium alone over max_loss.
    assert_err(e.open(&u, 3, Side::Up, 42 * USDC, 10 * USDC, 51 * USDC, 1), "MaxLossExceeded");
    // Paused blocks new trades only.
    let a = e.admin.insecure_clone();
    let upd = |paused| Instruction {
        program_id: desk_router::ID,
        accounts: acc::UpdateConfig { admin: a.pubkey(), config: e.config }.to_account_metas(None),
        data: ix::UpdateConfig { args: e.config_args(paused) }.data(),
    };
    let (p, r) = (upd(true), upd(false));
    e.send(&[p], &[&a]).unwrap();
    assert_err(e.open(&u, 4, Side::Up, 40 * USDC, 10 * USDC, 51 * USDC, 1), "Paused");
    e.send(&[r], &[&a]).unwrap();
    e.open(&u, 4, Side::Up, 40 * USDC, 10 * USDC, 51 * USDC, 1).unwrap();
    // A stranger can't change config.
    let s = e.stranger();
    let bad = Instruction {
        program_id: desk_router::ID,
        accounts: acc::UpdateConfig { admin: s.pubkey(), config: e.config }.to_account_metas(None),
        data: ix::UpdateConfig { args: e.config_args(true) }.data(),
    };
    assert_err(e.send(&[bad], &[&s]), "NotAdmin");
}

/// Keeper down: anyone can close after window_close + grace. NO resolution pays nothing.
#[test]
fn force_close_after_grace_and_no_resolution() {
    let mut e = Env::new();
    let u = e.user(1_000 * USDC);
    let start = e.balance(&u.ata);
    let t = e.open(&u, 9, Side::Down, 40 * USDC, 10 * USDC, 51 * USDC, 1).unwrap();
    let s = e.stranger();

    e.set_time(NOW + WINDOW + GRACE as i64 - 1);
    assert_err(e.force_close(&s, &u, &t), "GraceNotOver");
    e.set_time(NOW + WINDOW + GRACE as i64);
    e.set_price(PX * 102 / 100); // DOWN loses 10% of margin
    e.force_close(&s, &u, &t).unwrap();

    e.set_time(NOW + PM_END + 1);
    e.resolve(false);
    e.claim(&s, &u, &t).unwrap();
    let tr = e.trade(&t);
    assert_eq!(tr.state, TradeState::Settled);
    assert_eq!(tr.protection_payout, 0);
    assert!(e.svm.get_account(&ata(&t.pda, &e.pm.yes)).is_none(), "YES burned and escrow closed");
    let loss = start - e.balance(&u.ata);
    assert_eq!(loss, tr.debit - tr.perp_payout);
    assert!(loss <= tr.max_loss);
}

/// A gap through the liquidation price: anyone liquidates via the router; the loss is
/// still capped and protection pays.
#[test]
fn liquidation_is_capped() {
    let mut e = Env::new();
    let u = e.user(1_000 * USDC);
    let start = e.balance(&u.ata);
    let t = e.open(&u, 3, Side::Up, 40 * USDC, 10 * USDC, 51 * USDC, 1).unwrap();
    let s = e.stranger();
    assert_err(e.liquidate(&s, &u, &t), "NotLiquidatable");
    e.set_price(PX * 50 / 100); // -50% at 5x: equity deep below zero
    e.liquidate(&s, &u, &t).unwrap();
    let tr = e.trade(&t);
    assert_eq!(tr.perp_payout, 0);
    assert_eq!(tr.state, TradeState::PerpClosed);

    e.set_time(NOW + PM_END + 1);
    e.resolve(true);
    e.claim(&s, &u, &t).unwrap();
    let tr = e.trade(&t);
    let net = start as i128 - e.balance(&u.ata) as i128;
    assert!(net <= tr.max_loss as i128);
    assert!(net < tr.debit as i128, "protection paid back part of the loss");
}

/// A third party liquidates on the sim directly; the router records it as unknown.
#[test]
fn external_liquidation_is_synced() {
    let mut e = Env::new();
    let u = e.user(1_000 * USDC);
    let t = e.open(&u, 4, Side::Up, 40 * USDC, 10 * USDC, 51 * USDC, 1).unwrap();
    let s = e.stranger();
    let sync = Instruction {
        program_id: desk_router::ID,
        accounts: acc::SyncClosed { trade: t.pda, sim_position: t.position }.to_account_metas(None),
        data: ix::SyncClosedPosition {}.data(),
    };
    assert_err(e.send(&[sync.clone()], &[&s]), "PositionStillOpen");
    e.set_price(PX * 50 / 100);
    let liq = Instruction {
        program_id: desk_perp_sim::ID,
        accounts: sim_acc::Settle {
            signer: s.pubkey(),
            config: e.sim_config,
            market: e.sim_market,
            position: t.position,
            owner: u.kp.pubkey(),
            owner_token: u.ata,
            vault: e.sim_vault,
            mint: e.mint,
            oracle: None,
            token_program: TOKEN,
        }
        .to_account_metas(None),
        data: sim_ix::Liquidate {}.data(),
    };
    e.send(&[liq], &[&s]).unwrap();
    e.send(&[sync], &[&s]).unwrap();
    let tr = e.trade(&t);
    assert_eq!(tr.state, TradeState::PerpClosed);
    assert!(!tr.perp_payout_known);
}

/// A pm-AMM market from someone other than our creator is refused.
#[test]
fn foreign_protection_market_is_refused() {
    let mut e = Env::new();
    let u = e.user(1_000 * USDC);
    let real_creator = e.creator.insecure_clone();
    let other = Keypair::new();
    e.svm.airdrop(&other.pubkey(), 10_000_000_000).unwrap();
    e.creator = other;
    e.pm = e.create_pm_market(99, 500 * USDC);
    let c = e.creator.pubkey();
    e.fund_ata(&c, 0);
    e.creator = real_creator;
    assert_err(e.open(&u, 1, Side::Up, 40 * USDC, 10 * USDC, 51 * USDC, 1), "BadProtectionMarket");
}

// ======================================================================= v2: hours (V2.1)

const HOUR_START: i64 = NOW;
const HOUR_END: i64 = NOW + 3_600;
const HOURLY_CUTOFF: u32 = 180;
const REFUND_CUTOFF: u32 = 600;
const CLOSE_LEAD: u32 = 120;
const MAX_HOUR: u64 = 250 * USDC;

struct Hour {
    book: Pubkey,
    updown: Pm,
}

#[derive(Debug)]
struct HourPos {
    pda: Pubkey,
}

impl Env {
    fn set_hour_config(&mut self, a: HourConfigArgs) -> Result<u64, String> {
        let admin = self.admin.insecure_clone();
        let ixn = Instruction {
            program_id: desk_router::ID,
            accounts: acc::SetHourConfig {
                admin: admin.pubkey(),
                config: self.config,
                hour_config: pda(&[b"hour_config"], &desk_router::ID),
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: ix::SetHourConfig { args: a }.data(),
        };
        self.send(&[ixn], &[&admin])
    }

    fn hours(&mut self) {
        self.set_hour_config(HourConfigArgs {
            hourly_cutoff_s: HOURLY_CUTOFF,
            refund_cutoff_s: REFUND_CUTOFF,
            refund_close_lead_s: CLOSE_LEAD,
            max_hour_amount: MAX_HOUR,
        })
        .unwrap();
    }

    fn book_addr(symbol: &str, start: i64) -> Pubkey {
        pda(&[b"hour", &sym(symbol), &start.to_le_bytes()], &desk_router::ID)
    }

    fn init_book_ix(&self, signer: &Pubkey, start: i64, end: i64, updown: &Pubkey) -> Instruction {
        Instruction {
            program_id: desk_router::ID,
            accounts: acc::InitHourBook {
                market_creator: *signer,
                config: self.config,
                hour_book: Self::book_addr("NVDA", start),
                sim_market: self.sim_market,
                updown_market: *updown,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: ix::InitHourBook { args: InitHourBookArgs { symbol: sym("NVDA"), hour_start: start, end_ts: end, session_flags: 0 } }.data(),
        }
    }

    /// An NVDA hour [HOUR_START, HOUR_END) with a 50/50 Up/Down market seeded with $1,000.
    fn hour(&mut self, market_id: u64) -> Hour {
        let updown = self.create_pm_market_at(market_id, 1_000 * USDC, HOUR_END, 5_000);
        let c = self.creator.insecure_clone();
        let i = self.init_book_ix(&c.pubkey(), HOUR_START, HOUR_END, &updown.market);
        self.send(&[i], &[&c]).unwrap();
        Hour { book: Self::book_addr("NVDA", HOUR_START), updown }
    }

    fn set_touch(&mut self, h: &Hour, dir: TouchDir, market: &Pubkey, level_e8: u64) -> Result<u64, String> {
        let c = self.creator.insecure_clone();
        let ixn = Instruction {
            program_id: desk_router::ID,
            accounts: acc::SetTouchMarket { market_creator: c.pubkey(), config: self.config, hour_book: h.book, touch_market: *market }
                .to_account_metas(None),
            data: ix::SetTouchMarket { dir, level_e8 }.data(),
        };
        self.send(&[ixn], &[&c])
    }

    fn book(&self, h: &Hour) -> HourBook {
        HourBook::try_deserialize(&mut self.svm.get_account(&h.book).unwrap().data.as_slice()).unwrap()
    }

    fn hpos_addr(&self, u: &User, h: &Hour, nonce: u64) -> Pubkey {
        pda(&[b"hpos", u.kp.pubkey().as_ref(), h.book.as_ref(), &nonce.to_le_bytes()], &desk_router::ID)
    }

    fn take(&mut self, u: &User, h: &Hour, nonce: u64, side: Side, amount: u64, min_out: u64) -> Result<HourPos, String> {
        let p = self.hpos_addr(u, h, nonce);
        let m = h.updown;
        let ixn = Instruction {
            program_id: desk_router::ID,
            accounts: acc::TakeHour {
                user: u.kp.pubkey(),
                config: self.config,
                hour_config: pda(&[b"hour_config"], &desk_router::ID),
                hour_book: h.book,
                position: p,
                user_usdc: u.ata,
                mint: self.mint,
                pm_program: PM,
                pm_market: m.market,
                yes_mint: m.yes,
                no_mint: m.no,
                pm_vault: m.vault,
                escrow_usdc: ata(&p, &self.mint),
                escrow_yes: ata(&p, &m.yes),
                escrow_no: ata(&p, &m.no),
                dao_usdc: ata(&DAO, &self.mint),
                creator_usdc: ata(&self.creator.pubkey(), &self.mint),
                token_program: TOKEN,
                associated_token_program: ATA,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: ix::TakeHour { args: TakeHourArgs { nonce, side, amount, min_out } }.data(),
        };
        let cu = self.send(&[cu_limit(1_400_000), ixn], &[&u.kp])?;
        println!("take_hour: {cu} CU");
        Ok(HourPos { pda: p })
    }

    fn hpos(&self, p: &HourPos) -> HourPosition {
        HourPosition::try_deserialize(&mut self.svm.get_account(&p.pda).unwrap().data.as_slice()).unwrap()
    }

    fn claim_hour(&mut self, caller: &Keypair, u: &User, h: &Hour, p: &HourPos) -> Result<u64, String> {
        let m = h.updown;
        let ixn = Instruction {
            program_id: desk_router::ID,
            accounts: acc::ClaimHour {
                caller: caller.pubkey(),
                config: self.config,
                hour_book: h.book,
                position: p.pda,
                user: u.kp.pubkey(),
                user_usdc: u.ata,
                mint: self.mint,
                pm_program: PM,
                pm_market: m.market,
                yes_mint: m.yes,
                no_mint: m.no,
                pm_vault: m.vault,
                escrow_usdc: ata(&p.pda, &self.mint),
                escrow_yes: ata(&p.pda, &m.yes),
                escrow_no: ata(&p.pda, &m.no),
                token_program: TOKEN,
            }
            .to_account_metas(None),
            data: ix::ClaimHour {}.data(),
        };
        let cu = self.send(&[cu_limit(1_400_000), ixn], &[caller])?;
        println!("claim_hour: {cu} CU");
        Ok(cu)
    }

    fn register_ix(&self, u: &User, h: &Hour, t: &Trade) -> Instruction {
        Instruction {
            program_id: desk_router::ID,
            accounts: acc::RegisterRefundedTrade {
                user: u.kp.pubkey(),
                hour_config: pda(&[b"hour_config"], &desk_router::ID),
                hour_book: h.book,
                trade: t.pda,
                sim_market: self.sim_market,
                sim_position: t.position,
                link: pda(&[b"refund", t.pda.as_ref()], &desk_router::ID),
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: ix::RegisterRefundedTrade {}.data(),
        }
    }

    /// open_event_trade + register_refunded_trade in one transaction (what /refunded/build sends).
    #[allow(clippy::too_many_arguments)]
    fn open_refunded(&mut self, u: &User, h: &Hour, touch: &Pm, nonce: u64, side: Side, margin: u64, leverage_bps: u32, window_close: i64) -> Result<Trade, String> {
        let open = self.open_ix(u, nonce, side, margin, leverage_bps, USDC, margin + 2 * USDC + margin * leverage_bps as u64 / 10_000 / 1_000, 0, touch, window_close);
        let t = self.addrs(u, nonce);
        let reg = self.register_ix(u, h, &t);
        let cu = self.send(&[cu_limit(1_400_000), open, reg], &[&u.kp])?;
        println!("open + register_refunded_trade: {cu} CU");
        Ok(t)
    }
}

/// Take/claim roundtrip: Up and Down positions, debit == amount, the winner gets exactly
/// tokens × $1, the loser gets 0, escrows close, a second claim fails.
#[test]
fn hourly_take_and_claim_roundtrip() {
    let mut e = Env::new();
    e.hours();
    let h = e.hour(100);
    let b = e.book(&h);
    assert_eq!((b.open_e8, b.end_ts, b.updown_market), (PX, HOUR_END, h.updown.market));

    let up = e.user(100 * USDC);
    let down = e.user(100 * USDC);
    let pu = e.take(&up, &h, 1, Side::Up, 20 * USDC, 1).unwrap();
    let pd = e.take(&down, &h, 1, Side::Down, 10 * USDC, 1).unwrap();
    let (su, sd) = (e.hpos(&pu), e.hpos(&pd));
    assert_eq!((su.debit, sd.debit), (20 * USDC, 10 * USDC), "I1: debit == amount");
    assert_eq!(e.balance(&up.ata), 80 * USDC);
    assert!(su.tokens > 20 * USDC && sd.tokens > 10 * USDC, "50/50 market pays more than the stake");

    // Up wins.
    e.set_time(HOUR_END + 5);
    e.resolve_market(&h.updown.market, true);
    let anyone = e.stranger();
    e.claim_hour(&anyone, &up, &h, &pu).unwrap();
    e.claim_hour(&anyone, &down, &h, &pd).unwrap();
    let (su, sd) = (e.hpos(&pu), e.hpos(&pd));
    assert_eq!(su.payout, su.tokens, "winner gets tokens × $1");
    assert_eq!(e.balance(&up.ata), 80 * USDC + su.tokens);
    assert_eq!((sd.payout, e.balance(&down.ata)), (0, 90 * USDC));
    assert_eq!((su.state, sd.state), (HourPositionState::Paid, HourPositionState::Paid));
    for p in [&pu, &pd] {
        for m in [&e.mint, &h.updown.yes, &h.updown.no] {
            assert!(e.svm.get_account(&ata(&p.pda, m)).is_none_or(|a| a.lamports == 0), "escrow closed");
        }
    }
    // A second claim is refused (the escrows are already closed, so Anchor rejects it first).
    assert!(e.claim_hour(&anyone, &up, &h, &pu).is_err());
}

#[test]
fn hourly_down_wins_pays_no_holder() {
    let mut e = Env::new();
    e.hours();
    let h = e.hour(101);
    let down = e.user(100 * USDC);
    let p = e.take(&down, &h, 7, Side::Down, 50 * USDC, 1).unwrap();
    e.set_time(HOUR_END + 5);
    e.resolve_market(&h.updown.market, false);
    let anyone = e.stranger();
    e.claim_hour(&anyone, &down, &h, &p).unwrap();
    let s = e.hpos(&p);
    assert_eq!(s.payout, s.tokens);
    assert_eq!(e.balance(&down.ata), 50 * USDC + s.tokens);
}

#[test]
fn hourly_cutoff_cap_and_resolution_guards() {
    let mut e = Env::new();
    e.hours();
    let h = e.hour(102);
    let u = e.user(1_000 * USDC);
    assert_err(e.take(&u, &h, 1, Side::Up, MAX_HOUR + 1, 1), "HourAmountCap");
    assert_err(e.take(&u, &h, 1, Side::Up, 0, 0), "HourAmountCap");
    e.set_time(HOUR_END - HOURLY_CUTOFF as i64 - 1);
    let p = e.take(&u, &h, 1, Side::Up, 5 * USDC, 1).unwrap();
    e.set_time(HOUR_END - HOURLY_CUTOFF as i64);
    assert_err(e.take(&u, &h, 2, Side::Up, 5 * USDC, 1), "HourCutoff");
    // Not claimable before resolution.
    let anyone = e.stranger();
    assert_err(e.claim_hour(&anyone, &u, &h, &p), "NotResolved");
    // Slippage guard is pm-AMM's min_output.
    e.set_time(HOUR_START + 60);
    assert!(e.take(&u, &h, 3, Side::Up, 5 * USDC, 1_000 * USDC).is_err());
}

#[test]
fn hour_book_guards() {
    let mut e = Env::new();
    e.hours();
    let ok = e.create_pm_market_at(110, 1_000 * USDC, HOUR_END, 5_000);
    let short = e.create_pm_market_at(111, 1_000 * USDC, HOUR_START + 200 + 300, 5_000);
    let stranger = e.stranger();
    let i = e.init_book_ix(&stranger.pubkey(), HOUR_START, HOUR_END, &ok.market);
    assert_err(e.send(&[i], &[&stranger]), "NotMarketCreator");
    let c = e.creator.insecure_clone();
    // Hour shorter than its market / mismatched end.
    let i = e.init_book_ix(&c.pubkey(), HOUR_START, HOUR_END - 60, &ok.market);
    assert_err(e.send(&[i], &[&c]), "BadHour");
    // Longer than the 24 h maximum.
    let i = e.init_book_ix(&c.pubkey(), HOUR_END - 86_401, HOUR_END, &ok.market);
    assert_err(e.send(&[i], &[&c]), "BadHour");
    // Created too early.
    let i = e.init_book_ix(&c.pubkey(), NOW + 500, NOW + 500 + 300, &short.market);
    assert_err(e.send(&[i], &[&c]), "BadHour");
    let i = e.init_book_ix(&c.pubkey(), HOUR_START, HOUR_END, &ok.market);
    e.send(&[i], &[&c]).unwrap();
    let h = Hour { book: Env::book_addr("NVDA", HOUR_START), updown: ok };

    // Touch markets: ours, same end, levels on the right side, once per direction.
    let touch = e.create_pm_market_at(112, 300 * USDC, HOUR_END, 1_000);
    let wrong_end = e.create_pm_market_at(113, 300 * USDC, HOUR_END + 60, 1_000);
    assert_err(e.set_touch(&h, TouchDir::Down, &wrong_end.market, 95 * 100_000_000), "BadHour");
    assert_err(e.set_touch(&h, TouchDir::Down, &h.updown.market, 95 * 100_000_000), "BadProtectionMarket");
    assert_err(e.set_touch(&h, TouchDir::Down, &touch.market, PX), "BadLevel");
    assert_err(e.set_touch(&h, TouchDir::Up, &touch.market, PX - 1), "BadLevel");
    e.set_touch(&h, TouchDir::Down, &touch.market, 95 * 100_000_000).unwrap();
    let touch2 = e.create_pm_market_at(114, 300 * USDC, HOUR_END, 1_000);
    assert_err(e.set_touch(&h, TouchDir::Down, &touch2.market, 96 * 100_000_000), "TouchAlreadySet");
    assert_err(e.set_touch(&h, TouchDir::Up, &touch.market, 105 * 100_000_000), "BadProtectionMarket");
    e.set_touch(&h, TouchDir::Up, &touch2.market, 105 * 100_000_000).unwrap();
}

/// 5x, mm 2.5%: liquidation ≈ 17.5% from entry. A level inside that is accepted; one beyond
/// it (where a liquidation could happen without a touch) is refused and the open reverts.
#[test]
fn refunded_trade_level_check() {
    let mut e = Env::new();
    e.hours();
    let h = e.hour(120);
    let down_touch = e.create_pm_market_at(121, 300 * USDC, HOUR_END, 1_000);
    let up_touch = e.create_pm_market_at(122, 300 * USDC, HOUR_END, 1_000);
    e.set_touch(&h, TouchDir::Down, &down_touch.market, 85 * 100_000_000).unwrap();
    e.set_touch(&h, TouchDir::Up, &up_touch.market, 115 * 100_000_000).unwrap();
    let u = e.user(500 * USDC);
    let close_by = HOUR_END - CLOSE_LEAD as i64;

    // 10x: liquidation ≈ 7.5% away, inside the 15% level → refused, nothing opened.
    let before = e.balance(&u.ata);
    assert_err(e.open_refunded(&u, &h, &down_touch, 1, Side::Up, 10 * USDC, 100_000, close_by), "LiquidationInsideLevel");
    assert_eq!(e.balance(&u.ata), before, "open reverted");
    // Wrong touch market for the side.
    assert_err(e.open_refunded(&u, &h, &up_touch, 2, Side::Up, 10 * USDC, 50_000, close_by), "NotTouchMarket");
    // Window must end before the touch window does.
    assert_err(e.open_refunded(&u, &h, &down_touch, 3, Side::Up, 10 * USDC, 50_000, close_by + 1), "RefundWindow");

    // 5x long and short pass.
    let t = e.open_refunded(&u, &h, &down_touch, 4, Side::Up, 10 * USDC, 50_000, close_by).unwrap();
    let link: RefundLink = RefundLink::try_deserialize(&mut e.svm.get_account(&pda(&[b"refund", t.pda.as_ref()], &desk_router::ID)).unwrap().data.as_slice()).unwrap();
    assert_eq!((link.trade, link.hour_book, link.level_e8), (t.pda, h.book, 85 * 100_000_000));
    assert!(link.liq_price_e8 <= link.level_e8, "liq {} beyond level {}", link.liq_price_e8, link.level_e8);
    let s = e.open_refunded(&u, &h, &up_touch, 5, Side::Down, 10 * USDC, 50_000, close_by).unwrap();
    let _ = s;

    // Registering separately, after the open's slot, is refused.
    let t6 = e.addrs(&u, 6);
    let open = e.open_ix(&u, 6, Side::Up, 10 * USDC, 50_000, USDC, 20 * USDC, 0, &down_touch, close_by);
    e.send(&[cu_limit(1_400_000), open], &[&u.kp]).unwrap();
    e.set_time(NOW + 1);
    let reg = e.register_ix(&u, &h, &t6);
    assert_err(e.send(&[reg], &[&u.kp]), "NotJustOpened");

    // Refund cutoff.
    e.set_time(HOUR_END - REFUND_CUTOFF as i64);
    assert_err(e.open_refunded(&u, &h, &down_touch, 7, Side::Up, 10 * USDC, 50_000, close_by), "HourCutoff");
}

/// PRD V8: a refund-only window has no Up/Down market (system program passed as "none"),
/// can run 4 h, and takes refunded trades; Hourly takes against it are refused.
#[test]
fn refund_only_window() {
    let mut e = Env::new();
    e.hours();
    let end = HOUR_START + 4 * 3_600;
    let c = e.creator.insecure_clone();
    let i = e.init_book_ix(&c.pubkey(), HOUR_START, end, &SYSTEM);
    e.send(&[i], &[&c]).unwrap();
    let book = Env::book_addr("NVDA", HOUR_START);
    let b: HourBook = HourBook::try_deserialize(&mut e.svm.get_account(&book).unwrap().data.as_slice()).unwrap();
    assert_eq!(b.updown_market, Pubkey::default());
    assert_eq!(b.end_ts, end);

    let down_touch = e.create_pm_market_at(130, 300 * USDC, end, 1_000);
    let h = Hour { book, updown: down_touch };
    e.set_touch(&h, TouchDir::Down, &down_touch.market, 85 * 100_000_000).unwrap();
    let u = e.user(500 * USDC);
    let close_by = end - CLOSE_LEAD as i64;
    let t = e.open_refunded(&u, &h, &down_touch, 1, Side::Up, 10 * USDC, 50_000, close_by).unwrap();
    let link: RefundLink = RefundLink::try_deserialize(&mut e.svm.get_account(&pda(&[b"refund", t.pda.as_ref()], &desk_router::ID)).unwrap().data.as_slice()).unwrap();
    assert_eq!((link.hour_book, link.level_e8), (book, 85 * 100_000_000));

    // No Up/Down market: an Hourly take against this window fails.
    let none = Hour { book, updown: Pm { market: SYSTEM, yes: SYSTEM, no: SYSTEM, vault: SYSTEM } };
    assert!(e.take(&u, &none, 2, Side::Up, 5 * USDC, 1).is_err());
}

// ------------------------------------------------------------------ v4: cover for open positions

impl Env {
    /// A plain sim position opened outside the router (the "position from anywhere" case).
    fn open_plain(&mut self, u: &User, nonce: u64, side: Side, margin: u64, leverage_bps: u32) -> Pubkey {
        let user = u.kp.pubkey();
        let position = pda(&[b"position", user.as_ref(), &nonce.to_le_bytes()], &desk_perp_sim::ID);
        let ixn = Instruction {
            program_id: desk_perp_sim::ID,
            accounts: sim_acc::OpenIsolated {
                payer: user,
                owner: user,
                config: self.sim_config,
                market: self.sim_market,
                position,
                owner_token: u.ata,
                vault: self.sim_vault,
                mint: self.mint,
                oracle: None,
                token_program: TOKEN,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: sim_ix::OpenIsolated { nonce, side, margin, leverage_bps, delegate: Pubkey::default() }.data(),
        };
        self.send(&[ixn], &[&u.kp]).unwrap();
        position
    }

    fn cover_addr(position: &Pubkey, h: &Hour) -> Pubkey {
        pda(&[b"cover", position.as_ref(), h.book.as_ref()], &desk_router::ID)
    }

    fn protect(&mut self, u: &User, h: &Hour, touch: &Pm, position: &Pubkey, premium: u64) -> Result<Pubkey, String> {
        let c = Self::cover_addr(position, h);
        let ixn = Instruction {
            program_id: desk_router::ID,
            accounts: acc::ProtectPosition {
                user: u.kp.pubkey(),
                config: self.config,
                hour_config: pda(&[b"hour_config"], &desk_router::ID),
                hour_book: h.book,
                sim_market: self.sim_market,
                sim_position: *position,
                cover: c,
                user_usdc: u.ata,
                mint: self.mint,
                pm_program: PM,
                pm_market: touch.market,
                yes_mint: touch.yes,
                no_mint: touch.no,
                pm_vault: touch.vault,
                escrow_usdc: ata(&c, &self.mint),
                escrow_yes: ata(&c, &touch.yes),
                escrow_no: ata(&c, &touch.no),
                dao_usdc: ata(&DAO, &self.mint),
                creator_usdc: ata(&self.creator.pubkey(), &self.mint),
                token_program: TOKEN,
                associated_token_program: ATA,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: ix::ProtectPosition { args: ProtectArgs { premium, min_yes_out: 1 } }.data(),
        };
        let cu = self.send(&[cu_limit(1_400_000), ixn], &[&u.kp])?;
        println!("protect_position: {cu} CU");
        Ok(c)
    }

    fn cover(&self, c: &Pubkey) -> Cover {
        Cover::try_deserialize(&mut self.svm.get_account(c).unwrap().data.as_slice()).unwrap()
    }

    fn claim_cover(&mut self, caller: &Keypair, u: &User, touch: &Pm, c: &Pubkey) -> Result<u64, String> {
        let ixn = Instruction {
            program_id: desk_router::ID,
            accounts: acc::ClaimCover {
                caller: caller.pubkey(),
                config: self.config,
                cover: *c,
                user: u.kp.pubkey(),
                user_usdc: u.ata,
                mint: self.mint,
                pm_program: PM,
                pm_market: touch.market,
                yes_mint: touch.yes,
                no_mint: touch.no,
                pm_vault: touch.vault,
                escrow_usdc: ata(c, &self.mint),
                escrow_yes: ata(c, &touch.yes),
                escrow_no: ata(c, &touch.no),
                token_program: TOKEN,
            }
            .to_account_metas(None),
            data: ix::ClaimCover {}.data(),
        };
        self.send(&[cu_limit(1_400_000), ixn], &[caller])
    }
}

/// A position opened directly on the sim is covered afterwards; the level check guards it;
/// a liquidation pays the cover; the position stays the user's throughout.
#[test]
fn protect_existing_position() {
    let mut e = Env::new();
    e.hours();
    let h = e.hour(140);
    let down_touch = e.create_pm_market_at(141, 300 * USDC, HOUR_END, 1_000);
    let up_touch = e.create_pm_market_at(142, 300 * USDC, HOUR_END, 1_000);
    e.set_touch(&h, TouchDir::Down, &down_touch.market, 85 * 100_000_000).unwrap();
    e.set_touch(&h, TouchDir::Up, &up_touch.market, 115 * 100_000_000).unwrap();
    let u = e.user(500 * USDC);
    let other = e.user(500 * USDC);

    // 10x long: liquidation ≈ 7.5% away, inside the 15% level → refused.
    let p10 = e.open_plain(&u, 1, Side::Up, 10 * USDC, 100_000);
    let before = e.balance(&u.ata);
    assert_err(e.protect(&u, &h, &down_touch, &p10, 3 * USDC), "LiquidationInsideLevel");
    assert_eq!(e.balance(&u.ata), before);

    // 5x long passes; wrong-side market and someone else's position are refused.
    let p5 = e.open_plain(&u, 2, Side::Up, 10 * USDC, 50_000);
    assert_err(e.protect(&u, &h, &up_touch, &p5, 3 * USDC), "NotTouchMarket");
    assert_err(e.protect(&other, &h, &down_touch, &p5, 3 * USDC), "AccountMismatch");
    assert_err(e.protect(&u, &h, &down_touch, &p5, CAP + 1), "MaxLossCap");
    let before = e.balance(&u.ata);
    let c = e.protect(&u, &h, &down_touch, &p5, 3 * USDC).unwrap();
    let cv = e.cover(&c);
    assert_eq!((cv.user, cv.position, cv.hour_book, cv.level_e8, cv.state), (u.kp.pubkey(), p5, h.book, 85 * 100_000_000, CoverState::Open));
    assert!(cv.liq_price_e8 <= cv.level_e8 && cv.liq_price_e8 > 0);
    assert_eq!(cv.debit, 3 * USDC);
    assert_eq!(e.balance(&u.ata), before - 3 * USDC);
    assert!(cv.yes_amount > 3 * USDC, "10% touch market pays several × the premium");
    // One cover per position per window.
    assert!(e.protect(&u, &h, &down_touch, &p5, 3 * USDC).is_err());

    // A 5x short is covered by the Up market.
    let ps = e.open_plain(&u, 3, Side::Down, 10 * USDC, 50_000);
    let cs = e.protect(&u, &h, &up_touch, &ps, 2 * USDC).unwrap();

    // Price crashes 20%: the long is liquidated (by anyone, directly on the sim).
    e.set_time(HOUR_START + 600);
    e.set_price(PX * 80 / 100);
    let s = e.stranger();
    let liq = Instruction {
        program_id: desk_perp_sim::ID,
        accounts: sim_acc::Settle {
            signer: s.pubkey(),
            config: e.sim_config,
            market: e.sim_market,
            position: p5,
            owner: u.kp.pubkey(),
            owner_token: u.ata,
            vault: e.sim_vault,
            mint: e.mint,
            oracle: None,
            token_program: TOKEN,
        }
        .to_account_metas(None),
        data: sim_ix::Liquidate {}.data(),
    };
    e.send(&[liq], &[&s]).unwrap();

    // Not claimable before resolution; refund cutoff blocks new covers.
    assert_err(e.claim_cover(&s, &u, &down_touch, &c), "NotResolved");
    e.set_time(HOUR_END - REFUND_CUTOFF as i64);
    let p9 = e.open_plain(&u, 9, Side::Up, 10 * USDC, 50_000);
    assert_err(e.protect(&u, &h, &down_touch, &p9, USDC), "HourCutoff");

    // Window ends: down touched (YES), up not touched (NO).
    e.set_time(HOUR_END + 5);
    e.resolve_market(&down_touch.market, true);
    e.resolve_market(&up_touch.market, false);
    let before = e.balance(&u.ata);
    e.claim_cover(&s, &u, &down_touch, &c).unwrap();
    let cv = e.cover(&c);
    assert_eq!((cv.state, cv.payout), (CoverState::Paid, cv.yes_amount));
    assert_eq!(e.balance(&u.ata), before + cv.yes_amount, "liquidated ⇒ touched ⇒ paid");
    e.claim_cover(&s, &u, &up_touch, &cs).unwrap();
    assert_eq!(e.cover(&cs).payout, 0);
    assert!(e.claim_cover(&s, &u, &down_touch, &c).is_err(), "no second claim");
}

/// Tiny deterministic RNG (no extra dev-dependency).
struct Lcg(u64);
impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        self.0 >> 33
    }
    fn range(&mut self, lo: u64, hi: u64) -> u64 {
        lo + self.next() % (hi - lo + 1)
    }
}

/// I2 through the real programs: random leverage, level and side; random price paths moved
/// on the sim; every liquidation the sim accepts happens at a price at or beyond the level
/// (so the touch market resolves YES). Trades the check refuses never open.
#[test]
fn i2_liquidation_implies_touch_random_paths() {
    let paths: u64 = std::env::var("I2_PATHS").ok().and_then(|v| v.parse().ok()).unwrap_or(300); // V2.1 check: I2_PATHS=1000
    let mut e = Env::new();
    e.hours();
    let h = e.hour(130);
    let down_touch = e.create_pm_market_at(131, 100_000 * USDC, HOUR_END, 1_000);
    let up_touch = e.create_pm_market_at(132, 100_000 * USDC, HOUR_END, 1_000);
    // Levels 4% from the open; leverage then decides whether the check passes.
    let (down_level, up_level) = (96 * 100_000_000u64, 104 * 100_000_000u64);
    e.set_touch(&h, TouchDir::Down, &down_touch.market, down_level).unwrap();
    e.set_touch(&h, TouchDir::Up, &up_touch.market, up_level).unwrap();
    let u = e.user(1_000_000 * USDC);
    let close_by = HOUR_END - CLOSE_LEAD as i64;
    let liquidator = e.stranger();
    let mut rng = Lcg(0xD35C);
    let (mut opened, mut refused, mut liquidated) = (0u64, 0u64, 0u64);

    for nonce in 0..paths {
        e.set_price(PX);
        let side = if rng.next().is_multiple_of(2) { Side::Up } else { Side::Down };
        let (touch, level) = if side == Side::Up { (&down_touch, down_level) } else { (&up_touch, up_level) };
        let lev = rng.range(20_000, 200_000) as u32; // 2x..20x
        let margin = rng.range(USDC, 50 * USDC);
        let t = match e.open_refunded(&u, &h, &{ *touch }, nonce, side, margin, lev, close_by) {
            Ok(t) => t,
            Err(err) => {
                assert!(err.contains("LiquidationInsideLevel"), "unexpected: {err}");
                refused += 1;
                continue;
            }
        };
        opened += 1;
        // A random walk in ≤1% steps drifting against the position (so many paths reach the
        // level), up to 40 steps, tried for liquidation at every step.
        let mut px = PX as i128;
        let mut done = false;
        for _ in 0..40 {
            let mv = (PX as i128) * (rng.range(0, 160) as i128 - 100) / 10_000; // −1.0% .. +0.6%
            let step = if side == Side::Up { mv } else { -mv };
            px = (px + step).max(1);
            e.set_price(px as u64);
            if e.liquidate(&liquidator, &u, &t).is_ok() {
                liquidated += 1;
                let touched = match side {
                    Side::Up => px as u64 <= level,
                    Side::Down => px as u64 >= level,
                };
                assert!(touched, "I2 broken: {side:?} {lev}bps liquidated at {px} with level {level}");
                done = true;
                break;
            }
        }
        if !done {
            e.close(&u.kp.insecure_clone(), &u, &t).unwrap();
        }
    }
    println!("I2 paths: {paths}, opened {opened}, refused {refused}, liquidated {liquidated}");
    assert!(opened > paths / 10 && refused > paths / 10 && liquidated > paths / 50, "weak coverage");
}

/// V2.3: hour creation is one transaction (initialize_market + deposit_liquidity +
/// init_hour_book; the devnet tx adds a ~10k CU price post) within the 1.4M CU limit.
#[test]
fn hour_creation_fits_one_transaction() {
    let mut e = Env::new();
    e.hours();
    let c = e.creator.insecure_clone();
    for (id, bps) in [(140u64, 5_000u16), (141, 1_500)] {
        let start = HOUR_START + (id as i64 - 140) * 3_600;
        e.set_time(start);
        let (pm, init, deposit) = e.pm_market_ixs(id, 1_500 * USDC, start + 3_600, bps);
        let book = e.init_book_ix(&c.pubkey(), start, start + 3_600, &pm.market);
        let cu = e.send(&[cu_limit(1_400_000), init, deposit, book], &[&c]).unwrap();
        println!("hour creation ({bps} bps): {cu} CU");
        assert!(cu < 1_300_000, "{cu} CU leaves no room for the price post");
    }
}
