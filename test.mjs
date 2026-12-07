import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { webcrypto } from 'node:crypto'
import { bundle } from './build.mjs'

function context(extra = {}) {
  const sandbox = { TextEncoder, TextDecoder, crypto: webcrypto, setTimeout, clearTimeout, console, fetch, URL, AbortController, Event, addEventListener() {}, dispatchEvent() {}, ...extra }
  sandbox.window = sandbox
  return vm.createContext(sandbox)
}
const support = await bundle(fileURLToPath(new URL('src/test-support.ts', import.meta.url)), 'TokenStudioTest')
const sandbox = context()
vm.runInContext(support + ';globalThis.helpers = TokenStudioTest;', sandbox)
const {
  Keypair, SystemInstruction, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, MINT_SIZE,
  decodeInitializeMint2Instruction, decodeMintToCheckedInstruction, getAssociatedTokenAddressSync,
  bs58, importMintSigner, buildCreateTokenTransaction, buildMintInstructions,
  parseMintAmount, formatMintAmount, MAX_TOKEN_AMOUNT,
} = sandbox.helpers
const html = await readFile(new URL('index.html', import.meta.url), 'utf8')

test('the delivered HTML embeds its scripts and styles without frontend or CDN dependencies', () => {
  assert.ok(html.includes('<title>Helux Token Studio</title>'))
  assert.ok(!/<script\b[^>]*\bsrc\s*=/i.test(html))
  assert.ok(!/<link\b[^>]*\brel=["']stylesheet/i.test(html))
  assert.ok(!html.includes('/* STUDIO_SCRIPT */'))
  assert.ok(!html.includes('/* STUDIO_STYLES */'))
  assert.ok(!html.includes('frontend/node_modules'))
})

function createUI(extra = {}) {
  class Element {
    constructor() { this.value = ''; this.checked = false; this.listeners = {}; this.attributes = {}; this.children = [] }
    setAttribute(name, value) { this.attributes[name] = value }
    getAttribute(name) { return this.attributes[name] ?? null }
    addEventListener(name, callback) { this.listeners[name] = callback }
    click() { return this.listeners.click?.({ preventDefault() {} }) }
    append(...children) { this.children.push(...children) }
    replaceChildren(...children) { this.children = children }
  }
  const elements = new Map()
  for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) elements.set(id, new Element())
  const document = { createElement: () => new Element(), getElementById: id => {
    assert.ok(elements.has(id), `Missing element: ${id}`)
    return elements.get(id)
  } }
  const ui = context({ document, ...extra })
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  vm.runInContext(script, ui)
  return { elements, ui }
}

test('standalone UI starts, switches modes, imports and clears a temporary key', () => {
  const { elements } = createUI()
  assert.equal(elements.get('workspace').disabled, false)
  assert.equal(elements.get('prepare').disabled, true)
  elements.get('existing-tab').click()
  assert.equal(elements.get('create-fields').hidden, true)
  assert.equal(elements.get('existing-fields').hidden, false)
  assert.equal(elements.get('amount').required, true)
  elements.get('create-tab').click()
  elements.get('new-standard').click()
  assert.equal(elements.get('new-standard').attributes['aria-pressed'], 'true')
  const key = Keypair.generate()
  elements.get('private-key').value = bs58.encode(key.secretKey)
  elements.get('import-key').click()
  assert.equal(elements.get('private-key').value, '')
  assert.equal(elements.get('key-ready').hidden, false)
  assert.equal(elements.get('key-address').textContent, key.publicKey.toBase58())
  assert.equal(elements.get('prepare').disabled, false)
  elements.get('clear-key').click()
  assert.equal(elements.get('key-ready').hidden, true)
  assert.equal(elements.get('prepare').disabled, true)
  elements.get('private-key').value = 'invalid-sensitive-value'
  elements.get('import-key').click()
  assert.equal(elements.get('private-key').value, '')
  assert.ok(!elements.get('error').textContent.includes('invalid-sensitive-value'))
  elements.get('wallet-tab').click()
  assert.equal(elements.get('wallet-entry').hidden, false)
})

function injectedProvider(address) {
  const listeners = new Map()
  return {
    // Some providers return the key without immediately updating publicKey.
    connect: async () => ({ publicKey: address.toBase58() }),
    signTransaction: async transaction => transaction,
    on(event, listener) { listeners.set(event, listener) },
    removeListener(event, listener) { if (listeners.get(event) === listener) listeners.delete(event) },
    emit(event, value) { listeners.get(event)?.(value) },
    listeners,
  }
}

test('connects injected Phantom, Solflare, and Backpack providers using the returned address', async () => {
  for (const kind of ['phantom', 'legacy-phantom', 'solflare', 'nested-solflare', 'backpack', 'nested-backpack', 'legacy-backpack']) {
    const address = Keypair.generate().publicKey
    const provider = injectedProvider(address)
    const extra = kind === 'phantom' ? { phantom: { solana: provider } }
      : kind === 'legacy-phantom' ? { solana: Object.assign(provider, { isPhantom: true }) }
      : kind === 'nested-solflare' ? { solflare: { solana: provider } }
      : kind === 'backpack' ? { backpack: provider }
      : kind === 'nested-backpack' ? { backpack: { solana: provider } }
      : kind === 'legacy-backpack' ? { solana: Object.assign(provider, { isBackpack: true }) } : { solflare: provider }
    const { elements } = createUI(extra)
    elements.get('wallet-tab').click()
    elements.get('wallet-provider').value = kind.includes('backpack') ? 'backpack' : kind.includes('solflare') ? 'solflare' : 'phantom'
    await elements.get('connect-wallet').click()
    assert.equal(elements.get('error').hidden, true, kind)
    assert.equal(elements.get('prepare').disabled, false, kind)
    assert.ok(elements.get('signer-address').textContent.includes(address.toBase58()), kind)
    const next = Keypair.generate().publicKey
    provider.emit('accountChanged', next)
    assert.ok(elements.get('signer-address').textContent.includes(next.toBase58()))
    provider.emit('accountChanged', null)
    assert.equal(elements.get('prepare').disabled, true)
    assert.equal(elements.get('signer-address').hidden, true)
    assert.equal(provider.listeners.size, 0)
  }
})

test('disconnecting or changing wallet providers clears the signer and listeners', async () => {
  const provider = injectedProvider(Keypair.generate().publicKey)
  const { elements } = createUI({ phantom: { solana: provider } })
  elements.get('wallet-tab').click()
  elements.get('wallet-provider').value = 'phantom'
  await elements.get('connect-wallet').click()
  provider.emit('disconnect')
  assert.equal(elements.get('prepare').disabled, true)
  assert.equal(provider.listeners.size, 0)
  await elements.get('connect-wallet').click()
  elements.get('wallet-provider').listeners.change()
  assert.equal(elements.get('prepare').disabled, true)
  assert.equal(provider.listeners.size, 0)
})

test('selecting Backpack connects Backpack when Phantom is also installed', async () => {
  const address = Keypair.generate().publicKey
  const phantom = injectedProvider(Keypair.generate().publicKey)
  phantom.connect = async () => { throw new Error('Must not connect Phantom') }
  const { elements } = createUI({ phantom: { solana: phantom }, backpack: injectedProvider(address) })
  elements.get('wallet-tab').click()
  elements.get('wallet-provider').value = 'backpack'
  await elements.get('connect-wallet').click()
  assert.equal(elements.get('error').hidden, true)
  assert.ok(elements.get('signer-address').textContent.includes(address.toBase58()))
})

test('a missing Backpack provider reports Backpack instead of Phantom', async () => {
  const { elements } = createUI()
  elements.get('wallet-tab').click()
  elements.get('wallet-provider').value = 'backpack'
  await elements.get('connect-wallet').click()
  assert.match(elements.get('error').textContent, /Backpack was not detected/)
  assert.equal(elements.get('prepare').disabled, true)
})

test('Change wallet disconnects the old provider and lets a new wallet connect without clearing the form', async () => {
  const oldAddress = Keypair.generate().publicKey, newAddress = Keypair.generate().publicKey
  const phantom = injectedProvider(oldAddress), solflare = injectedProvider(newAddress)
  let disconnects = 0
  phantom.disconnect = async () => { disconnects++; phantom.emit('disconnect') }
  const { elements } = createUI({ phantom: { solana: phantom }, solflare })
  elements.get('wallet-tab').click()
  elements.get('wallet-provider').value = 'phantom'
  elements.get('amount').value = '123'
  elements.get('decimals').value = '6'
  await elements.get('connect-wallet').click()
  assert.equal(elements.get('wallet-ready').hidden, false)
  assert.equal(elements.get('wallet-entry').hidden, true)
  await elements.get('change-wallet').click()
  assert.equal(disconnects, 1)
  assert.equal(phantom.listeners.size, 0)
  assert.equal(elements.get('wallet-ready').hidden, true)
  assert.equal(elements.get('wallet-entry').hidden, false)
  assert.equal(elements.get('prepare').disabled, true)
  assert.equal(elements.get('signer-address').hidden, true)
  assert.equal(elements.get('amount').value, '123')
  assert.equal(elements.get('decimals').value, '6')
  elements.get('wallet-provider').value = 'solflare'
  elements.get('wallet-provider').listeners.change()
  await elements.get('connect-wallet').click()
  assert.equal(elements.get('prepare').disabled, false)
  assert.ok(elements.get('signer-address').textContent.includes(newAddress.toBase58()))
  phantom.emit('accountChanged', oldAddress)
  assert.ok(elements.get('signer-address').textContent.includes(newAddress.toBase58()))
})

test('Change wallet releases the previous signer even if the extension cannot disconnect', async () => {
  const provider = injectedProvider(Keypair.generate().publicKey)
  provider.disconnect = async () => { throw new Error('Extension disconnected unexpectedly') }
  const { elements } = createUI({ phantom: { solana: provider } })
  elements.get('wallet-tab').click()
  elements.get('wallet-provider').value = 'phantom'
  await elements.get('connect-wallet').click()
  await elements.get('change-wallet').click()
  assert.equal(elements.get('wallet-entry').hidden, false)
  assert.equal(elements.get('prepare').disabled, true)
  assert.equal(elements.get('workspace').disabled, false)
  assert.equal(provider.listeners.size, 0)
})

test('cancelled connections can be retried and duplicate clicks do not open two requests', async () => {
  const provider = injectedProvider(Keypair.generate().publicKey)
  let reject, calls = 0
  const connect = provider.connect
  provider.connect = () => { calls++; return new Promise((_, fail) => { reject = fail }) }
  const { elements } = createUI({ phantom: { solana: provider } })
  elements.get('wallet-tab').click()
  elements.get('wallet-provider').value = 'phantom'
  const pending = elements.get('connect-wallet').click()
  await elements.get('connect-wallet').click()
  assert.equal(calls, 1)
  reject({ code: 4001 })
  await pending
  assert.match(elements.get('error').textContent, /cancelled/)
  assert.equal(elements.get('workspace').disabled, false)
  provider.connect = connect
  await elements.get('connect-wallet').click()
  assert.equal(elements.get('prepare').disabled, false)
  assert.equal(elements.get('error').hidden, true)
})

test('a local file without an injected wallet explains how to use localhost', async () => {
  const { elements } = createUI({ location: { protocol: 'file:' } })
  elements.get('wallet-tab').click()
  elements.get('wallet-provider').value = 'phantom'
  await elements.get('connect-wallet').click()
  assert.match(elements.get('error').textContent, /http:\/\/localhost:8080/)
  assert.equal(elements.get('prepare').disabled, true)
})

test('RPC validation accepts the full devnet genesis hash and continues loading the mint', async () => {
  const methods = []
  const { elements } = createUI({ fetch: async (_, options) => {
    const request = JSON.parse(options.body)
    methods.push(request.method)
    const result = request.method === 'getGenesisHash'
      ? 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
      : { context: { slot: 1 }, value: null }
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }), { status: 200 })
  } })
  elements.get('existing-tab').click()
  elements.get('rpc-url').value = 'https://custom-devnet.example/rpc'
  elements.get('mint-address').value = Keypair.generate().publicKey.toBase58()
  await elements.get('load-token').click()
  assert.deepEqual(methods, ['getGenesisHash', 'getAccountInfo'])
  assert.equal(elements.get('error').textContent, 'No mint found at this address on devnet.')
})

