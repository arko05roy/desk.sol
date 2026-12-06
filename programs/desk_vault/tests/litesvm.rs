//! S2 check (PRD-stocks §7) in LiteSVM against the compiled sim and spot programs:
//! deposit → short opens → price moves → NAV per share holds (delta-neutral) → funding →
//! withdraw returns tokens + USDC → rebalance after it (I5), and I6 (claims = assets).
//! Needs `anchor build` first.

use anchor_lang::{prelude::Pubkey, AccountDeserialize, InstructionData, ToAccountMetas};
use desk_perp_sim::{
    accounts as sim_acc, instruction as sim_ix, MarketParams, PriceSource, RelayPrice, SimPosition,
};
use desk_spot::{accounts as spot_acc, instruction as spot_ix, InitSymbolArgs};
use desk_vault::{accounts as acc, instruction as ix, ConfigArgs, Depositor, SeedRecord, Vault};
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
const NOW: i64 = 1_796_860_800; // Thu
const PX: u64 = 100 * 100_000_000;

const TOKEN: Pubkey = litesvm_token::TOKEN_ID;
const TOKEN22: Pubkey = Pubkey::from_str_const("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const ATA: Pubkey = Pubkey::from_str_const("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM: Pubkey = Pubkey::from_str_const("11111111111111111111111111111111");
const SPOT: Pubkey = desk_spot::ID;
const SIM: Pubkey = desk_perp_sim::ID;
const VLT: Pubkey = desk_vault::ID;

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

struct Env {
    svm: LiteSVM,
    admin: Keypair,
    usdc: Pubkey,
    sim_market: Pubkey,
    spot_symbol: Pubkey,
    mint: Pubkey,
    reserve: Pubkey,
    vault: Pubkey,
    tokens: Pubkey,
    buffer: Pubkey,
    nonce: u64,
}

struct User {
    kp: Keypair,
    usdc: Pubkey,
}

impl Env {
    fn new() -> Self {
        let mut svm = LiteSVM::new();
        for (id, f) in [
            (SIM, "desk_perp_sim"),
            (SPOT, "desk_spot"),
            (VLT, "desk_vault"),
        ] {
            svm.add_program_from_file(id, root(&format!("target/deploy/{f}.so")))
                .expect("anchor build");
        }
        let admin = Keypair::new();
        svm.airdrop(&admin.pubkey(), 100_000_000_000).unwrap();
        let usdc = CreateMint::new(&mut svm, &admin)
            .decimals(6)
            .send()
            .unwrap();
        let b = sym("NVDA");
        let mut e = Env {
            svm,
            usdc,
            sim_market: pda(&[b"market", &b], &SIM),
            spot_symbol: pda(&[b"symbol", &b], &SPOT),
            mint: pda(&[b"mint", &b], &SPOT),
            reserve: pda(&[b"reserve", &b], &SPOT),
            vault: pda(&[b"vault", &b], &VLT),
            tokens: pda(&[b"tokens", &b], &VLT),
            buffer: pda(&[b"buffer", &b], &VLT),
            admin,
            nonce: 1,
        };
        e.set_time(NOW);
        let a = e.admin.insecure_clone();
        let ap = a.pubkey();
        let sim_config = pda(&[b"config"], &SIM);
        let sim_vault = pda(&[b"vault"], &SIM);
        let ixs = vec![
            Instruction {
                program_id: SIM,
                accounts: sim_acc::InitConfig {
                    admin: ap,
                    config: sim_config,
                    mint: usdc,
                    vault: sim_vault,
                    token_program: TOKEN,
                    system_program: SYSTEM,
                }
                .to_account_metas(None),
                data: sim_ix::InitConfig {
                    oracle_authority: ap,
                    pyth_receiver: Pubkey::new_unique(),
                    max_price_age_s: 60,
                    allow_override: true,
                }
                .data(),
            },
            Instruction {
                program_id: SIM,
                accounts: sim_acc::InitMarket {
                    admin: ap,
                    config: sim_config,
                    market: e.sim_market,
                    system_program: SYSTEM,
                }
                .to_account_metas(None),
                data: sim_ix::InitMarket {
                    symbol: "NVDA".into(),
                    params: MarketParams {
                        feed_id: [1; 32],
                        max_leverage_bps: 100_000,
                        mm_bps: 250,
                        taker_fee_bps: 5,
                        max_open_interest: 0,
                        max_profit_bps: 2_500,
                        price_source: PriceSource::Relay,
                        active: true,
                    },
                }
                .data(),
            },
            Instruction {
                program_id: SPOT,
                accounts: spot_acc::InitConfig {
                    admin: ap,
                    config: pda(&[b"config"], &SPOT),
                    usdc_mint: usdc,
                    system_program: SYSTEM,
                }
                .to_account_metas(None),
                data: spot_ix::InitConfig {
                    args: desk_spot::ConfigArgs {
                        oracle_authority: ap,
                        spread_session_bps: 30,
                        spread_offhours_bps: 80,
                        max_wallet_usd: 10_000 * USDC,
                        max_price_age_s: 30,
                        paused: false,
                    },
                }
                .data(),
            },
            Instruction {
                program_id: VLT,
                accounts: acc::InitConfig {
                    admin: ap,
                    config: pda(&[b"config"], &VLT),
                    usdc_mint: usdc,
                    system_program: SYSTEM,
                }
                .to_account_metas(None),
                data: ix::InitConfig {
                    args: ConfigArgs {
                        keeper: ap,
                        short_lev_bps: 20_000,
                        max_tokens_usd: 5_000 * USDC,
                        max_price_age_s: 30,
                        max_funding_bps: 10,
                        paused: false,
                    },
                }
                .data(),
            },
        ];
        e.send(&ixs, &[&a]).unwrap();
        let post = e.post_ix(PX);
        let init_sym = Instruction {
            program_id: SPOT,
            accounts: spot_acc::InitSymbol {
                admin: ap,
                config: pda(&[b"config"], &SPOT),
                sim_market: e.sim_market,
                spot_symbol: e.spot_symbol,
                mint: e.mint,
                reserve: e.reserve,
                usdc_mint: usdc,
                usdc_token_program: TOKEN,
                token_2022_program: TOKEN22,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: spot_ix::InitSymbol {
                args: InitSymbolArgs {
                    symbol: b,
                    name: "NVIDIA (desk test)".into(),
                    uri: String::new(),
                    max_outstanding_usd: 100_000 * USDC,
                },
            }
            .data(),
        };
        let init_vault = Instruction {
            program_id: VLT,
            accounts: acc::InitVault {
                admin: ap,
                config: pda(&[b"config"], &VLT),
                spot_symbol: e.spot_symbol,
                vault: e.vault,
                tokens: e.tokens,
                buffer: e.buffer,
                mint: e.mint,
                usdc_mint: usdc,
                token_2022_program: TOKEN22,
                usdc_token_program: TOKEN,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: ix::InitVault {}.data(),
        };
        e.send(&[post, init_sym, init_vault], &[&a]).unwrap();
        // Sim LP: $10k so shorts' profit ceilings are covered.
        let lp = e.user(10_000 * USDC);
        let fund = Instruction {
            program_id: SIM,
            accounts: sim_acc::FundVault {
                funder: lp.kp.pubkey(),
                config: sim_config,
                funder_token: lp.usdc,
                vault: sim_vault,
                mint: usdc,
                token_program: TOKEN,
            }
            .to_account_metas(None),
            data: sim_ix::FundVault {
                amount: 10_000 * USDC,
            }
            .data(),
        };
        e.send(&[fund], &[&lp.kp]).unwrap();
        e
    }

    fn post_ix(&self, price_e8: u64) -> Instruction {
        let ts = self.now();
        let mut accounts = sim_acc::PostPrices {
            oracle_authority: self.admin.pubkey(),
            config: pda(&[b"config"], &SIM),
        }
        .to_account_metas(None);
        accounts.push(AccountMeta::new(self.sim_market, false));
        Instruction {
            program_id: SIM,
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

    fn tick(&mut self) {
        let t = self.now() + 1;
        self.set_time(t);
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

    fn buy(&mut self, u: &User, usdc: u64, px: u64) {
        self.tick();
        let post = self.post_ix(px);
        let buy = Instruction {
            program_id: SPOT,
            accounts: spot_acc::Trade {
                user: u.kp.pubkey(),
                config: pda(&[b"config"], &SPOT),
                spot_symbol: self.spot_symbol,
                sim_market: self.sim_market,
                mint: self.mint,
                reserve: self.reserve,
                usdc_mint: self.usdc,
                user_usdc: u.usdc,
                user_token: ata(&u.kp.pubkey(), &self.mint, &TOKEN22),
                wallet: pda(&[b"wallet", u.kp.pubkey().as_ref()], &SPOT),
                usdc_token_program: TOKEN,
                token_2022_program: TOKEN22,
                associated_token_program: ATA,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: spot_ix::Buy {
                usdc_in: usdc,
                min_tokens_out: 1,
            }
            .data(),
        };
        let (k, a) = (u.kp.insecure_clone(), self.admin.insecure_clone());
        self.send(&[post, buy], &[&k, &a]).unwrap();
    }

    fn user_op(&mut self, u: &User, data: Vec<u8>, px: u64) -> Result<u64, String> {
        self.tick();
        let post = self.post_ix(px);
        let v = self.vault_state();
        let accounts = acc::UserOp {
            user: u.kp.pubkey(),
            config: pda(&[b"config"], &VLT),
            vault: self.vault,
            sim_market: self.sim_market,
            short_position: if v.has_short {
                Some(v.short_position)
            } else {
                None
            },
            mint: self.mint,
            tokens: self.tokens,
            buffer: self.buffer,
            usdc_mint: self.usdc,
            user_token: ata(&u.kp.pubkey(), &self.mint, &TOKEN22),
            user_usdc: u.usdc,
            depositor: pda(&[b"dep", self.vault.as_ref(), u.kp.pubkey().as_ref()], &VLT),
            token_2022_program: TOKEN22,
            usdc_token_program: TOKEN,
            associated_token_program: ATA,
            system_program: SYSTEM,
        }
        .to_account_metas(None);
        let (k, a) = (u.kp.insecure_clone(), self.admin.insecure_clone());
        self.send(
            &[
                post,
                Instruction {
                    program_id: VLT,
                    accounts,
                    data,
                },
            ],
            &[&k, &a],
        )
    }

    fn hedge_ix(&self, data: Vec<u8>, position: Pubkey) -> Instruction {
        Instruction {
            program_id: VLT,
            accounts: acc::Hedge {
                keeper: self.admin.pubkey(),
                config: pda(&[b"config"], &VLT),
                vault: self.vault,
                sim_config: pda(&[b"config"], &SIM),
                sim_market: self.sim_market,
                short_position: position,
                tokens: self.tokens,
                buffer: self.buffer,
                sim_vault: pda(&[b"vault"], &SIM),
                usdc_mint: self.usdc,
                sim_program: SIM,
                token_program: TOKEN,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data,
        }
    }

    /// Keeper: close the current short (if any) and open one matching tokens held.
    fn rebalance(&mut self, px: u64) -> u64 {
        self.tick();
        let mut ixs = vec![self.post_ix(px)];
        let v = self.vault_state();
        if v.has_short {
            ixs.push(self.hedge_ix(ix::CloseShort {}.data(), v.short_position));
        }
        self.nonce += 1;
        let pos = pda(
            &[b"position", self.vault.as_ref(), &self.nonce.to_le_bytes()],
            &SIM,
        );
        ixs.push(self.hedge_ix(ix::OpenShort { nonce: self.nonce }.data(), pos));
        let a = self.admin.insecure_clone();
        self.send(&ixs, &[&a]).unwrap()
    }

    fn vault_state(&self) -> Vault {
        Vault::try_deserialize(&mut &self.svm.get_account(&self.vault).unwrap().data[..]).unwrap()
    }
    fn depositor(&self, u: &User) -> Depositor {
        let d = pda(&[b"dep", self.vault.as_ref(), u.kp.pubkey().as_ref()], &VLT);
        Depositor::try_deserialize(&mut &self.svm.get_account(&d).unwrap().data[..]).unwrap()
    }
    fn short(&self) -> Option<SimPosition> {
        let v = self.vault_state();
        if !v.has_short {
            return None;
        }
        self.svm
            .get_account(&v.short_position)
            .map(|a| SimPosition::try_deserialize(&mut &a.data[..]).unwrap())
    }
    fn usdc_bal(&self, a: &Pubkey) -> u64 {
        get_spl_account::<TokenAccount>(&self.svm, a)
            .unwrap()
            .amount
    }
    fn t22_bal(&self, a: &Pubkey) -> u64 {
        self.svm
            .get_account(a)
            .map(|x| u64::from_le_bytes(x.data[64..72].try_into().unwrap()))
            .unwrap_or(0)
    }
    /// NAV at `px`, computed like the program.
    fn nav(&self, px: u64) -> u64 {
        let short = self.short().map_or(0, |p| {
            desk_vault::nav::short_value(
                &desk_vault::nav::Short {
                    margin: p.margin,
                    notional: p.notional,
                    entry_e8: p.entry_price_e8,
                    max_profit: p.max_profit,
                    taker_fee_bps: 5,
                },
                px,
            )
            .unwrap()
        });
        desk_vault::nav::nav(
            self.t22_bal(&self.tokens),
            self.usdc_bal(&self.buffer) + self.vault_state().seeded_out,
            short,
            px,
        )
        .unwrap()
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
}

#[test]
fn earn_hedge_withdraw() {
    let mut e = Env::new();
    let desk = e.user(1_000 * USDC);
    let alice = e.user(1_000 * USDC);

    // Desk seeds $600 of buffer; Alice buys $1,000 of NVDAx and puts it all to Earn.
    let cu = e
        .user_op(
            &desk,
            ix::DepositUsdc {
                amount: 600 * USDC,
                min_shares: 1,
            }
            .data(),
            PX,
        )
        .unwrap();
    println!("deposit_usdc: {cu} CU");
    e.buy(&alice, 1_000 * USDC, PX);
    let held = e.t22_bal(&ata(&alice.kp.pubkey(), &e.mint, &TOKEN22));
    let cu = e
        .user_op(
            &alice,
            ix::Deposit {
                amount: held,
                min_shares: 1,
            }
            .data(),
            PX,
        )
        .unwrap();
    println!("deposit {held} tokens: {cu} CU");
    assert_eq!(e.t22_bal(&e.tokens), held);
    let d = e.depositor(&alice);
    assert_eq!(d.token_claim, held);

    // Keeper hedges: short notional ≈ tokens × mark (I5 within 2%).
    let cu = e.rebalance(PX);
    println!("open_short: {cu} CU");
    let s = e.short().unwrap();
    let want = desk_vault::nav::token_value(held, PX).unwrap();
    assert!(
        (s.notional as i128 - want as i128).abs() * 100 <= want as i128 * 2,
        "short {} vs tokens {want}",
        s.notional
    );

    // Delta-neutral: NAV moves only by fees across ±15%.
    let n0 = e.nav(PX);
    for px in [PX * 85 / 100, PX * 115 / 100] {
        let n = e.nav(px);
        let drift = (n as i128 - n0 as i128).abs();
        println!("NAV at {}: {n} (start {n0})", px / 100_000_000);
        assert!(drift * 1_000 <= n0 as i128, "drift {drift} > 0.1% of {n0}");
    }

    // Funding: +$2 into the buffer from the keeper (within the 10 bps cap on ~$997).
    let keeper_usdc = ata(&e.admin.pubkey(), &e.usdc, &TOKEN);
    let a = e.admin.insecure_clone();
    CreateAssociatedTokenAccount::new(&mut e.svm, &a, &e.usdc)
        .owner(&a.pubkey())
        .send()
        .unwrap();
    MintTo::new(&mut e.svm, &a, &e.usdc, &keeper_usdc, 100 * USDC)
        .send()
        .unwrap();
    let fund = |e: &Env, amount: i64| Instruction {
        program_id: VLT,
        accounts: acc::Funding {
            keeper: e.admin.pubkey(),
            config: pda(&[b"config"], &VLT),
            vault: e.vault,
            short_position: e.vault_state().short_position,
            buffer: e.buffer,
            keeper_usdc,
            usdc_mint: e.usdc,
            token_program: TOKEN,
        }
        .to_account_metas(None),
        data: ix::AccrueFunding {
            amount,
            rate_e9_per_h: 14_000,
            period_s: 3_600,
        }
        .data(),
    };
    let err = e.send(&[fund(&e, 5 * USDC as i64)], &[&a]).unwrap_err();
    assert!(err.contains("FundingCap"), "{err}");
    let b0 = e.usdc_bal(&e.buffer);
    e.send(&[fund(&e, 900_000)], &[&a]).unwrap();
    e.send(&[fund(&e, -100_000)], &[&a]).unwrap();
    assert_eq!(e.usdc_bal(&e.buffer), b0 + 800_000);
    assert_eq!(e.vault_state().funding_total, 800_000);

    // Price up 10%, Alice withdraws everything: her tokens back + her funding share in USDC,
    // minus fees; total value ≈ what she deposited (delta-neutral) plus earnings.
    let up = PX * 110 / 100;
    let usdc0 = e.usdc_bal(&alice.usdc);
    let shares = e.depositor(&alice).shares;
    let cu = e
        .user_op(
            &alice,
            ix::Withdraw {
                shares,
                min_value: 1,
            }
            .data(),
            up,
        )
        .unwrap();
    println!("withdraw: {cu} CU");
    let got_tokens = e.t22_bal(&ata(&alice.kp.pubkey(), &e.mint, &TOKEN22));
    let got_usdc = e.usdc_bal(&alice.usdc) - usdc0;
    let value_back = desk_vault::nav::token_value(got_tokens, up).unwrap() + got_usdc;
    let cost = d.cost_usd;
    println!("alice back: {got_tokens} tokens + {got_usdc} USDC = {value_back} (cost {cost})");
    // Hedged: at +10% she must NOT have gained ~10%. Within ±1% of cost (fees, funding).
    assert!(
        (value_back as i128 - cost as i128).abs() * 100 <= cost as i128,
        "not delta-neutral: {value_back} vs {cost}"
    );
    assert!(got_tokens < held, "a 10% rise is paid back in fewer tokens");
    assert_eq!(e.depositor(&alice).shares, 0);

    // Rebalance after the withdrawal: no tokens left ⇒ the keeper just closes the short.
    e.tick();
    let v = e.vault_state();
    let close = e.hedge_ix(ix::CloseShort {}.data(), v.short_position);
    let post = e.post_ix(up);
    e.send(&[post, close], &[&a]).unwrap();
    assert!(!e.vault_state().has_short);

    // I6: the desk's shares are now the whole vault, worth NAV to the base unit.
    let v = e.vault_state();
    let desk_shares = e.depositor(&desk).shares;
    assert_eq!(desk_shares, v.total_shares);
    let n = e.nav(up);
    println!(
        "vault after: NAV {n}, tokens {}, buffer {}, short P&L {}, fees {}",
        e.t22_bal(&e.tokens),
        e.usdc_bal(&e.buffer),
        v.short_pnl_total,
        v.fees_total
    );
    // Desk withdraws everything: gets NAV in USDC + leftover tokens; the vault is empty.
    let cu = e
        .user_op(
            &desk,
            ix::Withdraw {
                shares: desk_shares,
                min_value: 1,
            }
            .data(),
            up,
        )
        .unwrap();
    println!("desk withdraw: {cu} CU");
    assert_eq!(e.vault_state().total_shares, 0);
    assert!(
        e.usdc_bal(&e.buffer) <= 1,
        "dust only: {}",
        e.usdc_bal(&e.buffer)
    );
}

#[test]
fn guards() {
    let mut e = Env::new();
    let alice = e.user(1_000 * USDC);
    let bob = e.user(0);
    e.buy(&alice, 100 * USDC, PX);
    let held = e.t22_bal(&ata(&alice.kp.pubkey(), &e.mint, &TOKEN22));
    e.user_op(
        &alice,
        ix::Deposit {
            amount: held,
            min_shares: 1,
        }
        .data(),
        PX,
    )
    .unwrap();

    // No buffer: opening the short has nothing to post as margin.
    e.tick();
    let pos = pda(&[b"position", e.vault.as_ref(), &9u64.to_le_bytes()], &SIM);
    let a = e.admin.insecure_clone();
    let post = e.post_ix(PX);
    let open = e.hedge_ix(ix::OpenShort { nonce: 9 }.data(), pos);
    assert!(e.send(&[post, open], &[&a]).is_err());

    // A stranger can't run the keeper.
    e.svm.airdrop(&bob.kp.pubkey(), 1_000_000_000).unwrap();
    let mut open = e.hedge_ix(ix::OpenShort { nonce: 9 }.data(), pos);
    open.accounts[0] = AccountMeta::new(bob.kp.pubkey(), true);
    let err = e.send(&[open], &[&bob.kp]).unwrap_err();
    assert!(err.contains("NotKeeper"), "{err}");

    // Can't withdraw more shares than you have; Bob has none.
    let shares = e.depositor(&alice).shares;
    let err = e
        .user_op(
            &alice,
            ix::Withdraw {
                shares: shares + 1,
                min_value: 0,
            }
            .data(),
            PX,
        )
        .unwrap_err();
    assert!(err.contains("NotEnoughShares"), "{err}");
    let err = e
        .user_op(
            &bob,
            ix::Withdraw {
                shares: 1,
                min_value: 0,
            }
            .data(),
            PX,
        )
        .unwrap_err();
    assert!(err.contains("NotEnoughShares"), "{err}");

    // Stale price: no post for 31 s.
    let t = e.now() + 31;
    e.set_time(t);
    let v = e.vault_state();
    let _ = v;
    let accounts = acc::UserOp {
        user: alice.kp.pubkey(),
        config: pda(&[b"config"], &VLT),
        vault: e.vault,
        sim_market: e.sim_market,
        short_position: None,
        mint: e.mint,
        tokens: e.tokens,
        buffer: e.buffer,
        usdc_mint: e.usdc,
        user_token: ata(&alice.kp.pubkey(), &e.mint, &TOKEN22),
        user_usdc: alice.usdc,
        depositor: pda(
            &[b"dep", e.vault.as_ref(), alice.kp.pubkey().as_ref()],
            &VLT,
        ),
        token_2022_program: TOKEN22,
        usdc_token_program: TOKEN,
        associated_token_program: ATA,
        system_program: SYSTEM,
    }
    .to_account_metas(None);
    let w = Instruction {
        program_id: VLT,
        accounts,
        data: ix::Withdraw {
            shares: 1,
            min_value: 0,
        }
        .data(),
    };
    let k = alice.kp.insecure_clone();
    let err = e.send(&[w], &[&k]).unwrap_err();
    assert!(err.contains("StalePrice"), "{err}");

    // Cap: $5,000 of tokens per vault.
    let whale = e.user(10_000 * USDC);
    e.buy(&whale, 5_000 * USDC, PX);
    let t = e.t22_bal(&ata(&whale.kp.pubkey(), &e.mint, &TOKEN22));
    let err = e
        .user_op(
            &whale,
            ix::Deposit {
                amount: t,
                min_shares: 1,
            }
            .data(),
            PX,
        )
        .unwrap_err();
    assert!(err.contains("VaultCap"), "{err}");
}

// ─── S3: the vault seeds a touch market and pays its refunds ─────────────────────────────

const PM: Pubkey = desk_vault::PM_PROGRAM;
const MPL: Pubkey = Pubkey::from_str_const("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const DAO: Pubkey = Pubkey::from_str_const("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");
const RENT: Pubkey = Pubkey::from_str_const("SysvarRent111111111111111111111111111111111");
const CU: Pubkey = Pubkey::from_str_const("ComputeBudget111111111111111111111111111111");

fn cu(units: u32) -> Instruction {
    let mut data = vec![2u8];
    data.extend_from_slice(&units.to_le_bytes());
    Instruction {
        program_id: CU,
        accounts: vec![],
        data,
    }
}
fn d(h: [u8; 8], args: &[&[u8]]) -> Vec<u8> {
    let mut v = h.to_vec();
    for a in args {
        v.extend_from_slice(a);
    }
    v
}

struct Touch {
    market: Pubkey,
    yes: Pubkey,
    no: Pubkey,
    pm_vault: Pubkey,
    lp: Pubkey,
    lp_usdc: Pubkey,
    lp_yes: Pubkey,
    lp_no: Pubkey,
    lp_pos: Pubkey,
}

impl Env {
    fn ensure_ata(&mut self, owner: &Pubkey, mint: &Pubkey) -> Pubkey {
        let a = self.admin.insecure_clone();
        let addr = ata(owner, mint, &TOKEN);
        if self.svm.get_account(&addr).is_none() {
            CreateAssociatedTokenAccount::new(&mut self.svm, &a, mint)
                .owner(owner)
                .send()
                .unwrap();
        }
        addr
    }

    fn touch(&mut self, id: u64, end_ts: i64) -> Touch {
        self.svm
            .add_program_from_file(PM, root("tests/fixtures/pm_amm.so"))
            .unwrap();
        self.svm
            .add_program_from_file(MPL, root("tests/fixtures/mpl_token_metadata.so"))
            .unwrap();
        let a = self.admin.insecure_clone();
        let market = pda(&[b"market", &id.to_le_bytes()], &PM);
        let yes = pda(&[b"yes_mint", market.as_ref()], &PM);
        let no = pda(&[b"no_mint", market.as_ref()], &PM);
        let pm_vault = pda(&[b"vault", market.as_ref()], &PM);
        let meta = |m: &Pubkey| pda(&[b"metadata", MPL.as_ref(), m.as_ref()], &MPL);
        let name = "NVDA touch up";
        let init = Instruction {
            program_id: PM,
            accounts: vec![
                AccountMeta::new(a.pubkey(), true),
                AccountMeta::new(market, false),
                AccountMeta::new_readonly(self.usdc, false),
                AccountMeta::new(yes, false),
                AccountMeta::new(no, false),
                AccountMeta::new(pm_vault, false),
                AccountMeta::new(meta(&yes), false),
                AccountMeta::new(meta(&no), false),
                AccountMeta::new_readonly(MPL, false),
                AccountMeta::new_readonly(SYSTEM, false),
                AccountMeta::new_readonly(TOKEN, false),
                AccountMeta::new_readonly(RENT, false),
            ],
            data: d(
                [35, 35, 189, 193, 155, 48, 170, 203],
                &[
                    &id.to_le_bytes(),
                    &end_ts.to_le_bytes(),
                    &(name.len() as u32).to_le_bytes(),
                    name.as_bytes(),
                    &1_500u16.to_le_bytes(),
                ],
            ),
        };
        self.send(&[cu(1_400_000), init], &[&a]).unwrap();
        let lp = pda(&[b"lp", self.vault.as_ref()], &VLT);
        self.svm.airdrop(&lp, 100_000_000).unwrap();
        let usdc = self.usdc;
        let t = Touch {
            market,
            yes,
            no,
            pm_vault,
            lp,
            lp_usdc: self.ensure_ata(&lp, &usdc),
            lp_yes: self.ensure_ata(&lp, &yes),
            lp_no: self.ensure_ata(&lp, &no),
            lp_pos: pda(&[b"lp", market.as_ref(), lp.as_ref()], &PM),
        };
        for o in [DAO, a.pubkey()] {
            self.ensure_ata(&o, &usdc);
        }
        t
    }

    fn pm_lp(&mut self, t: &Touch, data: Vec<u8>, rest: Vec<AccountMeta>) -> Result<u64, String> {
        let a = self.admin.insecure_clone();
        let mut metas = acc::PmLp {
            keeper: a.pubkey(),
            config: pda(&[b"config"], &VLT),
            vault: self.vault,
            lp: t.lp,
            record: pda(&[b"seed", self.vault.as_ref(), t.market.as_ref()], &VLT),
            market: t.market,
            buffer: self.buffer,
            lp_usdc: t.lp_usdc,
            usdc_mint: self.usdc,
            pm_program: PM,
            token_program: TOKEN,
            system_program: SYSTEM,
        }
        .to_account_metas(None);
        metas.extend(rest);
        let ixn = Instruction {
            program_id: VLT,
            accounts: metas,
            data: ix::PmLp { data }.data(),
        };
        self.send(&[cu(1_400_000), ixn], &[&a])
    }

    fn lp_shares(&self, t: &Touch) -> u128 {
        self.svm.get_account(&t.lp_pos).map_or(0, |x| {
            u128::from_le_bytes(x.data[72..88].try_into().unwrap())
        })
    }

    fn record(&self, t: &Touch) -> Option<SeedRecord> {
        let r = pda(&[b"seed", self.vault.as_ref(), t.market.as_ref()], &VLT);
        self.svm
            .get_account(&r)
            .filter(|x| !x.data.is_empty())
            .map(|x| SeedRecord::try_deserialize(&mut &x.data[..]).unwrap())
    }
}

#[test]
fn vault_seeds_touch_market_and_pays_refund() {
    let mut e = Env::new();
    // The desk funds the buffer: $300.
    let desk = e.user(300 * USDC);
    e.user_op(
        &desk,
        ix::DepositUsdc {
            amount: 300 * USDC,
            min_shares: 1,
        }
        .data(),
        PX,
    )
    .unwrap();
    let buf0 = e.usdc_bal(&e.buffer);
    let nav0 = e.nav(PX);

    let end = e.now() + 3_600;
    let t = e.touch(7, end);
    let lp_rest = |t: &Touch, e: &Env| {
        vec![
            AccountMeta::new(t.lp, false),
            AccountMeta::new(t.market, false),
            AccountMeta::new_readonly(e.usdc, false),
            AccountMeta::new(t.pm_vault, false),
            AccountMeta::new(t.lp_usdc, false),
            AccountMeta::new(t.lp_pos, false),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new_readonly(TOKEN, false),
        ]
    };

    // Seed $50 from the buffer.
    let seed = 50 * USDC;
    let cu_dep = e
        .pm_lp(
            &t,
            d([245, 99, 59, 25, 151, 71, 233, 249], &[&seed.to_le_bytes()]),
            lp_rest(&t, &e),
        )
        .unwrap();
    println!("pm_lp deposit_liquidity: {cu_dep} CU");
    assert_eq!(e.usdc_bal(&e.buffer), buf0 - seed);
    assert_eq!(e.vault_state().seeded_out, seed);
    assert_eq!(e.nav(PX), nav0, "NAV counts the seed at cost");
    assert!(e.lp_shares(&t) > 0);

    // A refunded trader buys $20 of YES (the touch).
    let trader = e.user(20 * USDC);
    let usdc = e.usdc;
    let t_yes = e.ensure_ata(&trader.kp.pubkey(), &t.yes);
    let t_no = e.ensure_ata(&trader.kp.pubkey(), &t.no);
    let swap = Instruction {
        program_id: PM,
        accounts: vec![
            AccountMeta::new(trader.kp.pubkey(), true),
            AccountMeta::new(t.market, false),
            AccountMeta::new_readonly(usdc, false),
            AccountMeta::new(t.yes, false),
            AccountMeta::new(t.no, false),
            AccountMeta::new(t.pm_vault, false),
            AccountMeta::new(trader.usdc, false),
            AccountMeta::new(t_yes, false),
            AccountMeta::new(t_no, false),
            AccountMeta::new(ata(&DAO, &usdc, &TOKEN), false),
            AccountMeta::new(ata(&e.admin.pubkey(), &usdc, &TOKEN), false),
            AccountMeta::new_readonly(TOKEN, false),
        ],
        data: d(
            [248, 198, 158, 145, 225, 117, 135, 200],
            &[&[0u8], &(20 * USDC).to_le_bytes(), &1u64.to_le_bytes()],
        ),
    };
    let tk = trader.kp.insecure_clone();
    e.send(&[cu(1_400_000), swap], &[&tk]).unwrap();

    // Before the end: withdraw the LP, redeem matched pairs (the LP withdrawer's step).
    let shares = e.lp_shares(&t);
    let wd_rest = vec![
        AccountMeta::new(t.lp, false),
        AccountMeta::new(t.market, false),
        AccountMeta::new_readonly(usdc, false),
        AccountMeta::new(t.yes, false),
        AccountMeta::new(t.no, false),
        AccountMeta::new(t.lp_pos, false),
        AccountMeta::new(t.lp_yes, false),
        AccountMeta::new(t.lp_no, false),
        AccountMeta::new_readonly(TOKEN, false),
    ];
    e.pm_lp(
        &t,
        d(
            [149, 158, 33, 185, 47, 243, 253, 31],
            &[&shares.to_le_bytes()],
        ),
        wd_rest,
    )
    .unwrap();
    let redeem_rest = |t: &Touch, e: &Env| {
        vec![
            AccountMeta::new(t.lp, false),
            AccountMeta::new_readonly(t.market, false),
            AccountMeta::new_readonly(e.usdc, false),
            AccountMeta::new(t.yes, false),
            AccountMeta::new(t.no, false),
            AccountMeta::new(t.pm_vault, false),
            AccountMeta::new(t.lp_yes, false),
            AccountMeta::new(t.lp_no, false),
            AccountMeta::new(t.lp_usdc, false),
            AccountMeta::new_readonly(TOKEN, false),
        ]
    };
    let (y, n) = (e.usdc_bal(&t.lp_yes), e.usdc_bal(&t.lp_no));
    println!("LP after withdraw: {y} YES, {n} NO");
    e.pm_lp(
        &t,
        d(
            [157, 102, 125, 192, 31, 48, 165, 114],
            &[&y.min(n).to_le_bytes()],
        ),
        redeem_rest(&t, &e),
    )
    .unwrap();
    let r = e.record(&t).unwrap();
    assert_eq!(
        e.usdc_bal(&t.lp_usdc),
        0,
        "returned USDC is swept to the buffer"
    );
    assert_eq!(e.usdc_bal(&e.buffer), buf0 - seed + r.returned);

    // close_seed refuses an open market.
    let a = e.admin.insecure_clone();
    let close = Instruction {
        program_id: VLT,
        accounts: acc::CloseSeed {
            keeper: a.pubkey(),
            config: pda(&[b"config"], &VLT),
            vault: e.vault,
            record: pda(&[b"seed", e.vault.as_ref(), t.market.as_ref()], &VLT),
            market: t.market,
        }
        .to_account_metas(None),
        data: ix::CloseSeed {}.data(),
    };
    assert!(e
        .send(&[close.clone()], &[&a])
        .unwrap_err()
        .contains("NotResolved"));

    // The price touched: YES wins. The LP's leftover side is NO, worth 0.
    e.set_time(end + 1);
    let resolve = Instruction {
        program_id: PM,
        accounts: vec![
            AccountMeta::new_readonly(a.pubkey(), true),
            AccountMeta::new(t.market, false),
        ],
        data: d([155, 23, 80, 173, 46, 74, 23, 239], &[&[0u8]]),
    };
    e.send(&[resolve], &[&a]).unwrap();
    let left_yes = e.usdc_bal(&t.lp_yes);
    if left_yes > 0 {
        e.pm_lp(
            &t,
            d(
                [161, 215, 24, 59, 14, 236, 242, 221],
                &[&left_yes.to_le_bytes()],
            ),
            redeem_rest(&t, &e),
        )
        .unwrap();
    }
    // A foreign pm call is refused.
    assert!(e
        .pm_lp(
            &t,
            d(
                [248, 198, 158, 145, 225, 117, 135, 200],
                &[&[0u8], &1u64.to_le_bytes(), &1u64.to_le_bytes()]
            ),
            redeem_rest(&t, &e)
        )
        .unwrap_err()
        .contains("PmCallNotAllowed"));

    e.send(&[close], &[&a]).unwrap();
    let v = e.vault_state();
    let r_ret = e.usdc_bal(&e.buffer) + seed - buf0;
    println!(
        "seeded {seed}, returned {r_ret}; refunds paid {}, refund costs earned {}",
        v.refunds_paid_total, v.refund_fees_total
    );
    assert_eq!(v.seeded_out, 0);
    assert!(e.record(&t).is_none(), "record closed");
    assert!(
        v.refunds_paid_total > 0 && v.refund_fees_total == 0,
        "YES won: the vault paid a refund"
    );
    assert_eq!(
        v.refunds_paid_total,
        seed - r_ret,
        "books match the buffer to the base unit"
    );
    assert_eq!(
        e.nav(PX),
        nav0 - v.refunds_paid_total,
        "I6: NAV moved by exactly the refund paid"
    );
}

#[test]
fn migrate_v1_vault() {
    let mut e = Env::new();
    let mut acct = e.svm.get_account(&e.vault).unwrap();
    let before = acct.data.clone();
    acct.data.truncate(desk_vault::VAULT_V1_LEN);
    e.svm.set_account(e.vault, acct).unwrap();
    let a = e.admin.insecure_clone();
    let m = Instruction {
        program_id: VLT,
        accounts: acc::MigrateVault {
            admin: a.pubkey(),
            config: pda(&[b"config"], &VLT),
            vault: e.vault,
            system_program: SYSTEM,
        }
        .to_account_metas(None),
        data: ix::MigrateVault {}.data(),
    };
    e.send(&[m.clone()], &[&a]).unwrap();
    assert_eq!(e.svm.get_account(&e.vault).unwrap().data, before);
    assert_eq!(e.vault_state().seeded_out, 0);
    e.tick();
    assert!(e.send(&[m], &[&a]).unwrap_err().contains("AlreadyMigrated"));
}

// ------------------------------------------------------------------ trade from Earn (margin.rs)

impl Env {
    fn mt(&self, u: &User, nonce: u64) -> (Pubkey, Pubkey, Pubkey) {
        let t = pda(
            &[b"mt", self.vault.as_ref(), u.kp.pubkey().as_ref(), &nonce.to_le_bytes()],
            &VLT,
        );
        let pos = pda(&[b"position", t.as_ref(), &0u64.to_le_bytes()], &SIM);
        (t, pos, ata(&t, &self.usdc, &TOKEN))
    }

    fn margin_open(
        &mut self,
        u: &User,
        nonce: u64,
        side: desk_perp_sim::Side,
        margin: u64,
        leverage_bps: u32,
        pledge_shares: u64,
        px: u64,
    ) -> Result<u64, String> {
        self.tick();
        let post = self.post_ix(px);
        let v = self.vault_state();
        let (t, pos, tu) = self.mt(u, nonce);
        let open = Instruction {
            program_id: VLT,
            accounts: acc::MarginOpen {
                user: u.kp.pubkey(),
                config: pda(&[b"config"], &VLT),
                vault: self.vault,
                sim_market: self.sim_market,
                short_position: v.has_short.then_some(v.short_position),
                tokens: self.tokens,
                buffer: self.buffer,
                usdc_mint: self.usdc,
                depositor: pda(&[b"dep", self.vault.as_ref(), u.kp.pubkey().as_ref()], &VLT),
                margin_trade: t,
                trade_usdc: tu,
                sim_config: pda(&[b"config"], &SIM),
                sim_position: pos,
                sim_vault: pda(&[b"vault"], &SIM),
                sim_program: SIM,
                token_program: TOKEN,
                associated_token_program: ATA,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: ix::MarginOpen {
                args: desk_vault::MarginOpenArgs {
                    nonce,
                    side,
                    margin,
                    leverage_bps,
                    pledge_shares,
                },
            }
            .data(),
        };
        let (k, a) = (u.kp.insecure_clone(), self.admin.insecure_clone());
        self.send(&[post, open], &[&k, &a])
    }

    fn margin_close_ix(&self, caller: Pubkey, u: &User, nonce: u64, settle: bool) -> Instruction {
        let v = self.vault_state();
        let (t, pos, tu) = self.mt(u, nonce);
        Instruction {
            program_id: VLT,
            accounts: acc::MarginClose {
                caller,
                config: pda(&[b"config"], &VLT),
                vault: self.vault,
                sim_market: self.sim_market,
                short_position: v.has_short.then_some(v.short_position),
                tokens: self.tokens,
                buffer: self.buffer,
                usdc_mint: self.usdc,
                depositor: pda(&[b"dep", self.vault.as_ref(), u.kp.pubkey().as_ref()], &VLT),
                margin_trade: t,
                trade_usdc: tu,
                owner: u.kp.pubkey(),
                owner_usdc: u.usdc,
                sim_config: pda(&[b"config"], &SIM),
                sim_position: pos,
                sim_vault: pda(&[b"vault"], &SIM),
                sim_program: SIM,
                token_program: TOKEN,
            }
            .to_account_metas(None),
            data: if settle {
                ix::MarginSettle {}.data()
            } else {
                ix::MarginClose {}.data()
            },
        }
    }
}

#[test]
fn trade_from_earn() {
    use desk_perp_sim::Side;
    let mut e = Env::new();
    let desk = e.user(2_000 * USDC);
    let alice = e.user(1_000 * USDC);
    e.user_op(&desk, ix::DepositUsdc { amount: 1_500 * USDC, min_shares: 1 }.data(), PX)
        .unwrap();
    e.buy(&alice, 1_000 * USDC, PX);
    let held = e.t22_bal(&ata(&alice.kp.pubkey(), &e.mint, &TOKEN22));
    e.user_op(&alice, ix::Deposit { amount: held, min_shares: 1 }.data(), PX)
        .unwrap();
    e.rebalance(PX);
    let shares = e.depositor(&alice).shares;
    let per_share = |e: &Env, px: u64| e.nav(px) as f64 / e.vault_state().total_shares as f64;

    // Loan above 85% of the pledge is refused.
    let err = e
        .margin_open(&alice, 1, Side::Up, 200 * USDC, 50_000, shares / 5, PX)
        .unwrap_err();
    assert!(err.contains("PledgeTooSmall"), "{err}");

    // 1) Long 5x, $200 margin, half her shares pledged. NAV unchanged by the loan.
    let n0 = e.nav(PX);
    let cu = e
        .margin_open(&alice, 1, Side::Up, 200 * USDC, 50_000, shares / 2, PX)
        .unwrap();
    println!("margin_open: {cu} CU");
    assert_eq!(e.depositor(&alice).shares, shares - shares / 2);
    let lent = e.vault_state().seeded_out;
    assert!(lent > 200 * USDC);
    assert!((e.nav(PX) as i128 - n0 as i128).abs() <= 1);

    // Price +10%: she closes, the loan goes back to the buffer, profit to her wallet.
    let up = PX * 110 / 100;
    e.tick();
    let usdc0 = e.usdc_bal(&alice.usdc);
    let post = e.post_ix(up);
    let close = e.margin_close_ix(alice.kp.pubkey(), &alice, 1, false);
    let (k, a) = (alice.kp.insecure_clone(), e.admin.insecure_clone());
    let cu = e.send(&[post, close], &[&k, &a]).unwrap();
    println!("margin_close: {cu} CU");
    let profit = e.usdc_bal(&alice.usdc) - usdc0;
    println!("profit {profit}");
    assert!(profit > 90 * USDC && profit < 100 * USDC, "{profit}");
    assert_eq!(e.depositor(&alice).shares, shares);
    assert_eq!(e.vault_state().seeded_out, 0);
    assert!(e.svm.get_account(&e.mt(&alice, 1).0).map_or(true, |a| a.lamports == 0));

    // 2) Long 10x, then -15%: liquidated on the sim by a stranger; anyone settles.
    //    The lost loan is paid by burning Alice's pledged shares, not by the desk.
    e.rebalance(up);
    let desk_shares = e.depositor(&desk).shares;
    let desk_before = per_share(&e, up) * desk_shares as f64;
    e.margin_open(&alice, 2, Side::Up, 100 * USDC, 100_000, shares / 2, up)
        .unwrap();
    let down = up * 85 / 100;
    e.tick();
    let (_, pos, tu) = e.mt(&alice, 2);
    let stranger = e.user(0);
    let post = e.post_ix(down);
    let liq = Instruction {
        program_id: SIM,
        accounts: sim_acc::Settle {
            signer: stranger.kp.pubkey(),
            config: pda(&[b"config"], &SIM),
            market: e.sim_market,
            position: pos,
            owner: e.mt(&alice, 2).0,
            owner_token: tu,
            vault: pda(&[b"vault"], &SIM),
            mint: e.usdc,
            oracle: None,
            token_program: TOKEN,
        }
        .to_account_metas(None),
        data: sim_ix::Liquidate {}.data(),
    };
    let settle = e.margin_close_ix(stranger.kp.pubkey(), &alice, 2, true);
    let (s, a) = (stranger.kp.insecure_clone(), e.admin.insecure_clone());
    e.send(&[post, liq, settle], &[&s, &a]).unwrap();
    let after = e.depositor(&alice).shares;
    println!("alice shares {shares} -> {after}");
    assert!(after < shares && after > shares / 2);
    assert_eq!(e.vault_state().seeded_out, 0);
    let desk_after = per_share(&e, down) * desk_shares as f64;
    println!("desk value {desk_before:.0} -> {desk_after:.0}");
    // Desk is hedged and not on the hook for Alice's trade: within 0.5%.
    assert!((desk_after - desk_before).abs() <= desk_before * 0.005);
}
