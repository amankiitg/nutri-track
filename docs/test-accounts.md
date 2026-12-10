# Production test accounts

Accounts created on the production instance to exercise real flows. They are real accounts in
the real database: the meals they log are rows like anybody else's, and the privacy rule in
`AGENTS.md` applies to them as it does to every other account.

## Naming

`amank.iitg+nutritest<N>@gmail.com`, with `N` = 1, 2, 3, … assigned once and never reused. One
mailbox, one tag per account, so a test account is always attributable to a person and a number.

## Creating one

1. Invite and sign up the address the same way any other account is created.
2. Add a row to the table below.

**Do not add a test address to `app_settings.email_sync_exclude`.** That list is compared through
`public.email_canonical()`, which strips dots and the `+tag` on Gmail, so one entry for
`+nutritest1` would exclude `amank.iitg@gmail.com` itself and take the owner off product mail.
The mailing audience folds every alias into one contact for the same reason, so an alias does not
create a second contact that needs excluding.

## What is recorded

Address and purpose only. **No passwords, API keys or session tokens** — not here, not in
`AGENTS.md`, not in a commit message. This file is the inventory, not the keyring.

## Accounts

| Address | Purpose |
| --- | --- |
| _none yet_ | |
