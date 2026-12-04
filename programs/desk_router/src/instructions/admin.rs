use anchor_lang::prelude::*;
use anchor_spl::token::Mint;

use crate::{error::RouterError, state::*};

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct ConfigArgs {
    pub keeper: Pubkey,
    pub market_creator: Pubkey,
    pub sim_program: Pubkey,
    pub pm_program: Pubkey,
    pub max_loss_cap: u64,
    pub force_close_grace_s: u32,
    pub paused: bool,
}

#[derive(Accounts)]
pub struct InitConfig<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Account<'info, Config>,
    pub mint: Account<'info, Mint>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateConfig<'info> {
    pub admin: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump, has_one = admin @ RouterError::NotAdmin)]
    pub config: Account<'info, Config>,
}

fn apply(c: &mut Config, a: ConfigArgs) -> Result<()> {
    require!(a.max_loss_cap > 0, RouterError::MaxLossCap);
    c.keeper = a.keeper;
    c.market_creator = a.market_creator;
    c.sim_program = a.sim_program;
    c.pm_program = a.pm_program;
    c.max_loss_cap = a.max_loss_cap;
    c.force_close_grace_s = a.force_close_grace_s;
    c.paused = a.paused;
    Ok(())
}

pub fn handle_init_config(ctx: Context<InitConfig>, args: ConfigArgs) -> Result<()> {
    let c = &mut ctx.accounts.config;
    c.admin = ctx.accounts.admin.key();
    c.mint = ctx.accounts.mint.key();
    c.bump = ctx.bumps.config;
    apply(c, args)
}

pub fn handle_update_config(ctx: Context<UpdateConfig>, args: ConfigArgs) -> Result<()> {
    apply(&mut ctx.accounts.config, args)
}
