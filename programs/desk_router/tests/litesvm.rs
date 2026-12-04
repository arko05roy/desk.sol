//! D2 check (PRD §7): the router against the compiled sim and the real pm-AMM program
//! (dumped from devnet), in LiteSVM.
//!
//! Needs `anchor build` and `scripts/dump-fixtures.sh` first.

use anchor_lang::{prelude::Pubkey, AccountDeserialize, InstructionData, ToAccountMetas};
use desk_perp_sim::{accounts as sim_acc, instruction as sim_ix, MarketParams, PriceSource, Side};
use desk_router::{accounts as acc, instruction as ix, ConfigArgs, EventTrade, OpenArgs, TradeState};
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
        let c = self.creator.insecure_clone();
        let market = pda(&[b"market", &id.to_le_bytes()], &PM);
        let yes = pda(&[b"yes_mint", market.as_ref()], &PM);
        let no = pda(&[b"no_mint", market.as_ref()], &PM);
        let vault = pda(&[b"vault", market.as_ref()], &PM);
        let meta = |m: &Pubkey| pda(&[b"metadata", MPL.as_ref(), m.as_ref()], &MPL);
        let name = "NVDA gap down 5%";
        let mut data = disc("initialize_market");
        data.extend_from_slice(&id.to_le_bytes());
        data.extend_from_slice(&(NOW + PM_END).to_le_bytes());
        data.extend_from_slice(&(name.len() as u32).to_le_bytes());
        data.extend_from_slice(name.as_bytes());
        data.extend_from_slice(&1_500u16.to_le_bytes());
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
        self.send(&[cu_limit(1_400_000), init], &[&c]).unwrap();
        self.send(&[cu_limit(1_400_000), deposit], &[&c]).unwrap();
        Pm { market, yes, no, vault }
    }

    fn resolve(&mut self, yes_wins: bool) {
        let c = self.creator.insecure_clone();
        let mut data = disc("resolve_market");
        data.push(if yes_wins { 0 } else { 1 });
        let ixn = Instruction {
            program_id: PM,
            accounts: vec![AccountMeta::new_readonly(c.pubkey(), true), AccountMeta::new(self.pm.market, false)],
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
        let t = self.addrs(u, nonce);
        let user = u.kp.pubkey();
        let ixn = Instruction {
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
                pm_market: self.pm.market,
                yes_mint: self.pm.yes,
                no_mint: self.pm.no,
                pm_vault: self.pm.vault,
                escrow_usdc: ata(&t.pda, &self.mint),
                escrow_yes: ata(&t.pda, &self.pm.yes),
                escrow_no: ata(&t.pda, &self.pm.no),
                dao_usdc: ata(&DAO, &self.mint),
                creator_usdc: ata(&self.creator.pubkey(), &self.mint),
                token_program: TOKEN,
                associated_token_program: ATA,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: ix::OpenEventTrade {
                args: OpenArgs {
                    nonce,
                    moment_id: moment(),
                    side,
                    margin,
                    leverage_bps: 50_000,
                    premium,
                    min_yes_out,
                    max_loss,
                    window_close: NOW + WINDOW,
                },
            }
            .data(),
        };
        let cu = self.send(&[cu_limit(1_400_000), ixn], &[&u.kp])?;
        println!("open_event_trade: {cu} CU");
        Ok(t)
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