test('RPC validation rejects mainnet, testnet, and truncated chain identifiers', async () => {
  for (const hash of [
    '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY',
    'EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
  ]) {
    const methods = []
    const { elements } = createUI({ fetch: async (_, options) => {
      const request = JSON.parse(options.body)
      methods.push(request.method)
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: hash }), { status: 200 })
    } })
    elements.get('existing-tab').click()
    elements.get('rpc-url').value = 'https://rpc.example'
    elements.get('mint-address').value = Keypair.generate().publicKey.toBase58()
    await elements.get('load-token').click()
    assert.deepEqual(methods, ['getGenesisHash'])
    assert.match(elements.get('error').textContent, /only supports Solana devnet/)
  }
})

test('RPC authorization errors explain the fix without exposing provider credentials', async () => {
  for (const status of [401, 403]) {
    const { elements } = createUI({ fetch: async () => new Response('Rejected secret-api-key-value', { status }) })
    elements.get('existing-tab').click()
    elements.get('rpc-url').value = 'https://rpc.example/?api-key=secret-api-key-value'
    elements.get('mint-address').value = Keypair.generate().publicKey.toBase58()
    await elements.get('load-token').click()
    assert.match(elements.get('error').textContent, new RegExp(String(status)))
    assert.match(elements.get('error').textContent, /Use public devnet RPC/)
    assert.ok(!elements.get('error').textContent.includes('secret-api-key-value'))
    assert.equal(elements.get('workspace').disabled, false)
    elements.get('public-rpc').click()
    assert.equal(elements.get('rpc-url').value, 'https://api.devnet.solana.com')
    assert.equal(elements.get('error').hidden, true)
  }
})

