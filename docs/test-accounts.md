# Production test accounts

Accounts created on the production instance to exercise real flows. They are real accounts in
the real database: the meals they log are rows like anybody else's, and the privacy rule in
`AGENTS.md` applies to them as it does to every other account.

## Naming

`amank.iitg+nutritest<N>@gmail.com`, with `N` = 1, 2, 3, … assigned once and never reused. One
mailbox, one tag per account, so a test account is always attributable to a person and a number.

## Creating one

1. Invite and sign up the address the same way any other account is created.
2. Add the address to `app_settings.email_sync_exclude`, so product mail never reaches it.
   `public.email_canonical()` strips the `+tag` and dots on Gmail, so this entry also excludes the
   untagged inbox — that is the intent, and it is why one entry covers every tag.
3. Add a row to the table below.

## What is recorded

Address and purpose only. **No passwords, API keys or session tokens** — not here, not in
`AGENTS.md`, not in a commit message. This file is the inventory, not the keyring.

## Accounts

| Address | Purpose |
| --- | --- |
| _none yet_ | |
