// ledger: a written-to-spec server with state, in Tool-Genesis's format (bench/spec/README.md).
// The tests run in order on one running server, so each depends on the ones before it; a call
// that fails must leave the state as it was. The reference below is the source of the expected
// outputs (createImpl gives a fresh one per pass).

export const slug = 'ledger'
export const level = 'hard'
export const split = 'train'
export const label = 'Finance'

export const requirement = `**System Scope:** A small in-memory bank ledger: open accounts, move money between them, and see balances and each account's history. All state lives in the running server, so each call sees the effect of the calls before it.

**Required Capabilities:**

1. **Feature: Open Account**
   - Description: Open an account for an owner in one currency: USD, EUR, GBP or JPY (anything else is an error). Accounts get ids \`ACC-0001\`, \`ACC-0002\`, ... in the order they are opened; a call that fails does not use up an id. A new account is open and has a balance of zero.
   - Key Inputs: The owner's name (not empty) and the currency.

2. **Feature: Deposit and Withdraw**
   - Description: Add money to an account, or take it out. A withdrawal larger than the balance is an error (no overdrafts). Each returns the account's new balance.
   - Key Inputs: The account id and the amount.

3. **Feature: Transfer**
   - Description: Move an amount from one account to another. Both accounts must have the same currency and be different accounts, and the source must hold enough; otherwise it is an error and nothing moves. Returns both new balances.
   - Key Inputs: The source account, the destination account and the amount.

4. **Feature: Balance**
   - Description: An account's balance, currency and status (\`open\` or \`closed\`). Works on closed accounts too.
   - Key Inputs: The account id.

5. **Feature: History**
   - Description: Every change to an account's balance, oldest first. Each entry has a sequence number (1, 2, ... per account), its type (\`deposit\`, \`withdrawal\`, \`transfer_in\` or \`transfer_out\`), the amount and the balance after it. Calls that failed leave no entry. Works on closed accounts too.
   - Key Inputs: The account id.

6. **Feature: Close Account**
   - Description: Close an account. Only an account with a zero balance can be closed. Once closed, deposits, withdrawals and transfers to or from it are errors.
   - Key Inputs: The account id.

**Rules for amounts:** an amount is a number or a decimal string, greater than zero. USD, EUR and GBP amounts have at most 2 decimal places, and JPY amounts are whole numbers; anything else is an error. Money must be exact: 100.10 + 0.20 is 100.30, not 100.30000000000001. Amounts and balances are returned as strings: with exactly 2 decimals for USD, EUR and GBP (\`"40.00"\`), and with no decimals for JPY (\`"1500"\`). An unknown account id is an error.`

export const tools = [
  {
    name: 'open_account',
    description: 'Open an account for an owner in USD, EUR, GBP or JPY.',
    parameters: { type: 'object', properties: { owner: { type: 'string', description: 'The owner\'s name.' }, currency: { type: 'string', description: 'USD, EUR, GBP or JPY.' } }, required: ['owner', 'currency'] },
  },
  {
    name: 'deposit',
    description: 'Add an amount to an account; returns the new balance.',
    parameters: { type: 'object', properties: { account_id: { type: 'string', description: 'The account id, e.g. ACC-0001.' }, amount: { type: ['string', 'number'], description: 'The amount, greater than zero.' } }, required: ['account_id', 'amount'] },
  },
  {
    name: 'withdraw',
    description: 'Take an amount out of an account (no overdrafts); returns the new balance.',
    parameters: { type: 'object', properties: { account_id: { type: 'string', description: 'The account id.' }, amount: { type: ['string', 'number'], description: 'The amount, greater than zero.' } }, required: ['account_id', 'amount'] },
  },
  {
    name: 'transfer',
    description: 'Move an amount between two different accounts of the same currency; returns both balances.',
    parameters: { type: 'object', properties: { from_account: { type: 'string', description: 'The source account id.' }, to_account: { type: 'string', description: 'The destination account id.' }, amount: { type: ['string', 'number'], description: 'The amount, greater than zero.' } }, required: ['from_account', 'to_account', 'amount'] },
  },
  {
    name: 'get_balance',
    description: 'An account\'s balance, currency and status.',
    parameters: { type: 'object', properties: { account_id: { type: 'string', description: 'The account id.' } }, required: ['account_id'] },
  },
  {
    name: 'get_history',
    description: 'Every balance change of an account, oldest first.',
    parameters: { type: 'object', properties: { account_id: { type: 'string', description: 'The account id.' } }, required: ['account_id'] },
  },
  {
    name: 'close_account',
    description: 'Close an account with a zero balance.',
    parameters: { type: 'object', properties: { account_id: { type: 'string', description: 'The account id.' } }, required: ['account_id'] },
  },
]

const CURRENCIES = { USD: 2, EUR: 2, GBP: 2, JPY: 0 }

/** Minor units (cents, or yen) of an amount in a currency; throws on a bad amount. */
function minor(amount, currency) {
  const places = CURRENCIES[currency]
  const text = typeof amount === 'number' ? (Number.isFinite(amount) ? String(amount) : '') : String(amount ?? '').trim()
  const m = text.match(/^(\d+)(?:\.(\d+))?$/)
  if (!m) throw new Error(`not an amount: ${amount}`)
  const frac = m[2] ?? ''
  if (frac.length > places) throw new Error(places ? `at most ${places} decimal places` : `${currency} amounts are whole numbers`)
  const value = Number(m[1]) * 10 ** places + Number((frac + '0'.repeat(places)).slice(0, places) || 0)
  if (!(value > 0)) throw new Error('the amount must be greater than zero')
  return value
}
const show = (value, currency) => {
  const places = CURRENCIES[currency]
  if (!places) return String(value)
  return `${Math.floor(value / 10 ** places)}.${String(value % 10 ** places).padStart(places, '0')}`
}