for (const name of ['Phantom', 'Solflare', 'Backpack']) test(`discovers ${name} via Wallet Standard and handles account changes and disconnects`, async () => {
  const address = Keypair.generate().publicKey
  const account = key => ({ publicKey: key.toBytes(), chains: ['solana:devnet'], features: ['solana:signTransaction'] })
  let listener, removed = false
  const wallet = {
    name,
    features: {
      'standard:connect': { connect: async () => ({ accounts: [account(address)] }) },
      'standard:events': { on: (_, callback) => { listener = callback; return () => { removed = true } } },
      'solana:signTransaction': { supportedTransactionVersions: ['legacy'], signTransaction: async () => { throw new Error('Must not sign during connection') } },
    },
  }
  const { elements } = createUI({ dispatchEvent(event) { if (event.type === 'wallet-standard:app-ready') event.detail.register(wallet) } })
  elements.get('wallet-tab').click()
  elements.get('wallet-provider').value = name.toLowerCase()
  await elements.get('connect-wallet').click()
  assert.equal(elements.get('error').hidden, true)
  assert.ok(elements.get('signer-address').textContent.includes(address.toBase58()))
  const next = Keypair.generate().publicKey
  listener({ accounts: [account(next)] })
  assert.ok(elements.get('signer-address').textContent.includes(next.toBase58()))
  listener({ accounts: [] })
  assert.equal(elements.get('prepare').disabled, true)
  assert.equal(removed, true)
})

