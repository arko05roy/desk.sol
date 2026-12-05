//! S1 check (PRD-stocks §7): desk_spot against the compiled sim in LiteSVM.
//! Needs `anchor build` first.

use anchor_lang::{prelude::Pubkey, AccountDeserialize, InstructionData, ToAccountMetas};
use desk_perp_sim::{
    accounts as sim_acc, instruction as sim_ix, MarketParams, PriceSource, RelayPrice,
};
use desk_spot::{
    accounts as acc, instruction as ix, ConfigArgs, InitSymbolArgs, SpotSymbol, WalletSpot,
};
use litesvm::LiteSVM;
use litesvm_token::{
    get_spl_account, spl_token::state::Account as TokenAccount, CreateAssociatedTokenAccount,
    CreateMint, MintTo,
};
use solana_clock::Clock;
use solana_instruction::{AccountMeta, Instruction};
use solana_keypair::Keypair;
use solana_message::Message;
use solana_signer::Signer;
use solana_transaction::Transaction;

const USDC: u64 = 1_000_000;
const NOW: i64 = 1_796_860_800; // Thu 2026-12-10 00:00 UTC
const SATURDAY: i64 = 1_797_033_600 + 3_600;

const TOKEN: Pubkey = litesvm_token::TOKEN_ID;
const TOKEN22: Pubkey = Pubkey::from_str_const("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA: Pubkey = Pubkey::from_str_const("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM: Pubkey = Pubkey::from_str_const("11111111111111111111111111111111");

fn root(p: &str) -> String {
    format!("{}/../../{p}", env!("CARGO_MANIFEST_DIR"))
}
fn pda(seeds: &[&[u8]], program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(seeds, program).0
}
fn ata(owner: &Pubkey, mint: &Pubkey, prog: &Pubkey) -> Pubkey {
    pda(&[owner.as_ref(), prog.as_ref(), mint.as_ref()], &ATA)
}
fn sym(s: &str) -> [u8; 16] {
    let mut b = [0u8; 16];
    b[..s.len()].copy_from_slice(s.as_bytes());
    b
}
fn code(err: &str, name: &str) -> bool {
    err.contains(name)
}

struct Sym {
    sym: [u8; 16],
    sim_market: Pubkey,
    spot: Pubkey,
    mint: Pubkey,
    reserve: Pubkey,
}

struct Env {
    svm: LiteSVM,
    admin: Keypair,
    usdc: Pubkey,
    sim_config: Pubkey,
    config: Pubkey,
}

struct User {
    kp: Keypair,
    usdc: Pubkey,
}

impl Env {
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        svm.add_program_from_file(desk_perp_sim::ID, root("target/deploy/desk_perp_sim.so"))
            .expect("anchor build");
        svm.add_program_from_file(desk_spot::ID, root("target/deploy/desk_spot.so"))
            .expect("anchor build");
        let admin = Keypair::new();
        svm.airdrop(&admin.pubkey(), 100_000_000_000).unwrap();
        let usdc = CreateMint::new(&mut svm, &admin)
            .decimals(6)
            .send()
            .unwrap();
        let mut e = Env {
            svm,
            usdc,
            sim_config: pda(&[b"config"], &desk_perp_sim::ID),
            config: pda(&[b"config"], &desk_spot::ID),
            admin,
        };
        e.set_time(NOW);
        let a = e.admin.insecure_clone();
        let ixn = Instruction {
            program_id: desk_perp_sim::ID,
            accounts: sim_acc::InitConfig {
                admin: a.pubkey(),
                config: e.sim_config,
                mint: usdc,
                vault: pda(&[b"vault"], &desk_perp_sim::ID),
                token_program: TOKEN,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: sim_ix::InitConfig {
                oracle_authority: a.pubkey(),
                pyth_receiver: Pubkey::new_unique(),
                max_price_age_s: 60,
                allow_override: true,
            }
            .data(),
        };
        let init = Instruction {
            program_id: desk_spot::ID,
            accounts: acc::InitConfig {
                admin: a.pubkey(),
                config: e.config,
                usdc_mint: usdc,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: ix::InitConfig {
                args: e.args(true, 1_000),
            }
            .data(),
        };
        e.send(&[ixn, init], &[&a]).unwrap();
        e
    }

    fn args(&self, session: bool, max_usd: u64) -> ConfigArgs {
        let _ = session;
        ConfigArgs {
            oracle_authority: self.admin.pubkey(),
            spread_session_bps: 30,
            spread_offhours_bps: 80,
            max_wallet_usd: max_usd * USDC,
            max_price_age_s: 30,
            paused: false,
        }
    }

    fn add_symbol(&mut self, s: &str, name: &str, price_e8: u64, cap_usd: u64) -> Sym {
        let a = self.admin.insecure_clone();
        let b = sym(s);
        let sim_market = pda(&[b"market", &b], &desk_perp_sim::ID);
        let init_mkt = Instruction {
            program_id: desk_perp_sim::ID,
            accounts: sim_acc::InitMarket {
                admin: a.pubkey(),
                config: self.sim_config,
                market: sim_market,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: sim_ix::InitMarket {
                symbol: s.into(),
                params: MarketParams {
                    feed_id: [1; 32],
                    max_leverage_bps: 100_000,
                    mm_bps: 250,
                    taker_fee_bps: 5,
                    max_open_interest: 0,
                    max_profit_bps: 5_000,
                    price_source: PriceSource::Relay,
                    active: true,
                },
            }
            .data(),
        };
        self.send(&[init_mkt], &[&a]).unwrap();
        let x = Sym {
            sym: b,
            sim_market,
            spot: pda(&[b"symbol", &b], &desk_spot::ID),
            mint: pda(&[b"mint", &b], &desk_spot::ID),
            reserve: pda(&[b"reserve", &b], &desk_spot::ID),
        };
        let post = self.post_ix(&x, price_e8, NOW);
        let init = Instruction {
            program_id: desk_spot::ID,
            accounts: acc::InitSymbol {
                admin: a.pubkey(),
                config: self.config,
                sim_market,
                spot_symbol: x.spot,
                mint: x.mint,
                reserve: x.reserve,
                usdc_mint: self.usdc,
                usdc_token_program: TOKEN,
                token_2022_program: TOKEN22,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: ix::InitSymbol {
                args: InitSymbolArgs {
                    symbol: b,
                    name: name.into(),
                    uri: String::new(),
                    max_outstanding_usd: cap_usd * USDC,
                },
            }
            .data(),
        };
        let cu = self.send(&[post, init], &[&a]).unwrap();
        let _ = cu;
        x
    }

    fn post_ix(&self, s: &Sym, price_e8: u64, ts: i64) -> Instruction {
        let mut accounts = sim_acc::PostPrices {
            oracle_authority: self.admin.pubkey(),
            config: self.sim_config,
        }
        .to_account_metas(None);
        accounts.push(AccountMeta::new(s.sim_market, false));
        Instruction {
            program_id: desk_perp_sim::ID,
            accounts,
            data: sim_ix::PostPrices {
                prices: vec![RelayPrice {
                    price_e8,
                    publish_ts: ts,
                    source_slot: 1,
                }],
            }
            .data(),
        }
    }

    fn trade_ix(&self, s: &Sym, u: &User, buy: bool, amount: u64, min_out: u64) -> Instruction {
        let accounts = acc::Trade {
            user: u.kp.pubkey(),
            config: self.config,
            spot_symbol: s.spot,
            sim_market: s.sim_market,
            mint: s.mint,
            reserve: s.reserve,
            usdc_mint: self.usdc,
            user_usdc: u.usdc,
            user_token: ata(&u.kp.pubkey(), &s.mint, &TOKEN22),
            wallet: pda(&[b"wallet", u.kp.pubkey().as_ref()], &desk_spot::ID),
            usdc_token_program: TOKEN,
            token_2022_program: TOKEN22,
            associated_token_program: ATA,
            system_program: SYSTEM,
        }
        .to_account_metas(None);
        let data = if buy {
            ix::Buy {
                usdc_in: amount,
                min_tokens_out: min_out,
            }
            .data()
        } else {
            ix::Sell {
                tokens: amount,
                min_usdc_out: min_out,
            }
            .data()
        };
        Instruction {
            program_id: desk_spot::ID,
            accounts,
            data,
        }
    }

    /// Price post + buy/sell in one tx, like the API builds it. Returns CU.
    fn trade(
        &mut self,
        s: &Sym,
        u: &User,
        buy: bool,
        amount: u64,
        min_out: u64,
        px: u64,
    ) -> Result<u64, String> {
        let ts = self.now() + 1;
        self.set_time(ts);
        let post = self.post_ix(s, px, ts);
        let t = self.trade_ix(s, u, buy, amount, min_out);
        let a = self.admin.insecure_clone();
        let k = u.kp.insecure_clone();
        self.send(&[post, t], &[&k, &a])
    }

    fn user(&mut self, usdc: u64) -> User {
        let kp = Keypair::new();
        self.svm.airdrop(&kp.pubkey(), 10_000_000_000).unwrap();
        let a = self.admin.insecure_clone();
        let addr = ata(&kp.pubkey(), &self.usdc, &TOKEN);
        CreateAssociatedTokenAccount::new(&mut self.svm, &a, &self.usdc)
            .owner(&kp.pubkey())
            .send()
            .unwrap();
        if usdc > 0 {
            MintTo::new(&mut self.svm, &a, &self.usdc, &addr, usdc)
                .send()
                .unwrap();
        }
        User { kp, usdc: addr }
    }

    fn usdc_bal(&self, a: &Pubkey) -> u64 {
        get_spl_account::<TokenAccount>(&self.svm, a)
            .unwrap()
            .amount
    }
    /// Token-2022 account amount (base layout bytes 64..72).
    fn t22_bal(&self, owner: &Pubkey, s: &Sym) -> u64 {
        match self.svm.get_account(&ata(owner, &s.mint, &TOKEN22)) {
            Some(acc) => u64::from_le_bytes(acc.data[64..72].try_into().unwrap()),
            None => 0,
        }
    }
    fn supply(&self, s: &Sym) -> u64 {
        let acc = self.svm.get_account(&s.mint).unwrap();
        u64::from_le_bytes(acc.data[36..44].try_into().unwrap())
    }
    fn spot(&self, s: &Sym) -> SpotSymbol {
        SpotSymbol::try_deserialize(&mut &self.svm.get_account(&s.spot).unwrap().data[..]).unwrap()
    }
    fn wallet(&self, u: &User) -> WalletSpot {
        let w = pda(&[b"wallet", u.kp.pubkey().as_ref()], &desk_spot::ID);
        WalletSpot::try_deserialize(&mut &self.svm.get_account(&w).unwrap().data[..]).unwrap()
    }

    fn send(&mut self, ixs: &[Instruction], signers: &[&Keypair]) -> Result<u64, String> {
        self.svm.expire_blockhash();
        let tx = Transaction::new(
            signers,
            Message::new(ixs, Some(&signers[0].pubkey())),
            self.svm.latest_blockhash(),
        );
        self.svm
            .send_transaction(tx)
            .map(|m| m.compute_units_consumed)
            .map_err(|f| format!("{:?}\n{}", f.err, f.meta.logs.join("\n")))
    }
    fn now(&self) -> i64 {
        self.svm.get_sysvar::<Clock>().unix_timestamp
    }
    fn set_time(&mut self, ts: i64) {
        let mut c: Clock = self.svm.get_sysvar();
        c.unix_timestamp = ts;
        self.svm.set_sysvar(&c);
    }
    fn set_session(&mut self, open: bool) {
        let a = self.admin.insecure_clone();
        let ixn = Instruction {
            program_id: desk_spot::ID,
            accounts: acc::SetSession {
                oracle_authority: a.pubkey(),
                config: self.config,
            }
            .to_account_metas(None),
            data: ix::SetSession { open }.data(),
        };
        self.send(&[ixn], &[&a]).unwrap();
    }
    fn reserve_ix(
        &self,
        s: &Sym,
        signer: &Pubkey,
        other: Pubkey,
        amount: u64,
        withdraw: bool,
    ) -> Instruction {
        let accounts = acc::Reserve {
            signer: *signer,
            config: self.config,
            spot_symbol: s.spot,
            sim_market: s.sim_market,
            reserve: s.reserve,
            other,
            usdc_mint: self.usdc,
            usdc_token_program: TOKEN,
        }
        .to_account_metas(None);
        let data = if withdraw {
            ix::WithdrawReserve { amount }.data()
        } else {
            ix::FundReserve { amount }.data()
        };
        Instruction {
            program_id: desk_spot::ID,
            accounts,
            data,
        }
    }
}

/// I4 for one symbol: outstanding × mark ≤ reserve.
fn i4(e: &Env, s: &Sym, px: u64) -> bool {
    let liab = (e.supply(s) as u128 * px as u128).div_ceil(100_000_000) as u64;
    let res = e.usdc_bal(&s.reserve);
    println!(
        "  I4 {}: liability {liab} ≤ reserve {res}",
        desk_spot::symbol_str(&s.sym)
    );
    liab <= res
}

#[test]
fn buy_sell_five_classes() {
    let mut e = Env::new();
    e.set_session(true);
    // NVDA, SPY, GOLD, EURUSD, SKHY: the S1 gate's five classes.
    let syms = [
        e.add_symbol("NVDA", "NVIDIA (desk test)", 182_40_000_000, 5_000),
        e.add_symbol("SPY", "SPDR S&P 500 ETF (desk test)", 671_20_000_000, 5_000),
        e.add_symbol("GOLD", "Gold (desk test)", 4_210_00_000_000, 5_000),
        e.add_symbol("EURUSD", "EUR/USD (desk test)", 1_16_420_000, 5_000),
        e.add_symbol("SKHY", "SK hynix (desk test)", 431_00_000_000, 5_000),
    ];
    let pxs = [
        182_40_000_000u64,
        671_20_000_000,
        4_210_00_000_000,
        1_16_420_000,
        431_00_000_000,
    ];

    // Metadata on the mint: name and ticker.
    let m = e.svm.get_account(&syms[0].mint).unwrap();
    let hay = String::from_utf8_lossy(&m.data);
    assert!(
        hay.contains("NVIDIA (desk test)") && hay.contains("NVDAx"),
        "metadata missing"
    );

    let u = e.user(500 * USDC);
    for (s, px) in syms.iter().zip(pxs) {
        let cu = e.trade(s, &u, true, 50 * USDC, 1, px).unwrap();
        let got = e.t22_bal(&u.kp.pubkey(), s);
        let expect = desk_spot::math::tokens_for_usdc(50 * USDC, px, 30).unwrap();
        assert_eq!(got, expect);
        assert_eq!(e.spot(s).outstanding, got);
        println!(
            "buy {}: {got} tokens, {cu} CU",
            desk_spot::symbol_str(&s.sym)
        );
        assert!(cu < 200_000);
        assert!(i4(&e, s, px));
    }
    assert_eq!(e.wallet(&u).net_usd, 250 * USDC);

    // Price up 5% on NVDA, sell half: paid mark × (1 − 0.3%). Reserve needs a top-up for I4.
    let s = &syms[0];
    let up = pxs[0] * 105 / 100;
    let half = e.t22_bal(&u.kp.pubkey(), s) / 2;
    let before = e.usdc_bal(&u.usdc);
    let cu = e.trade(s, &u, false, half, 1, up).unwrap();
    let paid = e.usdc_bal(&u.usdc) - before;
    assert_eq!(
        paid,
        desk_spot::math::usdc_for_tokens(half, up, 30).unwrap()
    );
    println!("sell NVDA half: {paid} USDC, {cu} CU");
    let a = e.admin.insecure_clone();
    let admin_usdc = {
        let au = e.user(0);
        let _ = au;
        let addr = ata(&a.pubkey(), &e.usdc, &TOKEN);
        CreateAssociatedTokenAccount::new(&mut e.svm, &a, &e.usdc)
            .owner(&a.pubkey())
            .send()
            .unwrap();
        MintTo::new(&mut e.svm, &a, &e.usdc, &addr, 1_000 * USDC)
            .send()
            .unwrap();
        addr
    };
    if !i4(&e, s, up) {
        let f = e.reserve_ix(s, &a.pubkey(), admin_usdc, 10 * USDC, false);
        e.send(&[f], &[&a]).unwrap();
    }
    assert!(i4(&e, s, up));

    // Sell the rest of every symbol at its price: everything burns, supply returns to 0.
    for (s, px) in syms.iter().zip(pxs) {
        let px = if s.sym == syms[0].sym { up } else { px };
        let bal = e.t22_bal(&u.kp.pubkey(), s);
        e.trade(s, &u, false, bal, 1, px).unwrap();
        assert_eq!(e.supply(s), 0);
        assert_eq!(e.spot(s).outstanding, 0);
        assert!(e.spot(s).spread_earned > 0);
    }
    // Round trip at flat prices loses only spread; NVDA gained 5%.
    let end = e.usdc_bal(&u.usdc);
    println!("user end: {end} (start 500 USDC)");
    assert!(end < 500 * USDC + 3 * USDC && end > 495 * USDC);
}

#[test]
fn guards() {
    let mut e = Env::new();
    e.set_session(true);
    let px = 182_40_000_000;
    let s = e.add_symbol("NVDA", "NVIDIA (desk test)", px, 300);
    let u = e.user(2_000 * USDC);

    // Stale: the last post is 31 s old and this tx posts none.
    let ts = e.now();
    e.set_time(ts + 31);
    let t = e.trade_ix(&s, &u, true, 10 * USDC, 1);
    let (k, a) = (u.kp.insecure_clone(), e.admin.insecure_clone());
    let err = e.send(&[t], &[&k]).unwrap_err();
    assert!(code(&err, "StalePrice"), "{err}");

    // Slippage: ask for more tokens than the fill gives.
    let want = desk_spot::math::tokens_for_usdc(10 * USDC, px, 30).unwrap() + 1;
    let err = e.trade(&s, &u, true, 10 * USDC, want, px).unwrap_err();
    assert!(code(&err, "Slippage"), "{err}");

    // Symbol cap $300: $250 fits, another $100 doesn't.
    e.trade(&s, &u, true, 250 * USDC, 1, px).unwrap();
    let err = e.trade(&s, &u, true, 100 * USDC, 1, px).unwrap_err();
    assert!(code(&err, "SymbolCap"), "{err}");

    // Wallet cap: drop to $260 net; $20 more is over.
    let mut args = e.args(true, 260);
    args.max_wallet_usd = 260 * USDC;
    let set = Instruction {
        program_id: desk_spot::ID,
        accounts: acc::AdminConfig {
            admin: a.pubkey(),
            config: e.config,
        }
        .to_account_metas(None),
        data: ix::SetParams { args }.data(),
    };
    e.send(&[set], &[&a]).unwrap();
    let err = e.trade(&s, &u, true, 20 * USDC, 1, px).unwrap_err();
    assert!(code(&err, "WalletCap"), "{err}");

    // Admin can't pull the reserve under outstanding × mark.
    let admin_usdc = ata(&a.pubkey(), &e.usdc, &TOKEN);
    CreateAssociatedTokenAccount::new(&mut e.svm, &a, &e.usdc)
        .owner(&a.pubkey())
        .send()
        .unwrap();
    let ts = e.now() + 1;
    e.set_time(ts);
    let post = e.post_ix(&s, px, ts);
    let w = e.reserve_ix(&s, &a.pubkey(), admin_usdc, 1 * USDC, true);
    let err = e.send(&[post, w], &[&a]).unwrap_err();
    assert!(code(&err, "UnderBacked"), "{err}");
    // A non-admin can't withdraw at all.
    let w = e.reserve_ix(&s, &u.kp.pubkey(), u.usdc, 1, true);
    let err = e.send(&[w], &[&k]).unwrap_err();
    assert!(code(&err, "NotAdmin"), "{err}");

    // Weekend: 80 bps even with session_open.
    e.set_time(SATURDAY);
    let before = e.t22_bal(&u.kp.pubkey(), &s);
    let sell = before / 10;
    let pre = e.usdc_bal(&u.usdc);
    e.trade(&s, &u, false, sell, 1, px).unwrap();
    assert_eq!(
        e.usdc_bal(&u.usdc) - pre,
        desk_spot::math::usdc_for_tokens(sell, px, 80).unwrap()
    );

    // Pause blocks buys, not sells.
    let mut args = e.args(true, 1_000);
    args.paused = true;
    let set = Instruction {
        program_id: desk_spot::ID,
        accounts: acc::AdminConfig {
            admin: a.pubkey(),
            config: e.config,
        }
        .to_account_metas(None),
        data: ix::SetParams { args }.data(),
    };
    e.send(&[set], &[&a]).unwrap();
    let err = e.trade(&s, &u, true, 5 * USDC, 1, px).unwrap_err();
    assert!(code(&err, "Paused"), "{err}");
    e.trade(&s, &u, false, sell, 1, px).unwrap();
}

/// Every metadata name length funds the mint, including the one that lands on
/// Multisig::LEN (355), which Token-2022 pads by 2 bytes.
#[test]
fn metadata_rent_any_name_length() {
    let mut e = Env::new();
    for (s, n) in [
        ("LLY", "Eli Lilly and Company (desk test)"),
        ("SOXL", "3X Daily Semiconductor (desk test)"),
    ] {
        e.add_symbol(s, n, 100_00_000_000, 1_000);
    }
    for len in 1..=64usize {
        let s = format!("Z{len}");
        let x = e.add_symbol(&s, &"n".repeat(len), 100_00_000_000, 1_000);
        let m = e.svm.get_account(&x.mint).unwrap();
        assert!(m.lamports >= e.svm.minimum_balance_for_rent_exemption(m.data.len()));
    }
}