export function createImpl() {
  const accounts = new Map()
  let next = 1
  const get = id => { const a = accounts.get(String(id ?? '')); if (!a) throw new Error(`unknown account: ${id}`); return a }
  const open = id => { const a = get(id); if (a.status === 'closed') throw new Error(`account closed: ${id}`); return a }
  const record = (a, type, value) => a.history.push({ seq: a.history.length + 1, type, amount: show(value, a.currency), balance_after: show(a.balance, a.currency) })
  return {
    open_account: ({ owner, currency }) => {
      if (!String(owner ?? '').trim()) throw new Error('the owner is required')
      const c = String(currency ?? '').toUpperCase()
      if (!(c in CURRENCIES)) throw new Error(`unsupported currency: ${currency}`)
      const id = `ACC-${String(next++).padStart(4, '0')}`
      accounts.set(id, { id, owner, currency: c, balance: 0, status: 'open', history: [] })
      return { account_id: id, owner, currency: c, balance: show(0, c) }
    },
    deposit: ({ account_id, amount }) => {
      const a = open(account_id), v = minor(amount, a.currency)
      a.balance += v; record(a, 'deposit', v)
      return { account_id: a.id, balance: show(a.balance, a.currency) }
    },
    withdraw: ({ account_id, amount }) => {
      const a = open(account_id), v = minor(amount, a.currency)
      if (v > a.balance) throw new Error('insufficient funds')
      a.balance -= v; record(a, 'withdrawal', v)
      return { account_id: a.id, balance: show(a.balance, a.currency) }
    },
    transfer: ({ from_account, to_account, amount }) => {
      const f = open(from_account), t = open(to_account)
      if (f === t) throw new Error('the accounts must differ')
      if (f.currency !== t.currency) throw new Error('the accounts have different currencies')
      const v = minor(amount, f.currency)
      if (v > f.balance) throw new Error('insufficient funds')
      f.balance -= v; t.balance += v
      record(f, 'transfer_out', v); record(t, 'transfer_in', v)
      return { from_account: f.id, from_balance: show(f.balance, f.currency), to_account: t.id, to_balance: show(t.balance, t.currency) }
    },
    get_balance: ({ account_id }) => { const a = get(account_id); return { account_id: a.id, currency: a.currency, balance: show(a.balance, a.currency), status: a.status } },
    get_history: ({ account_id }) => ({ account_id: get(account_id).id, entries: get(account_id).history }),
    close_account: ({ account_id }) => {
      const a = open(account_id)
      if (a.balance !== 0) throw new Error('only an account with a zero balance can be closed')
      a.status = 'closed'
      return { account_id: a.id, status: 'closed' }
    },
  }
}

export const tests = [
  { tool: 'open_account', arguments: { owner: 'Ana', currency: 'USD' } },
  { tool: 'open_account', arguments: { owner: 'Ben', currency: 'USD' } },
  { tool: 'open_account', arguments: { owner: 'Chie', currency: 'JPY' } },
  { tool: 'open_account', arguments: { owner: 'Dan', currency: 'XYZ' } },
  { tool: 'deposit', arguments: { account_id: 'ACC-0001', amount: '100.10' } },
  { tool: 'deposit', arguments: { account_id: 'ACC-0001', amount: 0.2 } },
  { tool: 'deposit', arguments: { account_id: 'ACC-0001', amount: '5.005' } },
  { tool: 'deposit', arguments: { account_id: 'ACC-0001', amount: -5 } },
  { tool: 'withdraw', arguments: { account_id: 'ACC-0001', amount: '200' } },
  { tool: 'withdraw', arguments: { account_id: 'ACC-0001', amount: '0.30' } },
  { tool: 'transfer', arguments: { from_account: 'ACC-0001', to_account: 'ACC-0002', amount: '40' } },
  { tool: 'transfer', arguments: { from_account: 'ACC-0001', to_account: 'ACC-0003', amount: '1' } },
  { tool: 'deposit', arguments: { account_id: 'ACC-0003', amount: 1500 } },
  { tool: 'deposit', arguments: { account_id: 'ACC-0003', amount: '2.5' } },
  { tool: 'get_history', arguments: { account_id: 'ACC-0001' } },
  { tool: 'get_history', arguments: { account_id: 'ACC-0002' } },
  { tool: 'close_account', arguments: { account_id: 'ACC-0002' } },
  { tool: 'withdraw', arguments: { account_id: 'ACC-0002', amount: '40' } },
  { tool: 'close_account', arguments: { account_id: 'ACC-0002' } },
  { tool: 'deposit', arguments: { account_id: 'ACC-0002', amount: '1' } },
  { tool: 'get_balance', arguments: { account_id: 'ACC-0002' } },
  { tool: 'open_account', arguments: { owner: 'Eve', currency: 'EUR' } },
  { tool: 'get_balance', arguments: { account_id: 'ACC-0099' } },
  { tool: 'transfer', arguments: { from_account: 'ACC-0001', to_account: 'ACC-0001', amount: '1' } },
]