test('Wallet Standard signing preserves the mint signature and explicitly targets devnet', async () => {
  const payer = Keypair.generate(), mint = Keypair.generate()
  const transaction = buildCreateTokenTransaction({ payer: payer.publicKey, mint: mint.publicKey, recipient: payer.publicKey, amount: 1n, decimals: 0, programId: TOKEN_PROGRAM_ID, freezeEnabled: false, mintRent: 1461600 })
  transaction.feePayer = payer.publicKey
  transaction.recentBlockhash = Keypair.generate().publicKey.toBase58()
  transaction.partialSign(mint)
  const account = { publicKey: payer.publicKey.toBytes(), chains: ['solana:devnet'], features: ['solana:signTransaction'] }
  let called = false, disconnected = false
  const wallet = { name: 'Solflare', features: {
    'standard:connect': { connect: async () => ({ accounts: [account] }) },
    'standard:disconnect': { disconnect: async () => { disconnected = true } },
    'standard:events': { on: () => () => {} },
    'solana:signTransaction': { supportedTransactionVersions: ['legacy'], signTransaction: async input => {
      called = true
      assert.equal(input.account, account)
      assert.equal(input.chain, 'solana:devnet')
      const signed = sandbox.helpers.Transaction.from(input.transaction)
      signed.partialSign(payer)
      return [{ signedTransaction: signed.serialize() }]
    } },
  } }
  const unregister = sandbox.helpers.getWallets().register(wallet)
  try {
    const session = await sandbox.helpers.connectBrowserWallet('solflare', () => {}, () => {})
    assert.equal(called, false)
    const signed = await session.signTransaction(transaction)
    assert.ok(signed.verifySignatures())
    assert.equal(signed.signatures.length, 2)
    assert.deepEqual([...signed.serializeMessage()], [...transaction.serializeMessage()])
    session.dispose()
    await session.disconnect()
    assert.equal(disconnected, true)
    assert.equal(session.publicKey, null)
    await assert.rejects(() => session.signTransaction(transaction), /Wallet disconnected/)
  } finally { unregister() }
})

test('creates classic and Token-2022 mints with correct authority, precision, and recipient', () => {
  const payer = Keypair.generate().publicKey
  const mint = Keypair.generate().publicKey
  const recipient = Keypair.generate().publicKey
  for (const programId of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    for (const freezeEnabled of [true, false]) {
      const transaction = buildCreateTokenTransaction({ payer, mint, recipient, amount: 1234567n, decimals: 6, programId, freezeEnabled, mintRent: 1461600 })
      assert.equal(transaction.instructions.length, 4)
      const create = SystemInstruction.decodeCreateAccount(transaction.instructions[0])
      assert.equal(create.space, MINT_SIZE)
      assert.ok(create.programId.equals(programId))
      const initialize = decodeInitializeMint2Instruction(transaction.instructions[1], programId)
      assert.equal(initialize.data.decimals, 6)
      assert.ok(initialize.data.mintAuthority.equals(payer))
      assert.equal(initialize.data.freezeAuthority?.toBase58() ?? null, freezeEnabled ? payer.toBase58() : null)
      const mintTo = decodeMintToCheckedInstruction(transaction.instructions[3], programId)
      assert.equal(mintTo.data.amount, 1234567n)
      assert.ok(mintTo.keys.destination.pubkey.equals(getAssociatedTokenAddressSync(mint, recipient, false, programId)))
      assert.ok(mintTo.keys.authority.pubkey.equals(payer))
    }
  }
})

test('zero initial supply creates just the mint and does not create a recipient account', () => {
  const payer = Keypair.generate().publicKey
  const transaction = buildCreateTokenTransaction({ payer, mint: Keypair.generate().publicKey, recipient: payer, amount: 0n, decimals: 0, programId: TOKEN_2022_PROGRAM_ID, freezeEnabled: false, mintRent: 1461600 })
  assert.equal(transaction.instructions.length, 2)
})

test('private-key creation signs successfully with both fee payer and new mint', () => {
  const generatedSigner = Keypair.generate()
  const payer = importMintSigner(bs58.encode(generatedSigner.secretKey))
  const mint = Keypair.generate()
  for (const programId of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    const transaction = buildCreateTokenTransaction({ payer: payer.publicKey, mint: mint.publicKey, recipient: payer.publicKey, amount: 1n, decimals: 9, programId, freezeEnabled: false, mintRent: 1461600 })
    transaction.feePayer = payer.publicKey
    transaction.recentBlockhash = Keypair.generate().publicKey.toBase58()
    transaction.sign(payer, mint)
    assert.equal(transaction.signatures.length, 2)
    assert.ok(transaction.verifySignatures())
    assert.ok(transaction.serialize().length > 0)
  }
})

test('minting an existing token uses the correct token program and exact amount', () => {
  const payer = Keypair.generate().publicKey
  const mint = Keypair.generate().publicKey
  for (const programId of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    const instructions = buildMintInstructions(payer, mint, payer, 9007199254740993n, 9, programId)
    const decoded = decodeMintToCheckedInstruction(instructions[1], programId)
    assert.equal(decoded.data.amount, 9007199254740993n)
    assert.equal(decoded.data.decimals, 9)
  }
})

test('imports temporary test signers in both supported formats and sanitizes invalid-key errors', () => {
  const signer = Keypair.generate()
  for (const value of [JSON.stringify(Array.from(signer.secretKey)), bs58.encode(signer.secretKey)]) {
    assert.ok(importMintSigner(value).publicKey.equals(signer.publicKey))
  }
  for (const invalid of ['sensitive-invalid-key', '[256]', '[0, "secret"]', '[]']) {
    assert.throws(() => importMintSigner(invalid), error => {
      assert.equal(error.message, 'Enter a valid 64-byte Solana private key in base58 or JSON array format.')
      assert.ok(!error.message.includes(invalid))
      return true
    })
  }
})

test('preserves token amounts beyond JavaScript number precision', () => {
  assert.equal(parseMintAmount('9007199254.740993', 6), 9007199254740993n)
  assert.equal(parseMintAmount('0.000000001', 9), 1n)
  assert.equal(parseMintAmount('18446744073709551615', 0), MAX_TOKEN_AMOUNT)
  assert.equal(formatMintAmount(9007199254740993n, 6), '9,007,199,254.740993')
})

test('rejects excess precision, zero, negative, malformed, and overflowing amounts', () => {
  for (const value of ['0', '-1', '1e3', '1,000', 'NaN', '', '.5', '1.', '0.0000001']) {
    assert.throws(() => parseMintAmount(value, 6))
  }
  assert.throws(() => parseMintAmount('18446744073709551616', 0))
  assert.throws(() => parseMintAmount('1.1', 0))
})

test('formats whole and fractional supply without rounding', () => {
  assert.equal(formatMintAmount(0n, 9), '0')
  assert.equal(formatMintAmount(1200000n, 6), '1.2')
  assert.equal(formatMintAmount(1000n, 0), '1,000')
  assert.equal(parseMintAmount(' 001.25 ', 6), 1250000n)
})

test('Add metadata expands validated fields for either standard and can be removed', () => {
  const { elements } = createUI()
  assert.equal(elements.get('metadata-fields').hidden, true)
  for (const standard of ['classic-standard', 'new-standard']) {
    elements.get(standard).click()
    elements.get('add-metadata').click()
    assert.equal(elements.get('metadata-fields').hidden, false)
    assert.equal(elements.get('add-metadata').attributes['aria-expanded'], 'true')
    assert.equal(elements.get('metadata-name').required, true)
    assert.equal(elements.get('metadata-uri').disabled, false)
    elements.get('metadata-name').value = 'Example'
    elements.get('existing-tab').click()
    assert.equal(elements.get('metadata-fields').hidden, true)
    assert.equal(elements.get('metadata-name').required, false)
    elements.get('create-tab').click()
    assert.equal(elements.get('metadata-name').value, 'Example')
    assert.equal(elements.get('metadata-fields').hidden, false)
    elements.get('add-metadata').click()
    assert.equal(elements.get('metadata-fields').hidden, true)
    assert.equal(elements.get('metadata-name').disabled, true)
  }
})

test('metadata CreateV1 targets the selected token program with the correct PDA and authorities', () => {
  const payer = Keypair.generate(), mint = Keypair.generate()
  const metadata = { name: 'Example token', symbol: 'EXM', uri: 'https://example.com/token.json' }
  for (const programId of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    const transaction = buildCreateTokenTransaction({ payer: payer.publicKey, mint: mint.publicKey, recipient: payer.publicKey, amount: 123n, decimals: 6, programId, freezeEnabled: false, mintRent: 1461600, metadata })
    assert.equal(transaction.instructions.length, 5)
    const instruction = transaction.instructions[2]
    assert.equal(instruction.programId.toBase58(), 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s')
    assert.equal(instruction.keys[0].pubkey.toBase58(), sandbox.helpers.metadataAddress(mint.publicKey).toBase58())
    assert.equal(instruction.keys[2].pubkey.toBase58(), mint.publicKey.toBase58())
    for (const index of [3, 4, 5]) {
      assert.equal(instruction.keys[index].pubkey.toBase58(), payer.publicKey.toBase58())
      assert.equal(instruction.keys[index].isSigner, true)
    }
    assert.equal(instruction.keys[8].pubkey.toBase58(), programId.toBase58())
    const [data] = sandbox.helpers.getCreateV1InstructionDataSerializer().deserialize(instruction.data)
    assert.equal(data.discriminator, 42)
    assert.equal(data.createV1Discriminator, 0)
    assert.equal(data.tokenStandard, sandbox.helpers.TokenStandard.Fungible)
    assert.equal(data.name, metadata.name)
    assert.equal(data.symbol, metadata.symbol)
    assert.equal(data.uri, metadata.uri)
    assert.equal(data.sellerFeeBasisPoints.basisPoints, 0n)
    assert.equal(data.isMutable, true)
    // The token and metadata are signed together, preserving atomic creation.
    transaction.feePayer = payer.publicKey
    transaction.recentBlockhash = Keypair.generate().publicKey.toBase58()
    transaction.sign(payer, mint)
    assert.ok(transaction.verifySignatures())
    assert.ok(transaction.serialize().length <= 1232)
  }
})

test('metadata validates UTF-8 byte limits and public JSON URI schemes', () => {
  const valid = { name: 'Example', symbol: 'EXM', uri: 'https://example.com/token.json' }
  for (const uri of [valid.uri, 'ipfs://bafyexample/token.json', 'ar://example']) {
    assert.equal(sandbox.helpers.validateMetadata({ ...valid, uri }).uri, uri)
  }
  for (const invalid of [
    { name: '' }, { symbol: '' }, { uri: '' }, { name: 'a'.repeat(33) },
    { name: '😀'.repeat(9) }, { symbol: 'A'.repeat(11) }, { symbol: '😀'.repeat(3) },
    { uri: 'https://example.com/' + 'a'.repeat(200) }, { uri: 'javascript:alert(1)' },
    { uri: 'data:application/json,{}' }, { uri: 'http://example.com/metadata.json' },
    { uri: 'https://user:password@example.com/metadata.json' }, { name: 'abc\u0000def' },
  ]) assert.throws(() => sandbox.helpers.validateMetadata({ ...valid, ...invalid }))
  assert.equal(sandbox.helpers.validateMetadata({ ...valid, name: '😀'.repeat(8) }).name, '😀'.repeat(8))
})

for (const standard of ['classic-standard', 'new-standard']) test(`metadata is simulated and fully priced in the ${standard} review without signing`, async () => {
  const requests = []
  const metadataFunding = 7000000
  const { elements } = createUI({ fetch: async (_, options) => {
    const request = JSON.parse(options.body)
    requests.push(request)
    let result
    switch (request.method) {
      case 'getGenesisHash': result = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'; break
      case 'getMinimumBalanceForRentExemption': result = 1461600; break
      case 'getLatestBlockhash': result = { context: { slot: 1 }, value: { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 100 } }; break
      case 'simulateTransaction': result = { context: { slot: 1 }, value: { err: null, logs: [], accounts: [{ executable: false, owner: 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s', lamports: metadataFunding, data: ['', 'base64'], rentEpoch: 0 }] } }; break
      case 'getFeeForMessage': result = { context: { slot: 1 }, value: 10000 }; break
      default: throw new Error(`Unexpected RPC: ${request.method}`)
    }
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }), { status: 200 })
  } })
  elements.get('private-key').value = bs58.encode(Keypair.generate().secretKey)
  elements.get('import-key').click()
  elements.get(standard).click()
  elements.get('decimals').value = '9'
  elements.get('amount').value = '1'
  elements.get('rpc-url').value = 'https://mock-devnet.example'
  elements.get('add-metadata').click()
  elements.get('metadata-name').value = 'Example'
  elements.get('metadata-symbol').value = 'EXM'
  elements.get('metadata-uri').value = 'https://example.com/metadata.json'
  await elements.get('studio-form').listeners.submit({ preventDefault() {} })
  assert.equal(elements.get('error').hidden, true, elements.get('error').textContent)
  assert.equal(elements.get('review').hidden, false)
  const rows = new Map(elements.get('review-details').children.map(row => row.children.map(child => child.textContent)))
  assert.equal(rows.get('Metadata'), 'Metaplex Token Metadata')
  assert.equal(rows.get('Token name'), 'Example')
  assert.equal(rows.get('Metadata URI'), 'https://example.com/metadata.json')
  assert.equal(rows.get('Metadata deposit & protocol fee'), '0.007 SOL')
  assert.equal(rows.get('Estimated total SOL'), '0.0099332 SOL')
  const simulation = requests.find(request => request.method === 'simulateTransaction')
  assert.equal(simulation.params[1].accounts.addresses.length, 1)
  assert.equal(simulation.params[1].sigVerify, false)
  assert.ok(!requests.some(request => request.method === 'sendTransaction'))
})

test('maximum metadata fits in one legacy transaction for both programs, including zero supply', () => {
  const payer = Keypair.generate(), mint = Keypair.generate()
  const metadata = { name: '😀'.repeat(8), symbol: 'M'.repeat(10), uri: 'https://example.com/' + 'a'.repeat(180) }
  assert.equal(new TextEncoder().encode(metadata.uri).length, 200)
  for (const programId of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID]) {
    for (const amount of [0n, 1n]) {
      const transaction = buildCreateTokenTransaction({ payer: payer.publicKey, mint: mint.publicKey, recipient: Keypair.generate().publicKey, amount, decimals: 0, programId, freezeEnabled: true, mintRent: 1461600, metadata })
      assert.equal(transaction.instructions.length, amount ? 5 : 3)
      transaction.feePayer = payer.publicKey
      transaction.recentBlockhash = Keypair.generate().publicKey.toBase58()
      transaction.sign(payer, mint)
      assert.ok(transaction.serialize().length <= 1232)
    }
  }
})
